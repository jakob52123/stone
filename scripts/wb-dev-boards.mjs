import { createServer } from 'node:http';
import { mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { deflateSync, crc32 } from 'node:zlib';
import { routes } from '../src/wb-boards.mjs';
import { routes as assetRoutes } from '../src/wb-assets.mjs';

const { values } = parseArgs({ options: { home: { type:'string' }, port: { type:'string', default:'47416' } } });
const home = await realpath(values.home), port = Number(values.port);
if ((await readdir(home)).length || home.split('/').includes('.autopub')) throw Error('--home 必须是空的临时目录');
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('端口无效');
const wb = join(home, 'workbench'), projectId = 'ferry', project = join(home, '渡口');
await mkdir(wb); await mkdir(project);
await writeFile(join(wb, 'projects.json'), JSON.stringify([{ id: projectId, name:'渡口', path:project }]));

// Two synthetic reference frames. Keep the preview offline, including the thumbnails.
function frame(night) {
  const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
  function chunk(type, data) {
    const payload = Buffer.concat([Buffer.from(type), data]);
    return Buffer.concat([u32(data.length), payload, u32(crc32(payload))]);
  }
  const w = 480, h = 270, bytes = Buffer.alloc((w*3+1)*h);
  const ink = night ? [12,28,51] : [64,55,65], light = night ? [229,241,248] : [255,245,200];
  const top = night ? [34,57,99] : [231,139,104], horizon = night ? [112,157,180] : [255,214,145];
  const x0 = night ? 322 : 152, y0 = night ? 71 : 112;
  for (let y=0; y<h; y++) for (let x=0; x<w; x++) {
    const water = y > 160, t = water ? (h-y)/110 : y/160;
    const wave = Math.sin(2*x+51*y) + Math.sin(.09*x+5*y);
    let rgb = top.map((v,i) => (v*(1-t)+horizon[i]*t)*(water ? .82+wave*.05 : 1));
    if (Math.hypot(x-x0,y-y0)<26 || (water && Math.abs(x-x0+wave*9)<28 && wave>.6)) rgb = light;
    if (!water && y > 136+17*Math.sin(x*.02)+5*Math.sin(x*.05)) rgb = ink;
    if ((y>201 && y<215 && Math.abs(x-236)<58-(y-201)) || (y>180 && y<=201 && Math.abs(x-224)<26+(y-180)*.32)) rgb=ink;
    if (y>185 && y<197 && x>202 && x<246 && x%12>2) rgb=light;
    bytes.set(rgb, y*(w*3+1)+1+x*3);
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'), chunk('IHDR',Buffer.concat([u32(w),u32(h),Buffer.from([8,2,0,0,0])])),chunk('IDAT',deflateSync(bytes)),chunk('IEND',Buffer.alloc(0))]);
}
const library = assetRoutes({ home });
const collect = library.find(r => r.path.endsWith('/collect'));
const api = routes({ home });
const result = api.find(r => r.path.endsWith('/result'));
for (const night of [false,true]) {
  const name = night ? '月下渡船' : '落日渡船';
  const saved = await collect.handle(null,null,{ kind:'image', name, author:'纸舟画室', project:projectId, base64:frame(night).toString('base64') });
  if (saved.status !== 200) throw Error(saved.json.error);
  const text = [
    '| 镜号 | 画面 | 台词 | 时长 | 引用素材 |','|---|---|---|---|---|',
    `| 1 | ${night ? '月亮翻过山脊，渡船从暗处驶入银色水面。' : '落日贴近山尖，渡船切开一道金光。'} | 末班船，等一等！ | 4 秒 | ${name} |`,
    `| 2 | ${night ? '推近船舱，一扇扇窗次第亮起。' : '推近船舱，玻璃上掠过一片晚霞。'} | 去哪儿？ | 3 秒 | ${name} |`,
    '| 3 | 近景，女孩把船票对折，又慢慢展开。 | 我想回家。 | 6 秒 | 无 |',
    `| 4 | ${night ? '渡船驶过月影，水面重又合拢。' : '逆光远景，渡船驶向山后的余晖。'} | 那就上船吧。 | 4 秒 | ${name} |`,
  ].join('\n');
  const out = await result.handle(null, null, { projectId, sessionId: 'demo', agent:'离线示例', skills:[{name:'短片分镜', version:'v1'}], text });
  if (out.status !== 200) throw Error(out.json.error);
}
const files = new Map([['/','dev/boards.html'], ...['workbench.css','ui.js','auth.js','mod-boards.js','mod-boards.css'].map(f => ['/wb/'+f,f])]);
const thumbs = library.find(r => r.path.endsWith('/thumb'));
const server = createServer(async (req,res) => {
  const send = (code, mime, data) => { res.writeHead(code, { 'Content-Type':mime, 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff' }); res.end(data); };
  const json = (code, value) => send(code,'application/json; charset=utf-8',JSON.stringify(value));
  try {
    const origin = `http://${req.headers.host}`;
    if (!['localhost','127.0.0.1'].some(h => req.headers.host === `${h}:${port}`) || (req.headers.origin && req.headers.origin !== origin)) return json(403,{});
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    const url = new URL(req.url,origin), file = files.get(url.pathname);
    if (req.method === 'GET' && file) {
      const mime = file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html';
      return send(200,mime+'; charset=utf-8',await readFile(new URL('../app/workbench/'+file,import.meta.url)));
    }
    const route = [...api,thumbs].find(r => r.method === req.method && r.path === url.pathname);
    if (!route) return json(404,{});
    let body;
    if (req.method === 'POST') {
      if (!req.headers['content-type']?.startsWith('application/json')) return json(415,{});
      let s = ''; req.setEncoding('utf8');
      for await (const part of req) { s += part; if (s.length > 131072) return json(413,{}); }
      body = JSON.parse(s);
    }
    const out = await route.handle(req,url,body);
    if (out.file) return send(out.status,out.mime,await readFile(out.file));
    json(out.status,out.json);
  } catch { json(400,{ error:'预览请求无效' }); }
});
server.listen(port,'127.0.0.1',() => console.log(`http://127.0.0.1:${port}/`));
