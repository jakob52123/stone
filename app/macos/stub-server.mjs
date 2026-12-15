// Offline fixture for the native shell. No adapters, jobs, notifications or login items.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

const [command, flag, n] = process.argv.slice(2);
const port = Number(n), home = process.env.AUTOPUB_HOME;
if (command !== 'app-server' || flag !== '--port' || !Number.isInteger(port) || port < 1 || port > 65535 || !home) {
  console.error('用法：AUTOPUB_HOME=<临时目录> node stub-server.mjs app-server --port N'); process.exit(2);
}
const dir = path.join(home, 'app'), info = path.join(dir, 'server.json');
let token, pausedAll = false, ownsInfo = false;
const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
const server = http.createServer(async (req, res) => {
  const send = (code, data = {}, type = 'application/json') => {
    res.writeHead(code, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    res.end(type === 'application/json' ? JSON.stringify(data) : data);
  };
  try {
    if (!hosts.has(req.headers.host)) return send(421);
    if (req.method !== 'GET' && req.headers.origin && ![...hosts].some(h => req.headers.origin === `http://${h}`)) return send(403);
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    if (req.method === 'GET' && url.pathname === '/wb/auth.js') return send(200,fs.readFileSync(new URL('../workbench/auth.js',import.meta.url),'utf8'),'text/javascript');
    if (url.pathname !== '/' && req.headers['x-autopub-token'] !== token) return send(401);
    if (req.method === 'GET') {
      if (url.pathname === '/') return send(200, '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>磐石</title><script type="module" src="/wb/auth.js"></script><h1>桩页面</h1></html>', 'text/html');
      if (url.pathname === '/api/health') return send(200, { ok: true });
      if (url.pathname === '/api/summary') return send(200, {
        alma: { state: 'running', lastMessageAt: null }, tick: { state: 'stopped', lastRunAt: null, lastOk: null },
        pausedAll, needsYou: 2, next: { jobId: 'sample', title: '下一期视频', at: '2030-12-19T23:15:00.000Z' }
      });
    }
    if (req.method === 'POST' && url.pathname === '/api/pause-all') {
      if (req.headers['content-type']?.split(';')[0] !== 'application/json') return send(415);
      let text = '';
      for await (const chunk of req) { text += chunk; if (text.length > 2048) return send(413); }
      const data = JSON.parse(text);
      if (typeof data?.paused !== 'boolean') return send(400);
      pausedAll = data.paused; return send(200, { pausedAll });
    }
    send(404);
  } catch { send(400); }
});
server.on('error', () => { console.error('不能启动桩服务，请检查端口和数据目录。'); process.exit(1); });
server.listen(port, '127.0.0.1', () => {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'token');
  try { fs.writeFileSync(file, randomBytes(16).toString('hex'), { mode: 0o600, flag: 'wx' }); }
  catch (e) { if (e.code !== 'EEXIST') throw e; }
  token = fs.readFileSync(file, 'utf8').trim();
  if (!/^[a-f0-9]{32}$/.test(token)) throw Error('无效的桩服务口令文件');
  const tmp = `${info}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ port, pid: process.pid, startedAt: new Date().toISOString() }), { mode: 0o600, flag: 'wx' });
  fs.renameSync(tmp, info); ownsInfo = true;
});
process.on('exit', () => {
  if (ownsInfo && fs.existsSync(info) && JSON.parse(fs.readFileSync(info)).pid === process.pid) fs.unlinkSync(info);
});
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { server.close(); process.exit(0); });
