import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { mkdir, readdir, readFile, realpath, writeFile, copyFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { stream, media } from '../src/app-files.mjs';
import { routes as assets } from '../src/wb-assets.mjs';
import { routes } from '../src/wb-review.mjs';

const { values } = parseArgs({ options: { home: { type: 'string' }, port: { type: 'string', default: '47417' } } });
if (!values.home || !/^\d+$/.test(values.port)) throw Error('使用 --home <空目录> --port <端口>');
const home = await realpath(values.home), user = await realpath(os.homedir());
const prod = path.join(user, '.autopub');
if (home === user || home === prod || home.startsWith(prod + path.sep) || (await readdir(home)).length) throw Error('请指定独立的空目录');
const wb = path.join(home, 'workbench'), project = { id: 'bay', name: '海湾来信', path: path.join(home, 'bay') };
await mkdir(wb);
await mkdir(project.path);
await writeFile(path.join(wb, 'projects.json'), JSON.stringify([project]));
const table = routes({ home });
const collect = assets({ home }).find(r => r.path.endsWith('/collect'));
async function seed(action, data) {
  const route = action === 'collect' ? collect : table.find(r => r.path.endsWith('/' + action));
  const r = await route.handle(null, null, { projectId: project.id, ...data });
  if (r.status !== 200) throw Error(r.json.error);
  return r.json;
}

// Entirely local, synthetic footage: a slow push across a bay, then a cut to dusk.
function illustration(dusk) {
  const w = 1280, h = 720, rgb = Buffer.alloc(w * h * 3);
  const palette = dusk ? [[34,47,81],[236,132,108],[98,86,118],[58,61,93],[29,39,64]] :
    [[109,163,186],[255,217,166],[132,156,161],[63,108,129],[32,64,81]];
  const sun = dusk ? 815 : 854, cy = dusk ? 340 : 243;
  for (let x = 0; x < w; x++) {
    const ridges = [0,1,2].map(i => 356 + i * 45 - (1 - x / w) ** 4 * 240 + 35 * Math.sin(x / 115 + i * 2) + 8 * Math.cos(x / 28 + i) + 2 * Math.cos(x / 7));
    for (let y = 0; y < h; y++) {
      const sea = y > 460, sunlit = (x - sun) ** 2 + (y - cy) ** 2 < 75 ** 2;
      const ripple = Math.sin(y * 17.9 + Math.sin(x / 90)) * 9 + Math.cos(y * 2.9 + x / 20) * 4;
      let ink = sunlit ? [255,241,190] : null;
      if (sea) {
        if (Math.abs(x - sun + ripple * 3) < (y - 390) * .36 && ripple > 1) ink = [252,198,134];
      } else for (let i = 0; i < 3; i++) if (y >= ridges[i]) ink = palette[i + 2];
      // Sail and hull, their reflection broken up by the waves.
      const u = x - 580, v = 565 - y;
      if ((v >= 6 && v < 141 && u < -2 && u > (v - 142) * .59) || (v > 6 && v < 110 && u > 3 && u < (110 - v) * .47)) ink = [250,229,192];
      if ((v > -14 && v <= 0 && Math.abs(u + 10) < 80 + v) || (v >= 0 && v < 149 && Math.abs(u) <= 2) || (v < -15 && v > -62 && Math.abs(u + ripple * 3) < 50 && ripple > 5)) ink = palette[4];
      const mix = sea ? (y - 460) / 310 : y / 460;
      for (let c = 0; c < 3; c++) rgb[(y * w + x) * 3 + c] = ink ? ink[c] : Math.max(0, Math.min(255, palette[sea ? 2 : 0][c] * (1 - mix) + palette[sea ? 4 : 1][c] * mix + (sea ? ripple : 0)));
    }
  }
  return Buffer.concat([Buffer.from(`P6\n${w} ${h}\n255\n`), rgb]);
}
const stills = Buffer.concat([illustration(false), illustration(true)]);
const ids = [];
for (let i = 0; i < 3; i++) {
  const name = `海湾来信-成片-v${i + 1}`, file = path.join(home, name + '.mp4');
  const cut = 102 - i * 6;
  try {
    execFileSync('ffmpeg', ['-v','error','-f','image2pipe','-vcodec','ppm','-i','pipe:0','-vf',
      `zoompan=z='1+mod(on,${cut})*0.0008':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d='if(eq(in,0),${cut},${144-cut})':s=960x540:fps=12`,
      '-c:v','libx264','-preset','veryfast','-pix_fmt','yuv420p','-movflags','+faststart', file], { input: stills, timeout: 20000 });
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    if (i === 2) break;
    await copyFile(new URL(`../test/fixtures/wb-review/${i ? 'gold' : 'blue'}.mp4`, import.meta.url), file);
  }
  const { asset } = await seed('collect', { kind: 'file', project: project.id, path: file, reference: true, author: '帆影工作室' });
  ids.push(asset.id);
}
const first = (await seed('version', { assetId: ids[0] })).versions[0];
const target = { v: 1, hash: first.hash, round: first.round };
const stamp = ids.length === 3 ? '00:08' : '00:01';
await seed('note', { ...target, time: stamp, text: '这段拖，提前半秒，别动别的。' });
await seed('result', { ...target, revision: 1, channel: 'app', verdict: 'revise' });
await seed('version', { base: first.round, assetId: ids[1], changes: [`${stamp} 切到暮色的镜头提前半秒，其他没动。`], compressed: true });

const pages = new Map([['/', ['dev/review.html','text/html']], ['/dev/review.html', ['dev/review.html','text/html']],
  ['/mod-review.js', ['mod-review.js','text/javascript']], ['/mod-review.css', ['mod-review.css','text/css']]]);
const origin = `http://127.0.0.1:${Number(values.port)}`;
const server = http.createServer(async (req, res) => {
  function json(status, value) { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
  try {
    if (`http://${req.headers.host}` !== origin || (req.headers.origin && req.headers.origin !== origin)) return json(403, { error: '仅限同源预览' });
    const url = new URL(req.url, origin), method = req.method === 'HEAD' ? 'GET' : req.method;
    if (method === 'GET' && pages.has(url.pathname)) {
      const [file, type] = pages.get(url.pathname);
      res.setHeader('Content-Type', type + '; charset=utf-8');
      return res.end(await readFile(new URL('../app/workbench/' + file, import.meta.url)));
    }
    const route = table.find(r => r.path === url.pathname && r.method === method);
    if (!route) return json(404, { error: '不存在' });
    let body;
    if (method === 'POST') {
      if (!/^application\/json\b/.test(req.headers['content-type'] || '')) return json(415, { error: '需要 JSON' });
      const chunks = []; let size = 0;
      for await (const chunk of req) {
        if ((size += chunk.length) > 131072) return json(413, { error: '请求太大' });
        chunks.push(chunk);
      }
      body = JSON.parse(Buffer.concat(chunks));
    }
    const r = await route.handle(req, url, body);
    if (r.file) return await stream(req, res, await media('video', r.file));
    json(r.status, r.json);
  } catch (e) { if (!res.headersSent) json(400, { error: e.message }); else res.destroy(); }
});
server.listen(Number(values.port), '127.0.0.1', () => console.log(origin));
