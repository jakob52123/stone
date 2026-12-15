import http from 'node:http';
import path from 'node:path';
import { homedir } from 'node:os';
import { parseArgs } from 'node:util';
import { mkdirSync, realpathSync, readdirSync, writeFileSync, readFileSync, statSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';
import { createHash, randomUUID } from 'node:crypto';
import { routes } from '../src/wb-works.mjs';

const { values } = parseArgs({ options: { home: { type: 'string' }, port: { type: 'string', default: '47413' } } });
if (!values.home || !/^\d+$/.test(values.port)) throw Error('使用 --home <空目录> --port <端口>');
const home = realpathSync(values.home), port = Number(values.port);
if (home.startsWith(path.join(homedir(), '.autopub')) || readdirSync(home).length || port < 1 || port > 65535) throw Error('需要独立空目录和有效端口');
const wb = path.join(home, 'workbench');
mkdirSync(wb);
const modules = routes({ home, queryReceipt: async () => ({ status: 'unknown' }) });
async function seed(name, body) {
  const result = await modules.find(r => r.path.endsWith('/' + name)).handle(null, null, body);
  if (result.status !== 200) throw Error(result.json.error);
}
// Original small landscape illustrations; the preview needs no images or network outside this home.
function picture(i) {
  const chunk = (name, data) => {
    const buf = Buffer.alloc(data.length + 12);
    buf.writeUInt32BE(data.length); buf.write(name, 4); data.copy(buf, 8);
    buf.writeUInt32BE(crc32(buf.subarray(4, -4)), buf.length - 4);
    return buf;
  };
  const header = Buffer.from([0,0,0,128,0,0,0,128,8,2,0,0,0]);
  const pixels = Buffer.alloc(128 * 385);
  const colors = [[0xffcc9c,0xc88164,0x643e48],[0x9ebdc4,0x548585,0x24454a],[0xb5b0cf,0x797999,0x3c3d60]][i];
  for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) {
    const sky = (x - 88 + i * 25) ** 2 + (y - 36) ** 2 < 240 ? 0xfff4cd : colors[0];
    const ridge = y > 66 + 18 * Math.sin(x / 23 + i) ? colors[1] : sky;
    pixels.writeUIntBE(y > 96 + 16 * Math.cos(x / 33 + i) ? colors[2] : ridge, y * 385 + 1 + x * 3, 3);
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}
const projects = ['海边日记', '山间电台', '夜班列车'].map((name, i) => ({ id: `demo-${i}`, name, path: path.join(home, name) }));
writeFileSync(path.join(wb, 'projects.json'), JSON.stringify(projects));
const images = new Map();
const assets = projects.map((p, i) => {
  mkdirSync(p.path);
  const id = randomUUID(), data = picture(i), name = ['落日与海岸', '山谷晨雾', '晚霞'][i] + '.png';
  const file = path.join(p.path, name);
  writeFileSync(file, data); images.set(id, data);
  const { size, mtimeMs, ctimeMs } = statSync(file);
  return { id, project: p.id, name, path: file, type: 'image', size, sha256: createHash('sha256').update(data).digest('hex'),
    locations: [{ path: file, mtimeMs, ctimeMs, status: '已保存原件' }], origins: [{ author: '纸帆' }], thumbnail: '/api/wb/assets/thumb?id=' + id };
});
writeFileSync(path.join(wb, 'assets.json'), JSON.stringify(assets));
for (const i of [2, 1, 0]) {
  const projectId = projects[i].id;
  const title = ['日落前最后一班船', '雨后的山路', '下一站，月台'][i];
  await seed('commit', { projectId, path: '分镜.md', baseHash: null, content: [
    '第 1 镜：风吹过码头的旗。\n第 2 镜：船靠了岸。\n第 3 镜：背影走出画面。\n第 4 镜：汽笛声渐远。',
    '第 1 镜：雾从林间散开。', '第 1 镜：窗外亮起站台灯。',
  ][i] });
  await seed('progress', { projectId, title, coverRef: assets[i].id,
    questions: [['第 3 镜要不要停一下？'], ['空镜还没有回执'], []][i],
    notes: i ? [] : [{ shot: 3, text: '等船离岸再切，留一秒海浪声。', author: '小满' }],
    ...(i === 1 ? { receipt: { tool: '画布', id: 'demo-frame', status: 'pending' } } : {}),
    ...(i === 2 ? { decision: 'returned' } : {}),
  });
}
const files = new Map(['mod-works.css', 'mod-works.js', 'ui.js', 'auth.js', 'workbench.css'].map(f => ['/' + f, f]));
files.set('/', 'dev/works.html');
const host = `127.0.0.1:${port}`;
http.createServer(async (req, res) => {
  function send(status, type, data) {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'" });
    res.end(data);
  }
  const json = (status, data) => send(status, 'application/json', JSON.stringify(data));
  try {
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== `http://${host}`)) return json(403, {});
    const url = new URL(req.url, `http://${host}`), file = files.get(url.pathname);
    if (req.method === 'GET' && file) {
      const data = readFileSync(new URL('../app/workbench/' + file, import.meta.url));
      return send(200, file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8', data);
    }
    if (req.method === 'GET' && url.pathname === '/api/wb/assets/thumb') {
      const image = images.get(url.searchParams.get('id'));
      return image ? send(200, 'image/png', image) : json(404, {});
    }
    const route = modules.find(r => r.method === req.method && r.path === url.pathname);
    if (!route) return json(404, {});
    let body;
    if (req.method === 'POST') {
      if (!/^application\/json\b/.test(req.headers['content-type'] || '')) return json(415, {});
      const parts = []; let size = 0;
      for await (const part of req) {
        if ((size += part.length) > 131072) return json(413, {});
        parts.push(part);
      }
      body = JSON.parse(Buffer.concat(parts));
    }
    const result = await route.handle(req, url, body);
    json(result.status, result.json);
  } catch { json(400, { error: '预览请求无效' }); }
}).listen(port, '127.0.0.1', () => console.log(`http://${host}/`));
