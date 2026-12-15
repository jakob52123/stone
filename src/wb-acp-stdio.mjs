import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';

// One process owns one project session. A transport failure is terminal, never replay a request.
export function connect(argv, { cwd, env, onMessage, onFailure, grouped = process.platform !== 'win32' }) {
  const child = spawn(argv[0], argv.slice(1), { cwd, env, detached:grouped, stdio:['pipe','pipe','pipe'] });
  const pending = new Map(), decoder = new StringDecoder('utf8');
  const exited = new Promise(resolve => child.once('close', resolve));
  let seq = 0, dead, closing, buf = '', forced;
  // Drain without logging: stderr may include credentials, tool input or project contents.
  child.stderr.resume();
  function signal(sig) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    try { if (grouped) process.kill(-child.pid, sig); else child.kill(sig); } catch (e) { if (e.code !== 'ESRCH') throw e; }
  }
  function stop(error, intentional = false) {
    if (dead) return;
    dead = error;
    for (const p of pending.values()) { clearTimeout(p.timer); p.reject(error); }
    pending.clear();
    child.stdin.destroy();
    signal('SIGTERM');
    forced = setTimeout(() => signal('SIGKILL'), 800); forced.unref();
    if (!intentional) onFailure(error);
  }
  child.once('error', e => stop(e));
  child.once('close', (code, sig) => { stop(new Error(`ACP 进程退出 (${sig || code})`)); clearTimeout(forced); });
  child.stdin.on('error', e => stop(e));
  child.stdout.on('error', e => stop(e));
  function send(obj) {
    if (dead) throw dead;
    const line = JSON.stringify({ jsonrpc:'2.0', ...obj });
    if (Buffer.byteLength(line) > 16 * 1024 * 1024) throw new Error('ACP 消息超过 16 MiB');
    child.stdin.write(line + '\n');
  }
  child.stdout.on('data', chunk => {
    if (dead) return;
    try {
      buf += decoder.write(chunk);
      let i;
      while ((i = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0,i); buf = buf.slice(i+1);
        if (!line.trim()) continue;
        let m;
        try { m = JSON.parse(line); } catch { throw new Error('无效的 ACP JSON 帧'); }
        if (m?.jsonrpc !== '2.0') throw new Error('无效的 ACP JSON-RPC 帧');
        if (typeof m.method === 'string') { onMessage(m); continue; }
        const p = pending.get(m.id);
        if (!p) continue;
        pending.delete(m.id); clearTimeout(p.timer);
        if (m.error) p.reject(Object.assign(new Error(String(m.error.message || 'ACP error')), { code:m.error.code }));
        else if (!Object.hasOwn(m,'result')) p.reject(new Error('ACP 响应缺少 result'));
        else p.resolve(m.result);
      }
      if (buf.length > 16 * 1024 * 1024) throw new Error('ACP 帧过大');
    } catch (e) { stop(e); }
  });
  function request(method, params, ms) {
    return new Promise((resolve,reject) => {
      if (dead) return reject(dead);
      const id = ++seq;
      const timer = setTimeout(() => stop(new Error(`${method} 超时；执行状态未知`)), ms);
      pending.set(id, { resolve,reject,timer });
      try { send({ id,method,params }); } catch (e) { clearTimeout(timer); pending.delete(id); reject(e); }
    });
  }
  return { send, request, get dead(){return dead;}, close(){
    if (!closing) { stop(new Error('ACP 连接已关闭'), true); closing = exited; }
    return closing;
  } };
}
