import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { configFor } from '../src/config.mjs';
import { validateSpec } from '../src/jobs.mjs';
import { lintCopy } from '../src/copy/lint.mjs';
import { delivery, nextPublishTime, parseSchedule } from '../src/time.mjs';

const targets = [
  { platform: 'douyin', title: '悟空上早八', desc: '', tags: ['孙悟空'] },
  { platform: 'kuaishou', title: '早八点名又迟到', desc: '筋斗云呢？', tags: ['早八', '大学生活', '孙悟空'] },
  { platform: 'tencent', title: '悟空上早八迟到了', desc: '轮到他点名了。', tags: ['孙悟空', '大学生活', '早八', '点名', '迟到'] },
];
const root = fileURLToPath(new URL('../', import.meta.url));
function setup(t, reply = [targets[0], targets[2]]) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'autopub-plan-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = name => path.join(dir, name);
  const write = (name, data) => writeFileSync(file(name), JSON.stringify(data));
  for (const name of ['短片.mp4', '制作卡.md', '封面.jpg']) writeFileSync(file(name), '悟空上早八');
  write('answer', { targets: reply });
  writeFileSync(file('ai'), '#!/bin/sh\ncat >> prompt\ncat answer\n', { mode: 0o700 });
  const env = { HOME: dir, PATH: process.env.PATH, TZ: 'America/Los_Angeles', AUTOPUB_HOME: dir,
    AUTOPUB_FAKE_NOW: '2026-12-31T03:00:00Z', AUTOPUB_AI_CMD: file('ai'), AUTOPUB_RUNNER: `fake:${dir}` };
  const call = (args, code = 0) => {
    const r = spawnSync(process.execPath, [path.join(root, 'bin/autopub.mjs'), ...args], { cwd: dir, env, encoding: 'utf8', timeout: 15000 });
    assert.equal(r.status, code, r.stderr + r.stdout);
    return code ? r.stderr : r.stdout;
  };
  const create = (args, code) => call(['job', 'create', '--video', '短片.mp4', '--card', '制作卡.md', ...args], code);
  return { file, write, call, create, env };
}

test('defaults and overrides: only the two active accounts; strict HH:MM', () => {
  const cfg = configFor();
  assert.equal(cfg.defaultPublishTime, '12:00');
  assert.deepEqual(Object.entries(cfg.platforms).filter(([, p]) => p.enabled).map(([k,p]) => [k,p.nickname]),
    [['douyin',''], ['tencent','']]);
  assert.equal(configFor({ platforms: { tencent: { nickname: '新昵称' } } }).platforms.tencent.nickname, '新昵称');
  for (const defaultPublishTime of ['1:00', '24:00', '12:60', '00:00Z', 12, null]) assert.throws(() => configFor({ defaultPublishTime }));
});

test('next Beijing clock is strictly future, including midnight, leap day and year rollover', () => {
  assert.equal(nextPublishTime(parseSchedule('2026-12-31 11:59'), '12:00'), '2026-12-31 12:00');
  assert.equal(nextPublishTime(parseSchedule('2026-12-31 12:00'), '12:00'), '2027-01-01 12:00');
  assert.equal(nextPublishTime(parseSchedule('2028-02-28 23:59'), '00:00'), '2028-02-29 00:00');
});

test('Tencent 31-day observation bounds the native scheduling estimate', () => {
  const now = parseSchedule('2026-12-15 02:35');
  const days = configFor().platforms.tencent.scheduleDays;
  assert.equal(delivery('2027-01-15 02:35', now, days), 'native');
  assert.equal(delivery('2027-01-15 02:36', now, days), 'local');
});

test('one command prints copy and local schedule, writes one planned job with normalized paths and safe fields', t => {
  const h = setup(t);
  const out = h.create(['--cover', '封面.jpg']);
  assert.equal(out.match(/2026-12-31 12:00 北京时间 · 本机定时/g).length, 2);
  assert.match(out, /标题：悟空上早八迟到了/);
  assert.match(out, /#孙悟空 #大学生活 #早八/);
  const id = out.trim().split('\n').at(-1);
  const job = JSON.parse(h.call(['status', id, '--json']));
  assert.equal(job.video, h.file('短片.mp4'));
  assert.equal(job.cover, h.file('封面.jpg'));
  assert.equal(job.aiDeclared, true);
  assert.equal(job.targets.length, 2);
  assert.ok(job.targets.every(t => t.state === 'planned' && t.visibility === 'public' && !('aiDeclared' in t)));
  assert.deepEqual(readdirSync(h.file('data/jobs')), [`${id}.json`]);
});

test('dry-copy honors defaultPublishTime and enabled platforms without initializing the store', t => {
  const h = setup(t, [targets[0]]);
  h.write('config.json', { defaultPublishTime: '09:05', platforms: { kuaishou: { enabled: false }, tencent: { enabled: false } } });
  const out = h.create(['--dry-copy']);
  assert.match(out, /douyin · 2027-01-01 09:05 北京时间 · 平台定时/);
  assert.doesNotMatch(out, /job-|tencent|kuaishou/);
  assert.ok(!existsSync(h.file('data')));
});

test('preview per-platform delivery may differ at the same time', t => {
  const h = setup(t, [targets[0], targets[2]]);
  const out = h.create(['--platforms', 'douyin,tencent', '--at', '2027-01-15 10:11', '--dry-copy']);
  assert.match(out, /douyin .*本机定时/);
  assert.match(out, /tencent .*平台定时/);
});

test('lint failure even on one target creates no job; configured limits reach the model and lint', t => {
  const h = setup(t);
  h.write('config.json', { platforms: { douyin: { titleMax: 4 } } });
  assert.match(h.create([], 1), /douyin.title.*超过 4/);
  assert.match(readFileSync(h.file('prompt'), 'utf8'), /"titleMax":4/);
  assert.ok(!existsSync(h.file('data/jobs')));
});

test('malformed inputs, disabled platforms and mixed spec do not invoke AI', t => {
  const h = setup(t);
  for (const args of [['--platforms', 'tencent,tencent'], ['--platforms', 'bilibili'], ['--platforms', ''], ['--at', '2026-12-31 11:00'],
    ['--at', '2027-02-29 12:00'], ['--spec', 'answer'], ['--cover', 'missing'], ['--video', 'x']]) h.create(args, 1);
  h.call(['job', 'create', '--video', '短片.mp4'], 1);
  assert.ok(!existsSync(h.file('prompt')));
  assert.ok(!existsSync(h.file('data/jobs')));
});

test('fake runner without fake AI refuses to draft', t => {
  const h = setup(t);
  delete h.env.AUTOPUB_AI_CMD;
  assert.match(h.create([], 1), /未指定 AI/);
});

test('same limits refuse invalid manual specs and generated copy', () => {
  const tx = targets[2];
  for (const target of [{ ...tx, tags: tx.tags.slice(1) }, { ...tx, title: '悟'.repeat(17) }, { ...tx, title: '悟空！' },
    { ...targets[1], desc: '还有＃筋斗云' }, { ...targets[1], desc: '云'.repeat(490) }]) {
    assert.throws(() => validateSpec({ video: fileURLToPath(import.meta.url), targets: [target] }, configFor(), Date.now()));
    assert.equal(lintCopy([{ ...target, aiDeclared: true, visibility: 'public', platformExtra: {} }]).ok, false);
  }
});

test('all default platforms can complete a dry-run with the bundled offline runner', t => {
  const h = setup(t);
  h.env.AUTOPUB_RUNNER = `fake:${path.join(root, 'test/fixtures/fake-ok')}`;
  const id = h.create([]).trim().split('\n').at(-1);
  assert.equal(h.call(['publish', id, '--dry-run']).match(/dry_run_ok/g).length, 2);
});

test('tencent-publish-3: Tencent dry-run uses the real short title and marks only the description', t => {
  const h = setup(t, [targets[2]]);
  const out = h.create(['--platforms', 'tencent', '--at', '2027-01-01 20:00']);
  const id = out.trim().split('\n').at(-1);
  h.env.AUTOPUB_RUNNER = `fake:${path.join(root, 'test/fixtures/fake-ok')}`;
  assert.match(h.call(['publish', id, '--dry-run']), /dry_run_ok.*autopub-dryrun-\d+/);
  const [tx] = JSON.parse(h.call(['status', id, '--json'])).targets;
  assert.equal(tx.title, targets[2].title);
  assert.equal(tx.dryRun.filled.scheduleAt, '2027-01-01 20:00');
  assert.equal(tx.dryRun.filled.shortTitle, targets[2].title);
  assert.equal(tx.platformExtra.shortTitle, tx.dryRun.filled.shortTitle);
  assert.equal(tx.dryRun.filled.location, '不显示位置');
});
