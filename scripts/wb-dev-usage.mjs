import { createServer } from 'node:http';
import { mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { routes } from '../src/wb-usage.mjs';

const { values } = parseArgs({ options: { home: { type: 'string' }, port: { type: 'string', default: '47414' } } });
const port = Number(values.port);
if (!values.home || !Number.isInteger(port) || port < 1 || port > 65535) {
  throw Error('node scripts/wb-dev-usage.mjs --home <empty directory> --port 47414');
}
const home = await realpath(values.home);
const live = path.join(homedir(), '.autopub');
if (home === live || home.startsWith(live + path.sep) || (await readdir(home)).length) {
  throw Error('请指定空的临时目录');
}
const dir = path.join(home, 'workbench', 'sessions');
await mkdir(dir, { recursive: true, mode: 0o700 });
// Same session shape as workbench.mjs; mock provider snapshots, no CLI processes.
const samples = [
  ['claude', { used: 76000, size: 200000, categories: [
    { name: '系统', tokens: 6000 }, { name: 'Skills', tokens: 4000 },
    { name: '对话', tokens: 54000 }, { name: '附件', tokens: 12000 },
    { name: 'MCP 工具', tokens: 18500, deferred: true },
  ] }],
  ['codex', { percentage: 37 }],
  ['pi', { input: 161000, output: 3000, cacheRead: 16000, cacheWrite: 0, contextWindow: 200000 }],
  ['gemini', undefined],
];
for (const [index, [agent, usage]] of samples.entries()) {
  const id = `00000000-0000-4000-8000-00000000000${index}`;
  const session = { id, agent, messages: [{ role: 'assistant', agent, usage }] };
  await writeFile(path.join(dir, id + '.json'), JSON.stringify(session), { flag: 'wx', mode: 0o600 });
}
const files = new Map([
  ['/', ['dev/usage.html', 'text/html']],
  ['/wb/workbench.css', ['workbench.css', 'text/css']],
  ['/wb/mod-usage.css', ['mod-usage.css', 'text/css']],
  ['/wb/mod-usage.js', ['mod-usage.js', 'text/javascript']],
]);
const handlers = routes({ home });
const host = `127.0.0.1:${port}`;
createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.headers.host !== host && req.headers.host !== `localhost:${port}`) return res.writeHead(421).end();
  if (req.method !== 'GET') return res.writeHead(405).end();
  try {
    const url = new URL(req.url, `http://${host}`);
    const route = handlers.find(r => r.path === url.pathname && r.method === req.method);
    if (route) {
      const { status, json } = await route.handle(req, url);
      return res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(json));
    }
    const file = files.get(url.pathname);
    if (!file) return res.writeHead(404).end();
    const data = await readFile(new URL('../app/workbench/' + file[0], import.meta.url));
    res.writeHead(200, { 'Content-Type': file[1] + '; charset=utf-8' }).end(data);
  } catch { res.writeHead(500).end(); }
}).listen(port, '127.0.0.1', () => console.log(`http://${host}/`));
