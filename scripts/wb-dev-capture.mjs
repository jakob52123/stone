import { createServer } from 'node:http';
import { parseArgs } from 'node:util';
import { crc32, deflateSync } from 'node:zlib';
import { mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { routes } from '../src/wb-capture.mjs';
import { routes as assets } from '../src/wb-assets.mjs';
import { inspectMedia } from '../src/wb-assets-media.mjs';

const { values } = parseArgs({ options: { home: { type: 'string' }, port: { type: 'string', default: '47415' } } });
if (!values.home) throw Error('请用 --home 指定空目录');
const home = await realpath(values.home), port = Number(values.port);
if ((await readdir(home)).length || !Number.isInteger(port) || port < 1 || port > 65535) throw Error('需要空目录和有效端口');
const origin = `http://127.0.0.1:${port}`, project = path.join(home, '山行短片');
await mkdir(project); await mkdir(path.join(home, 'workbench'));
await writeFile(path.join(home, 'workbench/projects.json'), JSON.stringify([{ id: 'film', name: '山行短片', path: project }]));

// Three generated landscapes for the offline demo. No external assets or network.
function landscape(n) {
  const w = 640, h = 360, raw = Buffer.alloc((w * 3 + 1) * h);
  const colors = [[0xf9d6bc, 0xfffcdf, 0xc18b74, 0x97585a, 0x493d51], [0xabc9d2, 0xffedd9, 0x8aadb0, 0x5e878f, 0x2b484f], [0x3c4564, 0xffeca7, 0x5f6483, 0x3b425d, 0x22233c]][n];
  for (let x = 0; x < w; x++) for (let y = 0; y < h; y++) {
    let level = (x - 160 - n * 145) ** 2 + (y - 94) ** 2 < 1050 ? 1 : 0;
    for (let i = 0; i < 3; i++) if (y > 146 + i * 73 + 37 * Math.sin(x / 75 + 3 * i + n) + 14 * Math.cos(x / 29 + i)) level = 2 + i;
    raw.writeUIntBE(colors[level], y * (w * 3 + 1) + 1 + 3 * x, 3);
  }
  function word(v) { const b = Buffer.alloc(4); b.writeUInt32BE(v); return b; }
  function chunk(type, b) { const data = Buffer.concat([Buffer.from(type), b]); return Buffer.concat([word(b.length), data, word(crc32(data))]); }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', Buffer.concat([word(w), word(h), Buffer.from([8, 2, 0, 0, 0])])), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const samples = [];
for (const [i, alt] of ['山间日出', '雨后青山', '月下山谷'].entries()) {
  const file = path.join(home, `${alt}.png`), jpg = file + '.jpg', bytes = landscape(i);
  await writeFile(file, bytes);
  await inspectMedia(file, 'image', jpg);
  const thumb = (await readFile(jpg)).toString('base64');
  const item = { type: 'image', alt, author: '山野影社', width: 640, height: 360, url: `${origin}/sample/${i}.png`, thumb };
  samples.push({ file, bytes, item });
}
const scan = async (_, url) => {
  const p = new URL(url).pathname;
  if (p === '/locked') return { status: 'needs_user', shots: [] };
  const items = samples.map(s => s.item);
  if (p === '/preview') return { status: 'ready', items: [{ ...items[2], preview: true }] };
  return { status: 'ready', items: p === '/single' ? items.slice(0, 1) : items };
};
const download = async url => {
  const { bytes } = samples.find(s => s.item.url === url);
  return { mime: 'image/png', stream: Readable.from([bytes]), size: bytes.length };
};
const api = [...routes({ home, scan, download, allowLoopback: true }),
  ...assets({ home }).filter(r => /\/(thumb|image-chunk)$/.test(r.path))];
const pages = new Map([['/', ['dev/capture.html', 'text/html']], ['/mod-capture.js', ['mod-capture.js', 'text/javascript']], ['/mod-capture.css', ['mod-capture.css', 'text/css']]]);
createServer(async (req, res) => {
  function send(code, content, mime = 'application/json') {
    res.writeHead(code, { 'Content-Type': mime, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
    res.end(mime === 'application/json' ? JSON.stringify(content) : content);
  }
  try {
    const u = new URL(req.url, origin), p = u.pathname;
    if (req.headers.host !== `127.0.0.1:${port}` || (req.method !== 'GET' && req.headers.origin !== origin)) return send(403, {});
    if (pages.has(p)) {
      const [file, mime] = pages.get(p);
      return send(200, await readFile(new URL('../app/workbench/' + file, import.meta.url)), mime + '; charset=utf-8');
    }
    if (p === '/gallery') return send(200, '<meta name="author" content="山野影社">' + samples.map(({ item }) => `<img width="280" alt="${item.alt}" src="${item.url}">`).join(''), 'text/html; charset=utf-8');
    const sample = samples.find(s => s.item.url === u.href);
    if (sample) return send(200, sample.bytes, 'image/png');
    const r = api.find(r => r.path === p && r.method === req.method);
    if (!r) return send(404, {});
    let raw = '';
    for await (const part of req) { raw += part; if (raw.length > 131072) return send(413, {}); }
    const body = JSON.parse(raw || '{}');
    if (body.path != null) body.path = samples[0].file;
    const result = await r.handle(req, u, body);
    return result.file ? send(200, await readFile(result.file), result.mime) : send(result.status, result.json);
  } catch { send(400, { error: '预览请求无效' }); }
}).listen(port, '127.0.0.1', () => console.log(origin));
