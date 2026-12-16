import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { startServer } from '../src/server.mjs';

const source = name => readFile(new URL('../app/workbench/' + name, import.meta.url), 'utf8');
const shell = await source('shell.js');
const base = '/api/wb/accounts/';

test('左栏顺序、选题延迟加载、设置和搜索共用记忆页', async () => {
  const nav = shell.match(/\$\('#nav'\).innerHTML = `([^`]+)`/)[1];
  assert.deepEqual([...nav.matchAll(/data-do="(\w+)"/g)].map(m => m[1]), ['search', 'topics', 'assets', 'accounts']);
  assert.doesNotMatch(nav, /记忆/);
  assert.match(shell, /import\('\.\/mod-topics.js'\)\)\.mount\(el, ctx\)/);
  assert.match(await source('settings.js'), /data-do="memory"[^>]*>记忆/);
  assert.match(shell, /from '\.\/mod-memory.js'/);
  assert.match(shell, /\/api\/wb\/memory\/list/);
  assert.match(shell, /bot: '运营 Bot'/);
  assert.match(await source('bot.js'), /ctx.openSection\('accounts', true,/);
});

test('任何已启用平台未核对、暂停或失效都只显示一个点，恢复后移除', async () => {
  const dots = [];
  const nav = { insertAdjacentHTML(_, html) { dots.push(html); } };
  const $ = selector => selector === '.accountDot' ? dots.length && { remove: () => dots.pop() } || null : nav;
  const rule = (await source('mod-accounts.js')).match(/const needsLogin = [^;]+;/)[0];
  const indicator = shell.match(/function accountIndicator\(platforms\) \{[^]*?\n\}/)[0];
  const render = runInNewContext(`${rule}\n${indicator}\naccountIndicator`, { $ });
  const ok = { status: '正常' };
  for (const status of ['登录失效', '暂停中', '尚未检查']) {
    render([ok, { status }]);
    render([{ status }, { status }]);
    assert.equal(dots.length, 1);
    assert.match(dots[0], /data-testid="nav-accounts-dot"[^>]*><\/span>/);
    render([ok, ok]);
    assert.equal(dots.length, 0);
  }
});

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'acc01-'));
  const env = { AUTOPUB_HOME: home, AUTOPUB_RUNNER: 'fake:' + join(home, 'fixtures') };
  for (const [key, value] of Object.entries(env)) {
    const before = process.env[key];
    process.env[key] = value;
    t.after(() => { if (before === undefined) delete process.env[key]; else process.env[key] = before; });
  }
  let server;
  t.after(async () => {
    try { await server?.close(); } finally { await rm(home, { recursive: true, force: true }); }
  });
  const save = (path, data) => writeFile(join(home, path), JSON.stringify(data));
  const read = async path => JSON.parse(await readFile(join(home, path), 'utf8'));
  await mkdir(join(home, 'data/jobs'), { recursive: true });
  await mkdir(join(home, 'fixtures'));
  await save('app-demo.json', { offline: true });
  await save('config.json', { brand: '示例账号', platforms: {
    douyin: { nickname: '示例账号' }, tencent: { nickname: '示例账号' },
    kuaishou: { enabled: true }, xiaohongshu: { enabled: true },
  } });
  await save('data/runtime.json', { logins: { douyin: { ok: true }, kuaishou: { ok: false } },
    paused: { tencent: { message: '暂停中' }, kuaishou: { message: '登录失效' } } });
  await save('fixtures/tencent.login.json', { ok: true, loggedIn: true, nickname: '示例账号' });
  server = await startServer({ home, port: 0 });
  const token = (await readFile(join(home, 'app/token'), 'utf8')).trim();
  async function request(path, body, expected = 200) {
    const response = await fetch(`http://127.0.0.1:${server.port}` + path, {
      headers: { 'X-Autopub-Token': token, 'Content-Type': 'application/json' },
      method: body ? 'POST' : 'GET', body: JSON.stringify(body), signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, expected);
    return response.json();
  }
  return { save, read, request, view: () => request(base + 'view') };
}

test('身份和四种状态复用发布面板；只读作品按时间排序、去重、限 30 条', async t => {
  const { view, request, save, read } = await fixture(t);
  const now = Date.now();
  const url = 'https://example.invalid/short/5', reportId = 'w-00000000-0000-4000-8000-000000000005';
  const registry = [{ id: reportId, platform: 'douyin', url, publishedAt: new Date(now - 300000).toISOString() }];
  await mkdir(join(process.env.AUTOPUB_HOME, 'workbench/retro'), { recursive: true });
  await save('workbench/retro/works.json', registry);
  async function job(n, state, extra = {}) {
    const id = 'job-test-' + n;
    const createdAt = new Date(now - n * 60000).toISOString();
    await save(`data/jobs/${id}.json`, { id, createdAt, cover: 'cover.png',
      targets: [{ title: `作品${n}`, platform: 'douyin', state, ...extra }] });
  }
  await job(40, 'queued', { scheduleAt: '2030-04-20 09:30' });
  await job(41, 'planned', { scheduleAt: '2030-04-19 09:30' });
  await job(42, 'planned', { platform: 'bilibili' });
  await job(0, 'failed', { platform: 'bilibili' });
  await job(1, 'failed');
  await job(2, 'needs_attention');
  await job(3, 'submitted', { holdReason: '待核对' });
  await job(4, 'unknown');
  await job(5, 'verified_published', { post: { url } });
  await job(6, 'verified_published', { platform: 'tencent', post: { url } });
  for (let n = 7; n <= 36; n++) await job(n, 'verified_published');
  const data = await view(), panel = await request('/api/view');
  assert.equal(data.identity, '示例账号');
  assert.deepEqual(data.platforms.map(a => a.status), ['正常', '登录失效', '暂停中', '尚未检查']);
  assert.deepEqual(data.platforms.map(a => a.status), panel.accounts.map(a => a.status));
  assert.deepEqual(data.upcoming.map(i => i.title), ['作品41', '作品40']);
  assert.equal(data.upcoming[0].at, '2030-04-19T01:30:00.000Z');
  assert.equal(data.upcoming[0].cover, '/api/cover/job-test-41');
  assert.ok(data.upcoming.every(i => !('cancel' in i) && !('ready' in i)));
  assert.deepEqual(data.recent.map(i => i.title), Array.from({ length: 30 }, (_, i) => '作品' + (i + 1)));
  assert.deepEqual(data.recent.slice(0, 5).map(i => i.state), ['失败', '要处理', '要处理', '要处理', '已发']);
  assert.equal(data.recent[4].reportId, reportId);
  assert.equal(data.recent[5].reportId, undefined);
  assert.deepEqual(await read('workbench/retro/works.json'), registry);
  assert.ok(!panel.recent.some(i => i.state === '失败'));
  await save('config.json', { ...await read('config.json'), brand: '' });
  assert.equal((await view()).identity, '账号');
});

test('只核对已启用平台；fake 登录任务成功解除该平台暂停，失败时保留原因', async t => {
  const { view, request, read, save } = await fixture(t);
  for (const platform of ['bilibili', 'constructor', ['tencent']]) await request(base + 'login', { platform }, 400);
  async function login(platform) {
    const { id } = await request(base + 'login', { platform }, 202);
    for (let i = 0; i < 200; i++) {
      const task = await request('/api/tasks/' + id);
      if (task.status !== 'running') return task.status;
      await wait(25);
    }
    assert.fail('任务超时');
  }
  assert.equal(await login('tencent'), 'done');
  const { paused } = await read('data/runtime.json');
  assert.equal(paused.tencent, undefined);
  assert.ok(paused.kuaishou);
  assert.equal((await view()).platforms.find(a => a.platform === 'tencent').status, '正常');
  await save('fixtures/kuaishou.login.json', { ok: false, status: 'needs_user', reason: '需要扫码' });
  assert.equal(await login('kuaishou'), 'failed');
  assert.equal((await view()).platforms.find(a => a.platform === 'kuaishou').reason, '需要扫码');
});
