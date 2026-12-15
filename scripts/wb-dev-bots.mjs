import { createServer } from 'node:http';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { parseArgs } from 'node:util';
import { routes, start } from '../src/wb-bots.mjs';

const { values } = parseArgs({ options: { home: { type: 'string' }, port: { type: 'string', default: '47411' }, avatars: { type: 'string' } } });
const port = Number(values.port);
if (!values.home || !Number.isInteger(port) || port < 1 || port > 65535) throw Error('请指定 --home <空目录> --port <端口>');
const home = realpathSync(values.home), realHome = resolve(homedir(), '.autopub');
if (home === realHome || home.startsWith(realHome + '/') || readdirSync(home).length) throw Error('仅限空的临时目录');
const wb = join(home, 'workbench');
mkdirSync(wb);
if (values.avatars) {
  mkdirSync(join(home, 'app/assets'), { recursive: true });
  for (const key of ['xuanti', 'fupan', 'yunying']) {
    const name = `bot-${key}.svg`;
    copyFileSync(join(values.avatars, name), join(home, 'app/assets', name));
  }
}
const seed = (file, value) => writeFileSync(join(wb, file), JSON.stringify(value), { flag: 'wx' });
seed('projects.json', ['海边日记', '周末拍什么'].map((name, i) => {
  const path = join(home, `demo-${i}`); mkdirSync(path); return { id: `p${i}`, name, path };
}));
seed('assets.json', [
  { id: 'a1', name: '潮汐表', status: '仅存出处', description: '留言问下班后还有没有时间赶海。',
    origins: [{ author: '蓝贝壳', source: 'https://example.org/tides', addedAt: '2026-12-13T03:10:00Z' }] },
  { id: 'a2', name: '海堤延时', status: '已保存原件', origins: [{ author: '风筝线' }] },
  { id: 'a3', name: '沙滩脚印', status: '已保存原件', origins: [{ author: '半帆' }] },
]);
const items = [
  { title: '下班才出发，还赶得上退潮吗？', evidence: '蓝贝壳的留言问到，傍晚六点到海边还能不能赶海。', assets: [{ ref: 'a2' }], missing: '周五的日落时间' },
  { title: '同一片沙滩，为什么今天多走了十分钟？', evidence: '潮汐表里，两天的低潮时间相差近一小时。', assets: [{ ref: 'a3' }], missing: '同一机位的两张对照图' },
];
let ms = Date.parse('2026-12-13T00:58:00Z');
const api = routes({ home });
const service = start({ home, now: () => ms, runAgent: async () => JSON.stringify({ items, gaps: ['未采集实时热榜'] }) });
await service.ready;
ms += 6 * 60000;
await service.tick(); // Yesterday's missed issue remains available for manual makeup.
mkdirSync(join(wb, 'bots/retro/deliveries'));
seed('bots/retro/deliveries/2026-12-14.json', {
  id: 'd-example', botId: 'retro', period: '2026-12-14', createdAt: '2026-12-14T01:00:00Z', scope: '上周两条赶海短片的 +24h 快照',
  sources: [{ title: '赶海实验 · 小满潮', url: '', path: '快照/海边.csv', collectedAt: '2026-12-13T02:00:00Z' }],
  gaps: ['只有汇总数据，不判断第几秒掉人'], feedback: [], adopted: null, status: 'delivered',
  items: [{ id: 'i1', title: '下条只改第一句，先问时间够不够', evidence: '问题开场的样片完播率高了 3 个百分点，样本不足。', assets: [], missing: '相同时段再拍一组' }],
  report: { hypothesis: '开头先抛问题，完播率会更高吗？', dataEnough: false, why: '仅两条样片', dropShot: null,
    nextChange: '下条只改开场，先问时间够不够', markdown: '只有两条样片，尚不能下结论。\n没有逐秒留存，无法定位到镜头。\n下一条只换开场，其他条件保持一致。' },
});
ms = Date.parse('2026-12-14T01:00:00Z');
await service.tick();
const staticFiles = new Map([['/', 'dev/bots.html'], ...['workbench.css', 'ui.js', 'auth.js', 'mod-bots.css', 'mod-bots.js'].map(f => ['/' + f, f])]);
const origin = `http://127.0.0.1:${port}`;
const server = createServer(async (req, res) => {
  const send = (code, value, mime = 'application/json') => {
    res.writeHead(code, { 'Content-Type': mime + '; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' });
    res.end(typeof value === 'string' ? value : JSON.stringify(value));
  };
  try {
    if (req.headers.host !== `127.0.0.1:${port}` || (req.headers.origin && req.headers.origin !== origin)) return send(403, {});
    const u = new URL(req.url, origin), file = staticFiles.get(u.pathname);
    if (file && req.method === 'GET') {
      let source = readFileSync(new URL('../app/workbench/' + file, import.meta.url), 'utf8');
      if (file.endsWith('.css') && ['dark','light'].includes(u.searchParams.get('theme'))) {
        source = source.replaceAll('@media(prefers-color-scheme:dark)', u.searchParams.get('theme') === 'dark' ? '@media all' : '@media not all');
      }
      return send(200, source, file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html');
    }
    const route = api.find(r => r.path === u.pathname && r.method === req.method);
    if (!route) return send(404, {});
    let body;
    if (req.method === 'POST') {
      if (!req.headers['content-type']?.startsWith('application/json')) return send(415, {});
      let raw = ''; req.setEncoding('utf8');
      for await (const chunk of req) { raw += chunk; if (raw.length > 131072) return send(413, {}); }
      body = JSON.parse(raw);
    }
    const { status, json } = await route.handle(req, u, body);
    send(status, json);
  } catch { send(400, { error: '请求无效' }); }
});
server.once('close', () => service.stop());
server.listen(port, '127.0.0.1', () => console.log(origin));
