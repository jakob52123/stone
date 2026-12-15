import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, copyFile, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { routes } from '../src/wb-review.mjs';
import { routes as assetRoutes } from '../src/wb-assets.mjs';
import { reviewStamp, prefill } from '../app/workbench/mod-review.js';

const base = 'http://localhost/api/wb/review/';
const projectId = 'test-cut';
const target = ({ v, hash, round, revision }) => ({ v, hash, round, revision });
const dir = await mkdtemp(path.join(os.tmpdir(), 'review-clips-'));
test.after(() => rm(dir, { recursive: true, force: true }));
for (const color of ['blue', 'gold']) {
  const file = path.join(dir, color + '.mp4');
  try {
    execFileSync('ffmpeg', ['-nostdin','-v','error','-f','lavfi','-i',`color=c=${color}:s=160x90:d=3:r=4`,
      '-an','-c:v','libx264','-pix_fmt','yuv420p',file], { timeout: 15000 });
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    await copyFile(new URL(`./fixtures/wb-review/${color}.mp4`, import.meta.url), file);
  }
}

async function setup(t) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'wb-review-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const wb = path.join(home, 'workbench');
  await mkdir(wb);
  await writeFile(path.join(wb, 'projects.json'), JSON.stringify([projectId, 'another'].map(id => ({ id, name: id, path: home }))));
  // Use real asset collection and verification; skip thumbnail generation in unit tests.
  const collect = assetRoutes({ home, inspect: async () => ({ hasThumb: false, duration: 3, tags: [], description: '' }) })
    .find(r => r.path.endsWith('/collect'));
  const clips = [];
  for (const color of ['blue', 'gold']) {
    const file = path.join(home, color + '.mp4');
    await copyFile(path.join(dir, color + '.mp4'), file);
    const r = await collect.handle(null, null, { kind: 'file', project: projectId, path: file, reference: true, author: '短片小组' });
    assert.equal(r.status, 200);
    clips.push(r.json.asset);
  }
  const [one, two] = clips;
  async function call(action, input = {}, status = 200) {
    const url = new URL(action, base);
    const route = routes({ home }).find(r => r.path === url.pathname);
    const data = { projectId, ...input };
    if (route.method === 'GET' && !url.search) url.search = new URLSearchParams(data);
    const result = await route.handle({ method: route.method }, url, route.method === 'POST' ? data : undefined);
    assert.equal(result.status, status, `${action}: ${result.json?.error || result.status}`);
    return result.file ? result : result.json;
  }
  const first = async () => (await call('version', { assetId: one.id, compressed: true })).versions[0];
  const record = path.join(wb, 'review', projectId, 'notes.json');
  return { call, first, record, one, two };
}

test('v1 整片 → 两条本轮意见 → 通过 → v2 改动与整片，审批只绑定原版', async t => {
  const { call, first, one, two, record } = await setup(t);
  const v1 = await first();
  assert.equal(v1.compressed, true);
  assert.equal(v1.author, '短片小组');
  assert.equal(v1.hash, createHash('sha256').update(await readFile(one.path)).digest('hex'));
  assert.deepEqual(await call(v1.video), { status: 200, mime: 'video/mp4', file: one.path });
  await call('note', { ...target(v1), text: '[00:02.4] 这段拖，提前半秒，别动别的' });
  const { versions: [draft] } = await call('note', { ...target(v1), text: '00:01 换一个分镜', kind: 'storyboard' });
  assert.deepEqual(draft.notes.map(n => [n.v,n.t,n.kind,n.text]), [[1,1,'storyboard','换一个分镜'],[1,2.4,'edit','这段拖，提前半秒，别动别的']]);
  assert.deepEqual(JSON.parse(await readFile(record)).versions[0].notes, draft.notes);
  await call('result', { ...target(v1), channel: 'app', verdict: 'pass' }, 409);
  const pass = (await call('result', { ...target(draft), channel: 'app', verdict: 'pass' })).versions[0];
  assert.equal(pass.approved, true);
  assert.equal(pass.result.hash, v1.hash);
  await call('note', { ...target(draft), text: '00:01 不再更改' }, 409);
  const next = { assetId: two.id, base: v1.round };
  for (const changes of [undefined, [], [' '], ['只动这里'], ['00:01 '], ['00:04 超时']]) await call('version', { ...next, changes }, 400);
  const changes = ['00:02 提前半秒', { time: '00:00.8', text: '换分镜' }];
  await call('version', { ...next, assetId: one.id, changes }, 400);
  const { versions: [old, current] } = await call('version', { ...next, changes });
  assert.equal(old.approved, true);
  assert.equal(current.v, 2);
  assert.notEqual(current.hash, old.hash);
  assert.notEqual(current.round, old.round);
  assert.equal(current.approved, false);
  assert.equal(current.result, null);
  assert.deepEqual(current.results, {});
  assert.equal(current.compressed, false);
  assert.deepEqual(current.changes.map(n => n.t), [.8, 2]);
  assert.deepEqual(current.notes, []);
  assert.equal((await call(current.video)).file, two.path);
  assert.equal((await call(old.video)).file, one.path);
  for (const stale of [target(old), { ...target(current), hash: old.hash }, { ...target(current), round: old.round }]) {
    await call('result', { ...stale, channel: 'external', verdict: 'pass' }, 409);
    await call('note', { ...stale, text: '00:00 旧页面' }, 409);
  }
  await call('version', { ...next, changes }, 409);
  assert.equal((await call('state')).versions.at(-1).approved, false);
});

test('本轮不丢并发意见；纯剪辑返剪，动到分镜需要重选 Skill', async t => {
  const { call, first } = await setup(t), v = await first();
  await call('result', { ...target(v), channel: 'app', verdict: 'revise' }, 400);
  for (const input of [{ text: '没有时间点' }, { time: '00:60', text: '错' }, { text: '[00:01.2]' },
    { text: '00:01 错', kind: 'guess' }, { time: '00:01', text: '00:61 非法时间不能回退到自动打点' },
    { text: '00:00.22 精度不符' }]) await call('note', { ...target(v), ...input }, 400);
  await Promise.all(['00:02','00:00','00:01'].map(time => call('note', { ...target(v), time, text: '提前半秒' })));
  const draft = (await call('state')).versions[0];
  assert.deepEqual(draft.notes.map(n => n.t), [0,1,2]);
  const { versions: [edited] } = await call('note', { ...target(v), remove: draft.notes[0].id });
  const { versions: [done] } = await call('result', { ...target(edited), channel: 'app', verdict: 'revise' });
  assert.equal(done.approved, false);
  assert.equal(done.result.notes.length, 2);
  assert.match(prefill(done), /v1 · 返剪\n\[00:01.0\]/);
  assert.doesNotMatch(prefill(done), /Skill/);
  assert.equal(reviewStamp(8.399), '00:08.4');
  assert.equal(reviewStamp(59.99), '01:00.0');
});

test('两渠道冲突时撤下通过、阻止换版；选择一次后只按外部结果返剪', async t => {
  const { call, first, two } = await setup(t), v = await first();
  const app = { ...target(v), channel: 'app', verdict: 'pass' };
  const external = { ...target(v), channel: 'external', verdict: 'revise', notes: [{ time: '00:02', text: '换景', kind: 'storyboard' }, '00:01 提前'] };
  await call('result', app);
  await call('result', app, 409);
  const { versions: [pending] } = await call('result', external);
  assert.equal(pending.approved, false);
  assert.equal(pending.conflict, true);
  assert.equal(pending.result, null);
  await call('version', { assetId: two.id, base: v.round, changes: ['00:01 改动'] }, 409);
  await call('resolve', { ...target(v), channel: 'other' }, 409);
  const { versions: [selected] } = await call('resolve', { ...target(v), channel: 'external' });
  assert.equal(selected.choice, 'external');
  assert.equal(selected.result.channel, 'external');
  assert.equal(selected.conflict, false);
  assert.match(prefill(selected), /重选 Skill\n\[00:01.0\] 提前\n\[00:02.0\] 换景 · 重选 Skill/);
  await call('resolve', { ...target(v), channel: 'app' }, 409);
  await call('result', external, 409);
  assert.equal((await call('state')).versions[0].approved, false);
});

test('相同结果合并；外部先交也不能冒用旧版、重复批准', async t => {
  const { call, first } = await setup(t), v = await first();
  await call('result', { ...target(v), channel: 'external', verdict: 'pass' });
  const { versions: [done] } = await call('result', { ...target(v), channel: 'app', verdict: 'pass' });
  assert.equal(done.conflict, false);
  assert.equal(done.approved, true);
  assert.equal(done.result.channel, 'app');
  await call('resolve', { ...target(v), channel: 'external' }, 409);
});

test('只读同项目视频，路径穿越、软链接、伪造哈希和原件被换均拒绝', async t => {
  const { call, first, one, two, record } = await setup(t);
  await call('state', { projectId: '../bad' }, 400);
  await call('state', { projectId: 'unknown' }, 404);
  await call('version', { assetId: one.id, projectId: 'another' }, 404);
  await call('version', { path: one.path }, 404);
  const v = await first();
  await call(v.video.replace(v.hash, two.sha256), {}, 404);
  await call('result', { ...target(v), channel: 'app', verdict: 'pass' });
  await writeFile(one.path, Buffer.concat([await readFile(two.path), Buffer.alloc(32)]));
  await call(v.video, {}, 409);
  const { versions: [changed] } = await call('state');
  assert.equal(changed.approved, false);
  assert.equal(changed.video, null);
  await rm(record);
  await symlink(two.path, record);
  await call('state', {}, 403);
});
