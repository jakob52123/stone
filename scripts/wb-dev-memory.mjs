import http from 'node:http';
import { mkdir, readFile, readdir, realpath, rename, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { routes } from '../src/wb-memory.mjs';

const { values } = parseArgs({ options: { home: { type: 'string' }, port: { type: 'string' } } });
const port = Number(values.port);
if (!values.home || !/^\d+$/.test(values.port) || port > 65535) {
  throw Error('用法：node scripts/wb-dev-memory.mjs --home <已存在的空目录> --port <端口，0 为随机端口>');
}
const home = await realpath(values.home);
const production = path.join(await realpath(os.homedir()), '.autopub');
const productionPaths = [production, await realpath(production).catch(() => production)];
if (productionPaths.some(dir => dir === home || home.startsWith(dir + path.sep)) ||
  (await readdir(home)).length) throw Error('预览只允许使用临时空目录');
const wb = path.join(home, 'workbench');
const mockTrash = path.join(home, 'preview-trash');
await mkdir(wb, { mode: 0o700 });
await mkdir(mockTrash, { mode: 0o700 });
const demo = [
  ['样例知识库/00-关于我/协作档案.md', '# 协作档案\n\n短片先看镜头清单，再确认拍摄时间。\n录音结束后留十秒环境声。\n', 1440],
  ['默认规则/CLAUDE.md', '# 协作习惯\n\n先用两句话说明本轮要做什么。修改定稿前，请先确认范围。\n', 14400],
  ['松林计划/片头.md', '# 片头与字幕\n\n片头保留现场声音，字幕不要挡住人物。\n', 4320],
  ['松林计划/第12条/台词.md', '# 第 12 条 · 台词 v3\n\n镜头还没亮，窗外已经有人在扫地。\n', 12],
  ['雨巷短片/画风.md', '# 雨巷短片 · 画风\n\n保留两种画风，并排对比。\n', 1440],
];
for (const [relative, content, minutes] of demo) {
  const file = path.join(wb, relative);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content, { flag: 'wx' });
  const time = new Date(Date.now() - minutes * 60000);
  await utimes(file, time, time);
}
await writeFile(path.join(wb, 'memory.json'), JSON.stringify({ sources: [
  { path: '样例知识库' }, { path: '默认规则/CLAUDE.md', readOnly: true },
  { path: '松林计划', project: '松林计划' }, { path: '雨巷短片', project: '雨巷短片' },
] }, null, 2), { flag: 'wx' });
const moduleRoutes = routes({ home, trash: async file => {
  if (!file.startsWith(wb + path.sep)) throw Error('预览不得移动样例目录以外的文件');
  await rename(file, path.join(mockTrash, `${randomUUID()}-${path.basename(file)}`));
} });
const files = new Map([
  ['/app/workbench/dev/memory.html', 'text/html'],
  ['/app/workbench/mod-memory.js', 'text/javascript'],
  ['/app/workbench/mod-memory.css', 'text/css'],
]);
function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}
async function readBody(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
    throw Object.assign(Error('需要 JSON'), { status: 415 });
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 131072) return null;
    chunks.push(chunk);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* invalid JSON */ }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw Object.assign(Error('需要 JSON 对象'), { status: 400 });
  return body;
}
const server = http.createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  const host = `127.0.0.1:${server.address().port}`;
  if (req.headers.host !== host || (req.headers.origin !== undefined && req.headers.origin !== `http://${host}`)) {
    return json(res, 403, { error: '仅允许访问本机预览' });
  }
  try {
    const url = new URL(req.url, `http://${host}`);
    if (req.method === 'GET') {
      if (url.pathname === '/') {
        res.writeHead(302, { Location: '/app/workbench/dev/memory.html' });
        return res.end();
      }
      if (files.has(url.pathname)) {
        const bytes = await readFile(new URL('..' + url.pathname, import.meta.url));
        res.writeHead(200, { 'Content-Type': files.get(url.pathname) + '; charset=utf-8' });
        return res.end(bytes);
      }
    }
    const route = moduleRoutes.find(r => r.path === url.pathname && r.method === req.method);
    if (!route) return json(res, 404, { error: '没有这个接口' });
    const body = req.method === 'GET' ? undefined : await readBody(req);
    if (body === null) return json(res, 413, { error: '请求太大' });
    const result = await route.handle(req, url, body);
    return json(res, result.status, result.json);
  } catch (e) {
    return json(res, e.status || 500, { error: e.status ? e.message : '预览请求失败' });
  }
});
server.listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${server.address().port}/app/workbench/dev/memory.html`));
