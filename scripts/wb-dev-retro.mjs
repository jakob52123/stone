import { createServer } from 'node:http';
import { parseArgs } from 'node:util';
import { mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { routes } from '../src/wb-retro.mjs';

const { values } = parseArgs({ options: { home: { type: 'string' }, port: { type: 'string', default: '47412' } } });
if (!values.home) throw Error('请用 --home 指定空的临时目录');
const home = await realpath(values.home), port = Number(values.port);
const live = path.join(homedir(), '.autopub');
if (home === live || home.startsWith(live + path.sep) || (await readdir(home)).length) throw Error('仅允许空的临时目录');
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('端口无效');
const project = path.join(home, 'sample'), wb = path.join(home, 'workbench');
await mkdir(project); await mkdir(wb);
await writeFile(path.join(wb, 'projects.json'), JSON.stringify([{ id: 'demo', name: '海边短片', path: project }]));
await writeFile(path.join(project, '分镜.json'), JSON.stringify({ version: 'v2', shots: [
  { n: 1, from: 0, to: 3 }, { n: 2, from: 3, to: 6 }, { n: 3, from: 6, to: 9 }, { n: 4, from: 9, to: 13 },
] }));
const api = routes({ home });
async function seed(name, data) {
  const route = api.find(r => r.path.endsWith('/' + name) && r.method === 'POST');
  const result = await route.handle({}, route.path, data);
  if (result.status !== 200) throw Error(result.json.error);
  return result.json.work;
}
const published = Math.floor(Date.now() / 60000) * 60000 - 96 * 3600000;
const work = await seed('works', { platform: 'douyin', title: '第 5 条 · 潮汐', url: 'https://example.invalid/video/tide',
  publishedAt: published, type: '纪实短片', version: 'v2', skills: ['节奏 v2', '转场 v1'], cost: '12 元', projectId: 'demo',
  hypothesis: '开场先给涨潮后的画面，再讲潮水为什么会退，能不能让更多人看完前 3 秒？' });
await seed('snapshots', { workId: work.id, data: { collectedAt: published + 24 * 3600000, plays: 1240, completionRate: 29,
  likes: 98, comments: 11, shares: 8, avgWatchSeconds: 7.3, retention: [100, 86, 74, 61, 60, 58, 55, 54, 34, 33, 32, 31, 30, 29] } });
const second = await seed('works', { platform: 'kuaishou', title: '雨后的街道', url: 'https://example.invalid/video/rain',
  publishedAt: published - 48 * 3600000, type: '纪实短片', version: 'v1', skills: ['节奏 v2'], cost: '0 元',
  hypothesis: '首句换成问题，完播率会提高吗？' });
await seed('snapshots', { workId: second.id, data: { collectedAt: published - 17 * 3600000,
  plays: 681, completionRate: 34, likes: 68, comments: 0, shares: 12, avgWatchSeconds: 9.5 } });
const files = new Map([['/', 'dev/retro.html'], ...['workbench.css', 'ui.js', 'auth.js', 'mod-retro.js', 'mod-retro.css'].map(f => ['/wb/' + f, f])]);
const origin = `http://127.0.0.1:${port}`;
createServer(async (req, res) => {
  const send = (status, data, mime = 'application/json') => {
    res.writeHead(status, { 'Content-Type': `${mime}; charset=utf-8`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY' });
    res.end(mime === 'application/json' ? JSON.stringify(data) : data);
  };
  try {
    if (req.headers.host !== `127.0.0.1:${port}` || (req.headers.origin && req.headers.origin !== origin)) return send(403, {});
    const url = new URL(req.url, origin), file = files.get(url.pathname);
    if (req.method === 'GET' && file) {
      const mime = file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html';
      return send(200, await readFile(new URL('../app/workbench/' + file, import.meta.url)), mime);
    }
    const route = api.find(r => r.method === req.method && r.path === url.pathname);
    if (!route) return send(404, {});
    let body;
    if (req.method === 'POST') {
      if (!req.headers['content-type']?.startsWith('application/json')) return send(415, {});
      const chunks = []; let bytes = 0;
      for await (const chunk of req) {
        if ((bytes += chunk.length) > 131072) return send(413, { error: '请求超过 128 KB' });
        chunks.push(chunk);
      }
      body = JSON.parse(Buffer.concat(chunks).toString());
    }
    const result = await route.handle(req, url, body);
    send(result.status, result.json);
  } catch { send(400, { error: '预览请求无效' }); }
}).listen(port, '127.0.0.1', () => console.log(origin));
