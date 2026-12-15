import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fakeResult } from '../src/fake.mjs';
import { locked, openStore } from '../src/storage.mjs';
import { pausedAll, setSwitch } from '../src/app-controls.mjs';
import { createJob } from '../src/jobs.mjs';
import { checkedReplay } from '../src/state.mjs';
import { MINUTE } from '../src/time.mjs';

// Replace the complete transport before importing any browser-capable code.
const hook = registerHooks({ resolve(specifier, context, next) {
  if (!specifier.endsWith('/bin/run-adapter.mjs')) return next(specifier, context);
  return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(`
    export function requireLive(requested) { if (!requested) throw Error('mock only'); }
    export const runAdapter = (...args) => globalThis.fxAdapter(...args);
  `) };
} });
const { publish } = await import('../src/publish.mjs');
const { tick, browserBusy } = await import('../src/tick.mjs');
const { runComments, commentAction } = await import('../src/comments.mjs');
const { taskRunner } = await import('../src/app-tasks.mjs');
hook.deregister();
const fixtures = path.resolve('test/fixtures/fake-ok');
const spec = JSON.parse(readFileSync('test/fixtures/job-spec.json'));
const at = '2027-03-14 17:20';

function setup(t) {
  const home = mkdtempSync(path.join(tmpdir(), 'fx01-'));
  const file = name => path.join(home, name);
  const env = { AUTOPUB_HOME:home, AUTOPUB_RUNNER:'fake:' + fixtures, AUTOPUB_AI_CMD:file('ai'), AUTOPUB_NOTIFY_CMD:'/usr/bin/true' };
  const old = { ...process.env };
  Object.assign(process.env, env);
  t.after(() => {
    delete globalThis.fxAdapter;
    for (const key of Object.keys(env)) if (old[key] === undefined) delete process.env[key]; else process.env[key] = old[key];
    rmSync(home, { recursive:true, force:true });
  });
  writeFileSync(file('ai'), `#!/bin/sh\nprintf '%s' '{"decision":"reply","text":"谢谢你一起读！","reason":"夸奖"}'\n`, { mode:0o700 });
  writeFileSync(file('config.json'), JSON.stringify({ commentsAutoReply:true, platforms:{
    douyin:{ nickname:'示例账号' }, kuaishou:{ enabled:true, nickname:'示例账号2' }, tencent:{ enabled:false },
  } }));
  writeFileSync(file('demo.mp4'), 'fake');
  let now = Date.parse('2027-03-14T09:00:00Z');
  const store = openStore(home, () => now);
  const calls = [], posts = new Map();
  const h = { home, file, store, calls, env, advance: minutes => now += minutes * MINUTE,
    create: (...targets) => createJob(store, { ...spec, targets }, home),
    local:{ ...spec.targets[0], scheduleAt:at }, immediate:spec.targets[3],
    async queue() {
      const job = h.create(h.local);
      assert.equal(await publish(store, job, {}), true);
      assert.equal(await publish(store, job, { live:true }), true);
      calls.length = 0;
      return job.id;
    },
  };
  globalThis.fxAdapter = async (platform, action, params) => {
    calls.push(action);
    await h.during?.(action);
    if (action === 'readback') return { ok:true, posts:posts.get(platform) || [] };
    if (action === 'publish' && params.mode === 'live') posts.set(platform, [{ title:params.title, status:'published', createdAt:store.timestamp() }]);
    return fakeResult({ ...params, platform, action });
  };
  return h;
}

test('PUB-01: 持锁时立即暂停；恢复和开启仍持锁', async t => {
  const { home } = setup(t);
  await locked(home, async () => {
    assert.equal((await setSwitch(home, 'pausedAll', true)).inFlight, true);
    assert.equal(pausedAll(home), true);
    await setSwitch(home, 'commentsAutoReply', false);
    assert.equal(openStore(home).config.commentsAutoReply, false);
    await assert.rejects(setSwitch(home, 'pausedAll', false), /锁已占用/);
    await assert.rejects(setSwitch(home, 'commentsAutoReply', true), /锁已占用/);
  });
  await setSwitch(home, 'pausedAll', false);
  assert.equal(pausedAll(home), false);
});

for (const stop of ['login', 'readback', 'publish']) test(`PUB-01: tick 的 ${stop} 中暂停，下一次调用前刹车`, async t => {
  const h = setup(t), id = await h.queue();
  h.advance(20);
  h.during = async action => { if (action === stop) await setSwitch(h.home, 'pausedAll', true); };
  await locked(h.home, () => tick(h.store, true));
  assert.equal(pausedAll(h.home), true);
  assert.equal(h.calls.at(-1), stop);
  const target = h.store.job(id).targets[0];
  assert.equal(target.state, stop === 'publish' ? 'submitted' : 'queued');
  assert.equal(Boolean(target.attemptAt), stop === 'publish');
});

test('PUB-01: 回复前核对账号时关闭自动回复，旧 store 也不占位', async t => {
  const h = setup(t);
  h.during = async action => { if (action === 'login') await setSwitch(h.home, 'commentsAutoReply', false); };
  await locked(h.home, () => tick(h.store, true));
  assert.equal(openStore(h.home).config.commentsAutoReply, false);
  assert.deepEqual(h.calls, ['comments', 'login']);
  assert.deepEqual(h.store.ledger(), []);
  assert.deepEqual(h.store.meta.lastComments, {});
});

test('PUB-01: 自动回复关闭时已经在途的回复照常记账，不再调用下一端', async t => {
  const h = setup(t);
  h.during = async action => { if (action === 'reply') await setSwitch(h.home, 'commentsAutoReply', false); };
  await locked(h.home, () => tick(h.store, true));
  assert.deepEqual(h.calls, ['comments', 'login', 'reply']);
  assert.deepEqual(h.store.ledger().map(r => r.status), ['sending', 'replied']);
});

test('PUB-02: 暂停过点不挡预填；手动拉取报暂停，浏览器忙不扣留', async t => {
  const h = setup(t), id = await h.queue();
  await setSwitch(h.home, 'pausedAll', true);
  h.advance(45);
  assert.equal(await publish(h.store, h.create(h.immediate), {}), true);
  const log = t.mock.method(console, 'error', () => {});
  assert.equal(await runComments(h.store, { platform:'douyin', live:false }), false);
  assert.match(log.mock.calls.flatMap(c => c.arguments).join(' '), /已暂停/);
  assert.deepEqual(h.calls, ['publish']);
  assert.deepEqual(h.store.meta.lastComments, {});
  await browserBusy(h.store, {}, true);
  assert.equal(h.store.job(id).targets[0].holdReason, undefined);
});

for (const reversed of [false, true]) test(`PUB-04: 本机+立即按目标返回，可单独核对并续发，逆序=${reversed}`, async t => {
  const h = setup(t), { store } = h;
  const job = h.create(...(reversed ? [h.immediate, h.local] : [h.local, h.immediate]));
  assert.equal(await publish(store, job, {}), true);
  h.calls.length = 0;
  const out = t.mock.method(console, 'log', () => {});
  assert.equal(await publish(store, job, { live:true }), false);
  const line = out.mock.calls.flatMap(c => c.arguments).find(s => s.startsWith('AUTOPUB_TARGETS '));
  const results = JSON.parse(line.slice('AUTOPUB_TARGETS '.length));
  assert.equal(results.find(r => r.platform === 'kuaishou').deferred, true);
  assert.equal(results.find(r => r.platform === 'douyin').state, 'queued');
  assert.deepEqual(h.calls, ['login']);
  const local = job.targets.find(x => x.platform === 'douyin');
  const deferred = job.targets.find(x => x.platform === 'kuaishou');
  assert.equal(deferred.state, 'dry_run_ok');
  assert.equal(deferred.authDigest, undefined);
  const tasks = taskRunner(h.home, h.env, async () => {});
  const { id } = tasks.start('核对', ({ run }) => run(['publish', job.id, '--platform', 'kuaishou', '--dry-run']).then(() => null));
  await tasks.idle;
  const task = tasks.get(id);
  assert.equal(task.status, 'done', task.error);
  const single = store.job(task.result.jobId);
  assert.deepEqual(single.targets, [deferred]);
  const original = store.job(job.id);
  assert.deepEqual(original.targets.find(x => x.platform === 'douyin'), local);
  assert.equal(checkedReplay(store, job.id, original.targets.find(x => x.platform === 'kuaishou')).state, 'cancelled');
  h.advance(20);
  await tick(store, true);
  assert.equal(await publish(store, single, { live:true }), true);
  assert.equal(h.calls.filter(a => a === 'publish').length, 2);
});

test('PUB-05: 定时前一分钟 tick 不启动 22 分钟的慢读取', async t => {
  const h = setup(t), id = await h.queue();
  h.advance(19);
  h.during = action => { if (action === 'comments') h.advance(22); };
  await tick(h.store, true);
  assert.ok(!h.calls.includes('comments'));
  assert.deepEqual(h.store.meta.lastComments, {});
  h.advance(1);
  await tick(h.store, true);
  const target = h.store.job(id).targets[0];
  assert.equal(target.state, 'verified_published');
  assert.equal(target.attemptAt, '2027-03-14T09:20:00.000Z');
});

for (const minutes of [-10, 19, 22]) test(`PUB-05: 定时窗口内不拉取、不手动回复（${minutes} 分钟）`, async t => {
  const h = setup(t);
  await h.queue();
  h.advance(minutes);
  h.during = action => { if (action === 'comments') h.advance(22); };
  const row = JSON.parse(readFileSync(path.join(fixtures, 'douyin.comments.json'))).comments[0];
  h.store.record({ ...row, platform:'douyin', mode:'draft', status:'drafted' });
  writeFileSync(h.file('reply'), '谢谢你一起读！');
  await assert.rejects(commentAction(h.store, 'reply', { live:true, platform:'douyin', post:row.postId, comment:row.commentId, 'text-file':h.file('reply') }), /本机定时/);
  assert.equal(await runComments(h.store, { platform:'douyin' }), false);
  assert.deepEqual(h.calls, []);
  assert.equal(h.store.ledger().length, 1);
  assert.deepEqual(h.store.meta.lastComments, {});
});

test('PUB-05: 手动回复在登录后进入定时窗口，不再读取', async t => {
  const h = setup(t);
  await h.queue();
  h.advance(-11);
  h.during = action => { if (action === 'login') h.advance(2); };
  const row = JSON.parse(readFileSync(path.join(fixtures, 'douyin.comments.json'))).comments[0];
  h.store.record({ ...row, platform:'douyin', mode:'draft', status:'drafted' });
  writeFileSync(h.file('reply'), '谢谢你一起读！');
  await assert.rejects(commentAction(h.store, 'reply', { live:true, platform:'douyin', post:row.postId, comment:row.commentId, 'text-file':h.file('reply') }), /本机定时/);
  assert.deepEqual(h.calls, ['login']);
});
