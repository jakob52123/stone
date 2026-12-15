import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync, writeFileSync, utimesSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { bj, parseSchedule, delivery, postTime, DAY, HOUR } from '../src/time.mjs';
import { validateSpec } from '../src/jobs.mjs';
import { configFor } from '../src/config.mjs';
import { matches } from '../src/reconcile.mjs';
import { decide, parseDecision } from '../src/ai.mjs';
import { locked } from '../src/storage.mjs';
import { quota, keyOf, replyDelay } from '../src/comments.mjs';

const now = Date.parse('2027-03-14T09:00:00Z');
const config = configFor();
const video = fileURLToPath(import.meta.url);
const target = { platform: 'douyin', title: '读西游', tags: ['西游'] };
const spec = { video, targets: [target] };
const check = value => validateSpec(value, config, now);
const checkTarget = patch => check({ video, targets: [{ ...target, ...patch }] });

function temp(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'autopub-unit-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('Beijing crosses the day and year independently of host timezone', () => {
  assert.equal(bj(Date.parse('2026-12-31T16:00:00Z')), '2027-01-01 00:00');
  assert.equal(parseSchedule('2027-01-01 00:00'), Date.parse('2026-12-31T08:00:00-08:00'));
});

test('US spring DST boundary stays continuous in Beijing', () => {
  assert.equal(bj(Date.parse('2027-03-14T01:59:00-08:00')), '2027-03-14 17:59');
  assert.equal(bj(Date.parse('2027-03-14T03:00:00-07:00')), '2027-03-14 18:00');
});

test('US fall repeated hour stays distinct in Beijing', () => {
  assert.equal(bj(Date.parse('2027-11-07T01:30:00-07:00')), '2027-11-07 16:30');
  assert.equal(bj(Date.parse('2027-11-07T01:30:00-08:00')), '2027-11-07 17:30');
});

test('strict Beijing dates including leap years', () => {
  assert.equal(bj(parseSchedule('2028-02-29 09:05')), '2028-02-29 09:05');
  for (const value of ['2027-02-29 09:05', '2027-02-30 09:05', '2027-01-01 24:00', '2027-01-01T10:00Z', '2028-2-9 1:05', 0, '']) {
    assert.throws(() => parseSchedule(value), /scheduleAt/);
  }
});

test('core-time-2: native starts at 2h20, inclusive; scheduleDays=0 disables it', () => {
  assert.equal(delivery(null, now, 7), 'immediate');
  assert.equal(delivery('2027-03-14 18:59', now, 7), 'local');
  assert.equal(delivery('2027-03-14 19:00', now, 7), 'local');
  assert.equal(delivery('2027-03-14 19:19', now, 7), 'local');
  assert.equal(delivery('2027-03-14 19:20', now, 7), 'native');
  assert.equal(config.platforms.douyin.scheduleDays, 13);
  assert.equal(delivery('2027-03-21 17:00', now, 7), 'native');
  assert.equal(delivery('2027-03-21 17:01', now, 7), 'local');
  assert.equal(delivery('2027-03-14 19:00', now, 0), 'local');
});

test('post timestamps: epoch, ISO, Beijing and invalid', () => {
  for (const input of [now, String(now / 1000), '2027-03-14 17:00:00', '2027-03-14T17:00:00+08:00']) assert.equal(postTime(input), now);
  assert.ok(Number.isNaN(postTime('昨天')));
});

test('readback needs title and a time window, native publishAt may lie in the future', () => {
  const t = { ...target, attemptAt: new Date(now).toISOString(), delivery: 'native', scheduleAt: '2027-03-21 17:00' };
  const post = { title: t.title, createdAt: now };
  assert.ok(matches(post, t, now));
  assert.ok(!matches({ ...post, title: '同名？' }, t, now));
  assert.ok(!matches({ ...post, createdAt: now - DAY }, t, now));
  assert.ok(!matches({ title: t.title }, t, now));
  assert.ok(matches({ title: t.title, publishAt: now + 7 * DAY }, t, now));
  assert.ok(!matches({ title: t.title, publishAt: now + 6 * DAY }, t, now));
});

test('job spec defaults are safe and cannot inject state/allowLive', () => {
  const job = check(spec);
  assert.equal(job.aiDeclared, true);
  assert.equal(job.cover, null);
  assert.equal(job.targets[0].state, 'planned');
  assert.deepEqual(job.targets[0].tags, target.tags);
  assert.throws(() => checkTarget({ state: 'verified_published' }));
  assert.throws(() => check({ ...spec, allowLive: true }));
});

test('job rejects missing video, directory and missing cover', () => {
  assert.throws(() => check({ ...spec, video: `${video}.missing` }), /video/);
  assert.throws(() => check({ ...spec, video: path.dirname(video) }), /video/);
  assert.throws(() => check({ ...spec, cover: `${video}.missing` }), /cover/);
});

test('reject duplicates, disabled, unknown and empty targets', () => {
  assert.throws(() => check({ video, targets: [target, target] }), /重复/);
  for (const platform of ['xiaohongshu', 'bilibili', 'bad', '__proto__']) assert.throws(() => checkTarget({ platform }));
  assert.throws(() => check({ video, targets: [] }));
});

for (const [platform, limit] of [['douyin', 30], ['xiaohongshu', 20], ['bilibili', 80], ['kuaishou', 500]]) {
  test(`copy-count-1: ${platform} accepts exactly ${limit} UTF-16 units, including emoji`, () => {
    const field = platform === 'kuaishou' ? 'desc' : 'title';
    const enabled = configFor();
    enabled.platforms[platform].enabled = true; // Isolated spec validation; no adapter required.
    const overhead = field === 'desc' ? `${target.title}\n #西游`.length : 0;
    const value = '字'.repeat(limit - overhead - 2) + '😀';
    const platformExtra = platform === 'bilibili' ? { category: '鬼畜' } : {};
    const validate = text => validateSpec({ video, targets: [{ ...target, platform, platformExtra, [field]: text }] }, enabled, now);
    assert.ok(validate(value));
    assert.throws(() => validate(value + '字'), /上限/);
  });
}

test('reject invalid fields, past times and malformed booleans', () => {
  for (const patch of [{ title: '' }, { tags: [1] }, { tags: 'xx' }, { visibility: 'online' },
    { platformExtra: [] }, { scheduleAt: '2027-03-14 17:00' }, { scheduleAt: '2020-03-14 09:00' }]) {
    assert.throws(() => checkTarget(patch));
  }
  assert.throws(() => check({ ...spec, aiDeclared: 'false' }));
});

test('partial config merges; hard maximum, type and spelling enforced', () => {
  const cfg = configFor({ platforms: { douyin: { titleMax: 1, nickname: '示例账号' } } });
  assert.equal(cfg.platforms.kuaishou.nickname, '');
  assert.equal(cfg.platforms.douyin.nickname, '示例账号');
  assert.equal(cfg.brand, '');
  assert.throws(() => configFor({ brand: 42 }), /brand/);
  assert.throws(() => validateSpec(spec, cfg, now), /上限/);
  for (const bad of [{ commentsDailyLimit: 101 }, { tickMinutes: 0 }, { wrong: 1 },
    { platforms: { kuaishou: { enabled: 'yes' } } }, { platforms: { douyin: { scheduleDays: -1 } } }]) {
    assert.throws(() => configFor(bad));
  }
});

test('comments-reply-4: JSON 围栏可解析；不合法的决定重试，空白和超长回复仍转人工', () => {
  const reply = { decision: 'reply', text: '谢谢', reason: '夸奖' };
  assert.deepEqual(parseDecision(JSON.stringify(reply)), reply);
  assert.deepEqual(parseDecision('```json\n' + JSON.stringify(reply) + '\n```'), reply);
  for (const output of ['```json\n{}\n```', 'null', 'hi', '{}', ...[{ decision: 'send' }, { reason: 1 }].map(p => JSON.stringify({ ...reply, ...p }))]) {
    assert.equal(parseDecision(output).decision, 'retry');
  }
  for (const text of [' ', '字'.repeat(41)]) assert.equal(parseDecision(JSON.stringify({ ...reply, text })).decision, 'escalate');
});

test('comment-aifail-1: AI timeout is retryable, not a model escalation', async t => {
  const stub = path.join(temp(t), 'slow');
  writeFileSync(stub, '#!/bin/sh\nexec sleep 10\n', { mode: 0o700 });
  const old = process.env.AUTOPUB_AI_CMD;
  process.env.AUTOPUB_AI_CMD = stub;
  t.after(() => { if (old) process.env.AUTOPUB_AI_CMD = old; else delete process.env.AUTOPUB_AI_CMD; });
  const decision = await decide(video, { postTitle: '标题', text: '评论' }, 40);
  assert.equal(decision.decision, 'error');
  assert.match(decision.reason, /超时/);
});

test('ledger keys include account and post, rolling quota counts attempted sends including crashes', () => {
  const e = { platform: 'douyin', postId: 'p', commentId: '1', mode: 'live', status: 'sending' };
  assert.notEqual(keyOf(e), keyOf({ ...e, platform: 'kuaishou' }));
  assert.notEqual(keyOf(e), keyOf({ ...e, postId: 'p2' }));
  const rows = [DAY, DAY - 1, HOUR].map((ms, i) => ({ ...e, commentId: i, at: new Date(now - ms).toISOString() }));
  rows.push({ ...rows[1], status: 'replied', attempted: true });
  rows.push({ ...rows[1], mode: 'dry-run' }, { ...rows[1], platform: 'kuaishou' });
  assert.deepEqual(quota(rows, 'douyin', now), { count: 2, last: now - HOUR });
});

test('reply pacing is 3–8 seconds minus elapsed time since last send', () => {
  for (let i = 0; i < 50; i++) {
    const delay = replyDelay(now, now + 500);
    assert.ok(delay >= 2500 && delay <= 7500);
  }
  assert.equal(replyDelay(now, now + 8000), 0);
});

test('global lock rejects concurrent work, stays despite old mtime of live owner, releases on throw', async t => {
  const dir = temp(t);
  await assert.rejects(locked(dir, async () => {
    utimesSync(path.join(dir, 'data/autopub.lock'), 0, 0);
    await assert.rejects(locked(dir, async () => assert.fail('overlap')), /全局锁/);
    throw new Error('failed work');
  }), /failed work/);
  assert.equal(await locked(dir, async () => 10), 10);
});

test('expired corrupt lock is reclaimed', async t => {
  const dir = temp(t);
  await locked(dir, async () => {});
  const lock = path.join(dir, 'data/autopub.lock');
  writeFileSync(lock, '{');
  utimesSync(lock, 0, 0);
  assert.equal(await locked(dir, async () => 'ok'), 'ok');
});
