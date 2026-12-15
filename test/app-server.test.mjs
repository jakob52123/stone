import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { seed } from '../scripts/app-demo.mjs';
import { startServer } from '../src/server.mjs';
import { locked, openStore } from '../src/storage.mjs';
import { commentLists } from '../src/comments.mjs';
import { setSwitch } from '../src/app-controls.mjs';
import { change } from '../src/reconcile.mjs';

async function fixture(t) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'app-test-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  seed(home);
  const server = await startServer({ home, port: 0 });
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${server.port}`,
    token = readFileSync(path.join(home, 'app/token'), 'utf8');
  const req = (p, data, opts = {}) =>
    fetch(origin + p, {
      redirect: 'manual',
      method: data === undefined ? 'GET' : 'POST',
      body: data === undefined ? undefined : JSON.stringify(data),
      ...opts,
      headers: { 'X-Autopub-Token': token, 'Content-Type': 'application/json', ...opts.headers },
    });
  async function task(p, data) {
    const r = await req(p, data);
    assert.equal(r.status, 202);
    const { id } = await r.json();
    for (let i = 0; i < 300; i++) {
      const v = await (await req('/api/tasks/' + id)).json();
      if (v.status === 'failed') throw Error(v.error);
      if (v.status === 'done') return v.result;
      await sleep(25);
    }
    throw Error('任务超时');
  }
  return { home, server, origin, token, req, task };
}
test('全站鉴权、Host、写入 Origin、回环监听与启动文件', async (t) => {
  const { origin, token, home, server, req } = await fixture(t);
  const info = JSON.parse(readFileSync(path.join(home, 'app/server.json')));
  assert.equal(info.port, server.port);
  assert.equal(info.pid, process.pid);
  assert.ok(Date.parse(info.startedAt));
  for (const [f, mode] of [['app', 0o700], ['app/token', 0o600], ['app/server.json', 0o600]]) {
    assert.equal(statSync(path.join(home, f)).mode & 0o777, mode);
  }
  for (const p of ['/api/health', '/api/summary', '/api/file/abc']) {
    assert.equal((await fetch(origin + p)).status, 401);
  }
  const shell=await fetch(origin+'/');
  assert.equal(shell.status,200); assert.equal(shell.headers.get('set-cookie'),null);
  assert.ok(!(await shell.text()).includes(token));
  assert.equal((await fetch(origin+'/api/health',{headers:{Cookie:'autopub_token='+token}})).status,401);
  assert.equal((await req('/api/resource-url',{path:'/api/summary'})).status,400);
  const cover='/api/cover/job-demo-1';
  const {url}=await (await req('/api/resource-url',{path:cover})).json();
  assert.equal((await fetch(origin+url)).status,200);
  assert.equal((await fetch(origin+url.replace('demo-1','demo-2'))).status,401);
  assert.equal((await fetch(origin+url,{method:'POST'})).status,401);
  // node fetch normalizes Host; use the HTTP client to exercise the raw header.
  const { get } = await import('node:http');
  const code = await new Promise((resolve, reject) =>
    get(origin + '/api/health', { headers: { Host: 'other.invalid' } }, (r) => {
      r.resume();
      resolve(r.statusCode);
    }).on('error', reject)
  );
  assert.equal(code, 421);
  for (const method of ['POST', 'DELETE', 'PUT']) {
    const r = await req('/api/pause-all', { paused: true }, {
      method,
      headers: { Origin: 'https://other.invalid' },
    });
    assert.equal(r.status, 403);
    assert.equal(r.headers.get('access-control-allow-origin'), null);
  }
  await assert.rejects(startServer({ home, port: server.port }), { code: 'EADDRINUSE' });
});
test('菜单摘要与四视图数据，暂停不改平台暂停，写锁竞争不得假报已暂停', async (t) => {
  const { req, home, task } = await fixture(t);
  const start = performance.now(), s = await (await req('/api/summary')).json();
  assert.ok(performance.now() - start < 200);
  assert.deepEqual(Object.keys(s).sort(), ['alma', 'needsYou', 'next', 'pausedAll', 'tick']);
  assert.equal(s.needsYou, 1);
  assert.ok(s.next.title && s.next.at);
  assert.ok(s.alma.lastMessageAt && s.tick.lastOk);
  const v = await (await req('/api/view')).json(), c = await (await req('/api/comments')).json();
  assert.equal(v.demo, true);
  assert.ok(v.upcoming.length && v.recent.length && v.accounts.length && v.defaultAt);
  assert.ok(c.pending.length && c.replied.length);
  assert.equal(v.accounts.find((a) => a.platform === 'kuaishou').available, false);
  await locked(home, async () => {
    const r = await req('/api/pause-all', { paused: true });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { pausedAll:true, inFlight:true });
    assert.equal((await (await req('/api/summary')).json()).pausedAll, true);
    assert.equal((await req('/api/pause-all', { paused:false })).status, 409);
    assert.equal((await req('/api/auto-reply', { enabled:false })).status, 200);
    assert.equal((await (await req('/api/view')).json()).commentsAutoReply, false);
  });
  await assert.rejects(task('/api/action', { action:'pull' }), /已暂停/);
  for (const paused of [true, false]) {
    assert.deepEqual(await (await req('/api/pause-all', { paused })).json(), { pausedAll: paused });
    assert.equal((await (await req('/api/summary')).json()).pausedAll, paused);
  }
  await setSwitch(home, 'pausedAll', true);
  const result = spawnSync(process.execPath, [
    '--experimental-test-module-mocks',
    'test/fixtures/simulate.mjs',
  ], {
    env: {
      HOME: home,
      PATH: process.env.PATH,
      AUTOPUB_HOME: home,
      AUTOPUB_RUNNER: 'fake:' + path.join(home, 'fixtures'),
    },
    input: JSON.stringify({ args: ['tick', '--live'], allow: true }),
    encoding: 'utf8',
    timeout: 10000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(openStore(home).events().filter((e) => e.type === 'adapter').length, 0);
  await setSwitch(home, 'pausedAll', false);
  assert.ok(openStore(home).meta.paused.kuaishou);
  assert.equal((await req('/api/auto-reply', { enabled: true })).status, 409);
  assert.equal((await req('/api/auto-reply', { enabled: true, confirmed: true })).status, 200);
  assert.ok(openStore(home).config.commentsAutoReply);
  await task('/api/action', {
    action: 'skip',
    platform: 'douyin',
    post: 'sample-post',
    comment: 'sample-comment',
  });
  assert.equal((await (await req('/api/comments')).json()).pending.length, 0);
});
test('视频仅限本次选择，支持 Range、撤销和文件替换保护', async (t) => {
  const { req, home } = await fixture(t);
  const file = path.join(home, '素材/山间清晨.mp4');
  assert.equal((await req('/api/file?path=' + encodeURIComponent(file))).status, 404);
  const a = await (await req('/api/select', { kind: 'video', path: file })).json();
  const r = await req(a.url, undefined, { headers: { Range: 'bytes=1-7' } });
  assert.equal(r.status, 206);
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), readFileSync(file).subarray(1, 8));
  assert.equal((await req(a.url, undefined, { headers: { Range: 'bytes=99999999999-' } })).status, 416);
  await req('/api/release-selection', { video: a.id });
  assert.equal((await req(a.url)).status, 404);
  const old = await (await req('/api/select', { kind: 'video', path: file })).json();
  await req('/api/select', { kind: 'video', path: file });
  assert.equal((await req(old.url)).status, 404);
  const b = await (await req('/api/select', { kind: 'video', path: file })).json();
  rmSync(file);
  symlinkSync(path.join(home, 'app/token'), file);
  assert.notEqual((await req(b.url)).status, 200);
  assert.equal((await req('/api/select', { kind: 'video', path: file })).status, 400);
});
test('从假 AI 起草到 CLI 预填与截图，不明确确认就不能授权', async (t) => {
  const { req, home, task } = await fixture(t),
    pick = async (kind, p) =>
      (await (await req('/api/select', { kind, path: path.join(home, '素材', p) })).json()).id;
  const video = await pick('video', '山间清晨.mp4'), card = await pick('card', '制作卡.md');
  const draft = await task('/api/draft', { card, platforms: ['douyin', 'tencent'] });
  assert.ok(draft.lint.ok);
  const targets = draft.targets.map(({ aiDeclared, ...c }) => ({ ...c, scheduleAt: null }));
  const review = await task('/api/preflight', { video, targets, aiDeclared: true });
  assert.equal(review.targets.length, 2);
  for (const t of review.targets) {
    const r = await req(t.shots[0]);
    assert.equal(r.status, 200);
    await r.arrayBuffer();
  }
  assert.equal((await req('/api/confirm', { proof: review.proof })).status, 409);
  assert.equal((await req('/api/confirm', { confirmed: true })).status, 409);
  await req('/api/pause-all', { paused: true });
  assert.equal((await req('/api/confirm', { confirmed: true, proof: review.proof })).status, 409);
  assert.equal(
    (await req('/api/action', {
      action: 'reply',
      platform: 'douyin',
      post: 'sample-post',
      comment: 'sample-comment',
      text: '谢谢',
      confirmed: true,
    })).status,
    409,
  );
  await req('/api/pause-all', { paused: false });
  const config = path.join(home, 'config.json'), cfg = JSON.parse(readFileSync(config));
  cfg.platforms.douyin.nickname = '另一个演示账号';
  writeFileSync(config, JSON.stringify(cfg));
  assert.equal((await req('/api/confirm', { confirmed: true, proof: review.proof })).status, 409);
  const store = openStore(home), created = store.jobs().find((j) => j.targets.length === 2);
  await task('/api/action', { action: 'cancel', jobId: created.id, platform: 'tencent' });
  const remaining = await (await req('/api/review', { jobId: created.id })).json();
  assert.deepEqual(remaining.targets.map((t) => t.platform), ['douyin']);
  assert.ok(!store.events().some((r) => r.mode === 'live'));
});
test('PUB-04: 部分入队后单独核对剩余端，沿用原截图并重新确认', async t => {
  const { req, home, task } = await fixture(t);
  const pick = async (kind, file) => (await (await req('/api/select', { kind, path:path.join(home, '素材', file) })).json()).id;
  const video = await pick('video', '山间清晨.mp4'), card = await pick('card', '制作卡.md');
  const draft = await task('/api/draft', { card, platforms:['douyin', 'tencent'] });
  const targets = draft.targets.map(({ aiDeclared, ...c }) => ({ ...c, scheduleAt:null }));
  const first = await task('/api/preflight', { video, targets, aiDeclared:true });
  const store = openStore(home), job = store.jobs().find(j => j.targets.length === 2);
  await locked(home, () => change(store, job, job.targets[0], 'authorize'));
  const { jobId } = await task('/api/action', { action:'preflight', jobId:job.id, platform:job.targets[1].platform });
  const review = await (await req('/api/review', { jobId })).json();
  assert.notEqual(first.proof, review.proof);
  assert.deepEqual(review.targets.map(x => x.platform), [job.targets[1].platform]);
  const shot = await req(review.targets[0].shots[0]);
  assert.equal(shot.status, 200);
  await shot.arrayBuffer();
  assert.equal((await req('/api/confirm', { proof:first.proof, confirmed:true })).status, 409);
  assert.equal((await req('/api/confirm', { proof:review.proof })).status, 409);
  assert.equal(store.events().filter(e => e.type === 'adapter' && e.action === 'publish').length, 2);
});
test('单条回复：编辑后的原文、过滤、配额、防重、全局与平台暂停（内存 transport）', async (t) => {
  const { home } = await fixture(t);
  const file = path.join(home, 'reply.txt'),
    env = {
      PATH: process.env.PATH,
      HOME: home,
      AUTOPUB_HOME: home,
      AUTOPUB_RUNNER: 'fake:' + path.join(home, 'fixtures'),
    };
  const simulate = (action = 'reply', allow = true) => {
    const args = [
      'comments',
      action,
      '--platform',
      'douyin',
      '--post',
      'sample-post',
      '--comment',
      'sample-comment',
      ...(action === 'reply' ? ['--text-file', file, '--live'] : []),
    ];
    return spawnSync(process.execPath, [
      '--experimental-test-module-mocks',
      'test/fixtures/simulate.mjs',
    ], {
      env,
      input: JSON.stringify({ script: 'bin/autopub.mjs', args, allow }),
      encoding: 'utf8',
      timeout: 15000,
    });
  };
  writeFileSync(file, '请加微信');
  assert.match(simulate().stderr, /回复含/);
  writeFileSync(file, '风停之后水面就静了。');
  assert.notEqual(simulate('reply', false).status, 0);
  await setSwitch(home, 'pausedAll', true);
  assert.match(simulate().stderr, /暂停/);
  await setSwitch(home, 'pausedAll', false);
  const store = openStore(home);
  store.meta.paused.douyin = { message: '请核对' };
  store.saveMeta();
  assert.match(simulate().stderr, /暂停/);
  delete store.meta.paused.douyin;
  store.saveMeta();
  const config = path.join(home, 'config.json'), cfg = JSON.parse(readFileSync(config));
  writeFileSync(config, JSON.stringify({ ...cfg, commentsDailyLimit: 1 }));
  assert.match(simulate().stderr, /配额/);
  writeFileSync(config, JSON.stringify(cfg));
  env.FAKE_PAUSE_DURING='comments';
  assert.match(simulate().stderr,/暂停/);delete env.FAKE_PAUSE_DURING;
  assert.ok(!store.ledger().some(row=>row.status==='sending'));
  assert.equal(store.events().some(e=>e.type==='adapter_start' && e.action==='reply'),false);
  assert.equal(commentLists(store.ledger()).pending.length,1);
  await setSwitch(home,'pausedAll',false);
  const result = simulate();
  assert.equal(result.status, 0, result.stderr);
  const rows = store.ledger();
  assert.equal(rows.at(-1).status, 'replied');
  assert.equal(rows.at(-1).reply, readFileSync(file, 'utf8'));
  assert.match(simulate().stderr, /不能重复/);
  assert.equal(commentLists(rows).pending.length, 0);
  assert.equal(store.events().filter((e) => e.type === 'adapter' && e.action === 'reply' && e.ok).length, 1);
});
