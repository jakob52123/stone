import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { routes } from '../src/wb-capture.mjs';
import { scanPage } from '../src/wb-capture-ego.mjs';
import { routes as assets } from '../src/wb-assets.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');
const first = '<img src="/first.png" alt="山间日出">', second = '<img src="/second.gif" alt="雨后青山" data-author="投稿人乙">';
// One synthetic solid-blue VP8 frame, generated offline; no codec dependency in CI.
const webm = Buffer.from('GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwH/////////EU2bdKtNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHLTbuMU6uEElTDZ1OsggEY7AEAAAAAAABoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmpSrXsYMPQkBNgIxMYXZmNjMuMS4xMDJXQYxMYXZmNjMuMS4xMDIWVK5ryK4BAAAAAAAAP9eBAXPFiJX4RTzXEh5cnIEAIrWcg3VuZIiBAIaFVl9WUDiDgQEj44OEO5rKAOCQsIEQuoEQmoECVbCEVbmBARJUw2fWc3OfY8CAZ8iZRaOHRU5DT0RFUkSHjExhdmY2My4xLjEwMnNzsWPAi2PFiJX4RTzXEh5cZ8igRaOHRU5DT0RFUkSHk0xhdmM2My4xLjEwMiBsaWJ2cHgfQ7Z1wueBAKO9gQAAgLACAJ0BKhAAEAAARwiFhYiZhIgCAgJ1qgP4Agz9+wD+/00S//xKp/Eqn8Sqf/Eqn/0Yfww/hh/eEA==', 'base64');
const gallery = first + '<video src="/clip.webm#t=0,1" aria-label="山谷短片"></video>' + second;
const pages = { '/one': first, '/gallery': gallery, '/another.html': '<img src="/same.png" alt="另一页">',
  '/restricted': '<video src="/clip.webm" controlslist="nodownload"></video>',
  '/locked': '请先登录' + first, '/denied': first, '/verify': '安全验证', '/pay': '会员专享', '/empty': '空页面',
  '/preview': '<img src="/first.png" data-preview="true" alt="预览">', '/broken': '<img src="/broken.png" alt="坏图">' };

async function fixture(t) {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), 'wb-capture-')));
  const project = path.join(home, 'project'), wb = path.join(home, 'workbench');
  const driver = path.join(home, 'ego.mjs'), previous = process.env.AUTOPUB_EGO_BIN;
  const hits = [], calls = [];
  const server = createServer((req, res) => {
    hits.push(req.url);
    if (req.url in pages) {
      res.writeHead(req.url === '/denied' ? 403 : 200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<meta name="author" content="作者甲">' + pages[req.url]);
    } else if (req.url === '/clip.webm') {
      res.writeHead(200, { 'Content-Type': 'video/webm' }); res.end(webm);
    } else {
      res.writeHead(200, { 'Content-Type': req.url.endsWith('.gif') ? 'image/gif' : 'image/png' });
      res.end(req.url === '/broken.png' ? '<html>not an image</html>' : req.url === '/second.gif' ? gif : png);
    }
  });
  t.after(async () => {
    if (previous === undefined) delete process.env.AUTOPUB_EGO_BIN; else process.env.AUTOPUB_EGO_BIN = previous;
    server.closeAllConnections(); server.close(); await rm(home, { recursive: true, force: true });
  });
  await mkdir(wb); await mkdir(project);
  await writeFile(path.join(wb, 'projects.json'), JSON.stringify([{ id: 'p', name: '短片', path: project }]));
  await writeFile(driver, await readFile(new URL('./fixtures/wb-capture/ego.mjs.txt', import.meta.url)), { mode: 0o700 });
  process.env.AUTOPUB_EGO_BIN = driver;
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}`;
  const options = { home, allowLoopback: true, scan: (home, link) => scanPage(home, link, fn => fn()),
    async download(link) {
      assert.equal(new URL(link).origin, url);
      const r = await fetch(link, { redirect: 'error' });
      return { mime: r.headers.get('content-type'), stream: Readable.fromWeb(r.body) };
    },
    async runAgent(input) { calls.push(input); return { description: '云海和圆桌', tags: ['风景', '圆桌'] }; },
    async inspect() { return { hasThumb: false, duration: null, description: '', tags: [] }; } };
  function client(opts = {}) {
    const api = routes({ ...options, ...opts });
    return async (body, status = 200) => {
      const method = body ? 'POST' : 'GET', endpoint = body ? 'collect' : 'list';
      const route = api.find(r => r.path === '/api/wb/capture/' + endpoint && r.method === method);
      const response = await route.handle(null, null, body);
      assert.equal(response.status, status, JSON.stringify(response.json));
      return response.json;
    };
  }
  return { home, wb, project, url, calls, hits, client, api: client(), actions: () => readFile(path.join(home, 'actions'), 'utf8') };
}

test('允许下载的单图进项目，使用共享素材索引，出处、授权、画面描述重开可查', async t => {
  const { home, api, project, calls, url, actions, client } = await fixture(t);
  const result = await api({ url: url + '/one', project: 'p', clip: '00:04–00:08', license: '署名使用', commercialUse: '可商用' });
  assert.equal(result.ok, true); const { asset } = result;
  assert.equal(asset.status, '已保存原件'); assert.equal(path.dirname(asset.path), path.join(project, '素材'));
  assert.deepEqual(await readFile(asset.path), png); assert.equal(calls[0].path, asset.path);
  const [a] = (await client()()).assets;
  assert.equal(a.description, '云海和圆桌'); assert.deepEqual(a.tags, ['风景', '圆桌']);
  const [o] = a.origins;
  assert.equal(o.author, '作者甲'); assert.equal(o.source, url + '/one'); assert.equal(o.originalUrl, url + '/first.png');
  assert.equal(o.commercialUse, '可商用'); assert.equal(o.license, '署名使用'); assert.equal(o.clip, '00:04–00:08');
  const shared = await assets({ home }).find(r => r.path.endsWith('/list')).handle();
  assert.equal(shared.json.assets[0].id, asset.id); assert.equal(await actions(), 'goto /one\nfinish\n');
  await rm(asset.path); const missing = (await api()).assets[0];
  assert.equal(missing.status, '仅存出处'); assert.equal(missing.path, null);
});

test('多图混合视频：候选按 DOM 排序，不提前下载，点选沿用快照和项目且仅一次', async t => {
  const { api, url, hits, project } = await fixture(t);
  const data = await api({ url: url + '/gallery', project: 'p' });
  assert.equal(data.status, 'choose'); assert.deepEqual(hits, ['/gallery']);
  assert.equal((await api()).assets.length, 0);
  assert.deepEqual(data.items.map(i => [i.index, i.type, i.width, i.height, i.alt]), [
    [1, 'image', 640, 360, '山间日出'], [2, 'video', 1280, 720, '山谷短片'], [3, 'image', 640, 360, '雨后青山']]);
  assert.ok(data.items.every(i => i.thumb && !i.url));
  const pick = { selection: data.selection, index: 3, project: 'wrong' };
  await api({ ...pick, index: 9 }, 400);
  const { asset } = await api(pick);
  assert.equal(path.dirname(asset.path), path.join(project, '素材')); assert.deepEqual(await readFile(asset.path), gif);
  assert.deepEqual(hits, ['/gallery', '/second.gif']); await api(pick, 410);
});

test('收第二张（含后续消息）跳过视频，无项目进收件箱；越界不猜', async t => {
  const { api, wb, url } = await fixture(t);
  const { asset } = await api({ url: url + '/gallery', prompt: '收第二张' });
  assert.equal(path.dirname(asset.path), path.join(wb, '收件箱', '素材'));
  assert.deepEqual(await readFile(asset.path), gif); assert.equal(asset.origins[0].author, '投稿人乙');
  assert.equal(asset.origins[0].commercialUse, '未知');
  const { selection } = await api({ url: url + '/gallery', prompt: '收第四张' });
  const result = await api({ selection, prompt: '把第 2 张图收进项目' });
  assert.equal(result.asset.id, asset.id); assert.equal(result.merged, true);
});

test('登录、验证、403、付费：只留出处，截图后交接，不碰媒体，不 finish', async t => {
  const { api, url, hits, actions, calls } = await fixture(t);
  const paths = ['/locked', '/verify', '/denied', '/pay'];
  for (const p of paths) {
    const r = await api({ url: url + p });
    assert.equal(r.status, 'needs_user'); assert.equal(r.ok, false); assert.equal(r.spaceId, 37);
    assert.equal(await readFile(r.shots[0], 'utf8'), 'fake gate');
    assert.equal(r.asset.status, '仅存出处'); assert.equal(r.asset.path, null); assert.equal(r.asset.sha256, null);
    assert.equal(r.asset.origins[0].source, url + p);
  }
  assert.deepEqual(hits, paths); assert.deepEqual(calls, []);
  assert.equal(await actions(), paths.map(p => `goto ${p}\nshot\nhandoff\n`).join(''));
});

test('视频保留片段范围，明确禁止下载则只记出处', async t => {
  const { api, url, hits } = await fixture(t);
  const { asset } = await api({ url: url + '/gallery', prompt: '收视频' });
  assert.equal(asset.type, 'video'); assert.equal(asset.origins[0].clip, '0,1');
  assert.deepEqual(await readFile(asset.path), webm);
  const blocked = await api({ url: url + '/restricted' });
  assert.equal(blocked.ok, false); assert.equal(blocked.asset.status, '仅存出处');
  assert.deepEqual(hits, ['/gallery', '/clip.webm', '/restricted']);
});

test('本地文件默认原地引用，不搬家；文件被替换后不谎报', async t => {
  const { home, api, project } = await fixture(t);
  const file = path.join(home, 'local.png'); await writeFile(file, png);
  const { asset } = await api({ project: 'p', path: file, author: '投稿人丙' });
  assert.equal(asset.status, '引用本地文件'); assert.equal(asset.path, file); assert.equal(asset.origins[0].originalPath, file);
  assert.deepEqual(await readdir(project), []); await writeFile(file, gif);
  assert.equal((await api()).assets[0].status, '仅存出处');
  await api({ path: path.join(home, 'missing.png') }, 400);
});

test('创作结果可显式归档，不依赖原路径；不注入 Agent 也可收录', async t => {
  const { home, client, project } = await fixture(t);
  const file = path.join(home, 'render.png'); await writeFile(file, png);
  const api = client({ runAgent: undefined });
  const { asset } = await api({ path: file, project: 'p', reference: false, author: '画室' });
  assert.equal(path.dirname(asset.path), path.join(project, '素材'));
  await rm(file); assert.deepEqual(await readFile(asset.path), png);
  assert.equal((await api()).assets[0].status, '已保存原件');
});

test('重复来源并发按哈希合并文件，保留每条出处、作者及各自商用状态', async t => {
  const { api, url, wb, calls, client } = await fixture(t);
  const [a, b] = await Promise.all([api({ url: url + '/one' }), api({ url: url + '/another.html', author: '投稿人乙', commercialUse: '不可商用' })]);
  assert.equal(a.asset.id, b.asset.id); assert.equal(a.asset.path, b.asset.path);
  assert.equal(a.asset.origins[a.originIndex].source, url + '/one');
  assert.equal(b.asset.origins[b.originIndex].source, url + '/another.html');
  assert.equal((await readdir(path.join(wb, '收件箱', '素材'))).length, 1); assert.equal(calls.length, 1);
  const { assets } = await client()(); assert.equal(assets.length, 1);
  assert.deepEqual(assets[0].origins.map(o => [o.source, o.originalUrl, o.author, o.commercialUse]).sort(), [
    [url + '/another.html', url + '/same.png', '投稿人乙', '不可商用'], [url + '/one', url + '/first.png', '作者甲', '未知']]);
});

test('仅预览不取原件，坏图、空页面和驱动异常不报成功；注入 AI 失败不丢文件', async t => {
  const { api, url, client, hits } = await fixture(t);
  const { asset } = await api({ url: url + '/preview' });
  assert.equal(asset.status, '仅参考图'); assert.equal((await readFile(asset.path))[0], 255); assert.deepEqual(hits, ['/preview']);
  for (const p of ['/broken', '/empty']) {
    const r = await api({ url: url + p }); assert.equal(r.ok, false); assert.equal(r.asset.status, '仅存出处'); assert.equal(r.asset.path, null);
  }
  const failure = await client({ scan: async () => { throw Error('offline'); } })({ url: url + '/one' });
  assert.equal(failure.ok, false); assert.equal(failure.asset.status, '仅存出处');
  const copy = await client({ runAgent: async () => { throw Error('offline'); } })({ url: url + '/one' });
  assert.equal(copy.asset.status, '已保存原件'); assert.deepEqual(await readFile(copy.asset.path), png);
});

test('默认拒绝私网、带凭据及非网页链接，不能用请求体打开测试开关', async t => {
  const { client, hits, url } = await fixture(t);
  const api = client({ allowLoopback: false });
  for (const link of [url, 'file:///tmp/image', 'http://localhost', 'https://name@example.org/', 'http://192.168.0.1']) {
    await api({ url: link, allowLoopback: true }, 400);
  }
  assert.deepEqual(hits, []);
});
