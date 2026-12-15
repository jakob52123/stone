// Offline shell fixture with the OR-01 challenge; never import production adapters.
import { createHmac, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const home = process.env.AUTOPUB_HOME, port = Number(process.argv.at(-1));
if (!home || !process.env.AUTOPUB_APP_CONFIG || process.env.AUTOPUB_APP_OFFSCREEN !== '1') process.exit(2);
const dir = path.join(home, 'app'), info = path.join(dir, 'server.json'), file = path.join(dir, 'token');
const nonces = new Set();
let secret, pausedAll = false;
const server = http.createServer(async (req, res) => {
  const send = (code, data = {}, type = 'application/json') => {
    res.writeHead(code, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(typeof data === 'string' ? data : JSON.stringify(data));
  };
  const url = new URL(req.url, 'http://127.0.0.1'), route = url.pathname;
  const bad = fs.existsSync(path.join(dir, 'bad-proof'));
  const auth = req.headers['x-autopub-token'];
  if ((route === '/api/hello' && auth) || (bad && (auth || route !== '/api/hello')) || url.hash || url.searchParams.has('token')) {
    fs.writeFileSync(path.join(dir, 'violation'), 'unexpected request');
    return send(403);
  }
  if (route === '/api/hello') {
    const nonce = url.searchParams.get('nonce');
    if (!nonce || nonces.has(nonce)) return send(400);
    nonces.add(nonce);
    const proof = createHmac('sha256', bad ? 'invalid' : secret).update(nonce).digest('hex');
    return send(200, { proof });
  }
  if (route === '/') {
    if (fs.existsSync(path.join(dir, 'offline'))) return send(503);
    if (fs.existsSync(path.join(dir, 'slow'))) await new Promise(resolve => setTimeout(resolve, 2200));
    return send(200, `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>磐石</title>
      <script type="module" src="/wb/auth.js"></script><h1>桩页面</h1></html>`, 'text/html');
  }
  if (route === '/wb/auth.js') return send(200, fs.readFileSync(new URL('../../workbench/auth.js', import.meta.url), 'utf8'), 'text/javascript');
  if (route === '/api/expired' || auth !== secret) return send(401);
  if (route === '/api/health') return send(200, { ok: true });
  if (route === '/api/summary') return send(200, {
    alma: { state: 'running' }, pausedAll, needsYou: 2, next: { title: '下一期视频', at: '2030-12-19T23:15:00.000Z' },
  });
  if (req.method === 'POST' && route === '/api/pause-all') {
    let text = '';
    for await (const chunk of req) text += chunk;
    const { paused } = JSON.parse(text);
    if (typeof paused !== 'boolean') return send(400);
    pausedAll = paused;
    return send(200, { pausedAll });
  }
  send(404);
});
server.listen(port, '127.0.0.1', () => {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!fs.existsSync(file)) fs.writeFileSync(file, randomBytes(16).toString('hex'), { mode: 0o600, flag: 'wx' });
  secret = fs.readFileSync(file, 'utf8').trim();
  fs.writeFileSync(info, JSON.stringify({ port, pid: process.pid }));
});
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => {
  server.close(); fs.unlinkSync(info); process.exit(0);
});
