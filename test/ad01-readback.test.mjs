import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fakeResult } from '../src/fake.mjs';
import { change, rememberPublish } from '../src/reconcile.mjs';
import { openStore } from '../src/storage.mjs';
import { tick } from '../src/tick.mjs';
import { MINUTE } from '../src/time.mjs';

const start = Date.parse('2027-03-14T09:00:00Z');
const at = minutes => new Date(start + minutes * MINUTE).toISOString();
const hidden = { status: 'private', transient: true };
const published = { status: 'published' };
const title = '换个角度读西游';
const work = { id: '123', title, createdAt: at(0), publishAt: at(0) };
const response = (...posts) => ({ ok: true, posts: posts.map(p => ({ ...work, ...p })) });

// Stage the irreversible boundary from a fake response. No browser-capable publish call or live grant.
function submitted(t, results, { platform = 'douyin', visibility = 'public', delivery = 'immediate' } = {}) {
  const home = mkdtempSync(path.join(tmpdir(), 'ad01-'));
  const env = { AUTOPUB_HOME: home, AUTOPUB_RUNNER: `fake:${home}`, AUTOPUB_NOTIFY_CMD: '/usr/bin/true' };
  const prior = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const key in env) prior[key] === undefined ? delete process.env[key] : process.env[key] = prior[key];
    rmSync(home, { recursive: true, force: true });
  });
  const put = (name, value) => writeFileSync(path.join(home, `${name}.json`), JSON.stringify(value));
  const nickname = '示例账号';
  put('config', { quietHours: false, platforms: { douyin: { enabled: false }, tencent: { enabled: false }, [platform]: { enabled: true, nickname } } });
  put(`${platform}.comments`, { ok: true, comments: [] });
  put(`${platform}.login`, { ok: true, loggedIn: true, nickname });
  put(`${platform}.publish`, { ok: true, status: 'submitted', evidence: { message: '已提交' } });
  put(`${platform}.readback`, results);
  let clock = start - 12 * MINUTE; // a long upload must not shorten the verification window
  const store = openStore(home, () => clock);
  const target = { platform, title, visibility, delivery, authorizedNickname: nickname, state: 'planned', shots: [],
    scheduleAt: delivery === 'native' ? '2027-03-14 20:00' : null, attemptAt: store.timestamp() };
  const job = { id: 'job-ad01', targets: [target] };
  for (const event of ['dry_ok', 'authorize', 'begin']) change(store, job, target, event);
  clock = start;
  const params = { jobId: job.id, platform, title, action: 'publish', mode: 'live' };
  const result = fakeResult(params);
  store.event({ type: 'adapter', ...params, ...result });
  rememberPublish(target, result);
  change(store, job, target, 'evidence');
  const rows = type => store.events().filter(e => e.type === type);
  const read = () => store.job(job.id).targets[0];
  return {
    rows, calls: action => rows('adapter').filter(e => e.action === action),
    async check(minutes) {
      clock = start + minutes * MINUTE;
      await tick(openStore(home, () => clock), false);
      return read();
    },
    legacy(override = {}) {
      target.post = { id: work.id, status: 'private', publishAt: at(0) };
      target.lastError = `${target.publishError}；作品状态或时间不符：private，平台 ${at(0)}，计划 立即`;
      Object.assign(target, override);
      store.event({ type: 'readback', jobId: job.id, platform, post: true, ambiguous: false });
      change(store, job, target, 'readback', { to: 'needs_attention' });
    },
  };
}

test('提交后 6 秒仅自己可见，不报警；3 分钟后同一作品公开，只确认一次，未重发', async t => {
  const h = submitted(t, [response(hidden), response(published)]);
  const first = await h.check(0.1);
  assert.equal(first.state, 'submitted');
  assert.equal(first.post.transient, true);
  assert.equal(first.verifying.nextAt, at(1));
  assert.equal(first.lastError, null);
  await h.check(0.9);
  assert.equal(h.calls('readback').length, 1);
  assert.equal(h.rows('notification').length, 0);
  const done = await h.check(3);
  assert.equal(done.state, 'verified_published');
  assert.equal(done.verifying, undefined);
  await h.check(70);
  assert.equal(h.calls('publish').length, 1);
  assert.equal(h.calls('readback').length, 2);
  assert.equal(h.rows('visibility_confirmed').length, 1);
  assert.deepEqual(h.rows('notification').map(e => e.message), [`job-ad01 ${title}：已确认公开`]);
});

test('审核中、私密共用提交时间和退避；60 分钟内不告警，70 分钟报警一次', async t => {
  const h = submitted(t, [response({ status: 'reviewing', transient: true }), response(hidden)]);
  for (const [minute, next] of [[0.1, 1], [1, 3], [3, 10], [10, 30], [30, 60]]) {
    assert.equal((await h.check(minute)).verifying.nextAt, at(next));
    await h.check(next - 0.1);
  }
  assert.equal(h.calls('readback').length, 5);
  assert.equal((await h.check(60)).state, 'submitted');
  assert.equal(h.rows('notification').length, 0);
  const late = await h.check(70);
  assert.equal(late.state, 'needs_attention');
  assert.equal(late.holdReason, 'visibility_timeout');
  assert.match(late.lastError, /超过 60 分钟/);
  await h.check(80);
  assert.deepEqual(h.rows('notification').map(e => e.reason), ['needs_attention']);
  assert.equal(h.calls('publish').length, 1);
});

test('旧版未写 holdReason 的误报：失败、异 ID 不清；同一作品确认公开才清', async t => {
  const h = submitted(t, [{ ok: false, error: 'timeout' }, response({ ...published, id: 'other' }), response(published)]);
  h.legacy();
  for (const minute of [600, 610]) assert.equal((await h.check(minute)).state, 'needs_attention');
  const done = await h.check(620);
  assert.equal(done.state, 'verified_published');
  assert.equal(done.lastError, null);
  await h.check(630);
  assert.equal(h.rows('visibility_confirmed')[0].recovering, true);
  assert.equal(h.rows('notification').length, 1);
  assert.match(h.rows('notification')[0].message, /已确认公开/);
  assert.equal(h.calls('publish').length, 1);
});

test('超时后同 ID 再公开：清除专属 holdReason 并确认一次', async t => {
  const h = submitted(t, [response(hidden), response(hidden), response(published)]);
  await h.check(0.1);
  assert.equal((await h.check(70)).holdReason, 'visibility_timeout');
  const done = await h.check(80);
  assert.equal(done.state, 'verified_published');
  assert.equal(done.holdReason, undefined);
  await h.check(90);
  assert.deepEqual(h.rows('notification').map(e => e.reason), ['needs_attention', 'verified_published']);
});

for (const override of [{ holdReason: 'account_changed' }, { lastError: '其他原因' }, { ambiguous: true }, { authorizedNickname: '其他账号' }]) {
  test(`不清其他问题：${JSON.stringify(override)}`, async t => {
    const h = submitted(t, [response(published)]);
    h.legacy(override);
    assert.equal((await h.check(5)).state, 'needs_attention');
    assert.equal(h.calls('readback').length, 0);
    assert.equal(h.rows('notification').length, 0);
  });
}

for (const [name, result] of [
  ['作品消失', response()], ['同名不同 ID', response({ ...published, id: 'other' })],
  ['标题不符', response({ ...published, title: '其他标题' })], ['拒审', response({ status: 'rejected', transient: true })],
  ['同名歧义', response(published, { ...published, id: 'other' })],
]) test(`等待期间${name}，不延迟到 60 分钟`, async t => {
  const h = submitted(t, [response(hidden), result]);
  await h.check(0.1);
  assert.equal((await h.check(1)).state, 'needs_attention');
  assert.deepEqual(h.rows('notification').map(e => e.reason), ['needs_attention']);
});

for (const [name, post] of [
  ['明确非临时的私密', { status: 'private', transient: false }],
  ['非临时未知状态', { status: 'unknown' }],
  ['临时但标题不符', { ...hidden, title: '错误标题' }],
]) test(`首次回读${name}：立即处理，不当作历史误报`, async t => {
  const h = submitted(t, [response(post), response(published)]);
  assert.equal((await h.check(0.1)).state, 'needs_attention');
  assert.equal((await h.check(3)).state, 'needs_attention');
  assert.equal(h.calls('readback').length, 1);
  assert.deepEqual(h.rows('notification').map(e => e.reason), ['needs_attention']);
});

test('原本要求私密时不等待公开', async t => {
  const h = submitted(t, [response(hidden)], { visibility: 'private' });
  assert.equal((await h.check(0.1)).state, 'verified_published');
  assert.equal(h.rows('notification').length, 0);
});

test('原生定时时间异常不被临时状态掩盖', async t => {
  const h = submitted(t, [response(hidden)], { delivery: 'native' });
  assert.equal((await h.check(0.1)).state, 'needs_attention');
});

for (const platform of ['kuaishou', 'tencent']) test(`${platform} 的审核/私密状态也需继续回读`, async t => {
  const h = submitted(t, [response({ status: 'reviewing' }), response({ status: 'private' }), response(published)], { platform });
  assert.equal((await h.check(0.1)).state, 'submitted');
  assert.equal((await h.check(1)).state, 'submitted');
  assert.equal((await h.check(3)).state, 'verified_published');
  assert.deepEqual(h.rows('notification').map(e => e.reason), ['verified_published']);
});

test('离线执行抖音列表适配器：标志与状态文案明确标临时，拒审优先，标题正文不参与', async () => {
  const rows = [
    { status: { self_see: true } }, { status: { is_private: true } }, { status_text: '仅自己可见' },
    { status: { in_reviewing: true } }, { status_desc: '处理中' }, { status_text: '审核中' },
    { status: { is_prohibited: true, self_see: true } }, { desc: '仅自己可见', item_title: '审核中' },
    { status_value: 999 },
  ];
  const aweme_list = rows.map((row, i) => ({ aweme_id: String(i + 1), create_time: Date.now() / 1000, status_value: 102, ...row }));
  const fetch = async () => ({ ok: true, json: async () => ({ status_code: 0, aweme_list }) });
  const page = { evaluate: (fn, arg) => arg === undefined ? 'ready' : fn(arg) };
  const task = { pages: () => [page], finish() {} };
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const run = new AsyncFunction('P', 'SPACE_NAME', 'taskSpace', 'gotoSafe', 'fetch', 'emit',
    readFileSync(new URL('../adapters/douyin/readback.js', import.meta.url), 'utf8'));
  let result;
  await run({}, 'offline', () => task, () => {}, fetch, r => { result = r; });
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.posts.map(p => p.status), ['private', 'private', 'private', 'reviewing', 'reviewing', 'reviewing', 'rejected', 'published', 'unknown']);
  assert.deepEqual(result.posts.map(p => p.transient), [true, true, true, true, true, true, false, false, false]);
});
