import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { routes, produce } from '../src/wb-retro.mjs';

const origin = Date.parse('2026-12-10T20:00:00+08:00');
const at = hours => new Date(origin + hours * 3600000).toISOString();
const record = { title: '海风', platform: 'douyin', url: 'https://example.invalid/film/1', publishedAt: '2026-12-10 20:00',
  type: '短片', version: 'v2', skills: ['节奏 v1', '风格 v2'], hypothesis: '开头抛问题能提高完播率吗？', cost: 0 };
const aggregate = { collectedAt: at(24), plays: 520, completionRate: 41.2, likes: 0, comments: 7, shares: 4, avgWatchSeconds: 6.3 };
const curve = { ...aggregate, retention: [100, 98, 95, 91, 70, 66, 64] };
const board = { version: 'v2', shots: [{ n: 1, from: 0, to: 3 }, { n: 2, from: 3, to: 6 }] };
async function setup(t) {
  const home = await mkdtemp(join(tmpdir(), 'wb-retro-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const put = async (file, value) => {
    const full = join(home, file);
    await mkdir(join(full, '..'), { recursive: true });
    await writeFile(full, typeof value === 'string' ? value : JSON.stringify(value));
  };
  const get = file => readFile(join(home, file), 'utf8');
  const api = routes({ home, now: () => Date.parse(at(120)) });
  const call = async (name, body, status = 200) => {
    const url = new URL('/api/wb/retro/' + name, 'http://localhost');
    const route = api.find(r => r.method === (body ? 'POST' : 'GET') && r.path === url.pathname);
    const result = await route.handle({}, url, body);
    assert.equal(result.status, status, JSON.stringify(result.json));
    return result.json;
  };
  return { home, put, get, call,
    add: async data => (await call('works', { ...record, ...data })).work,
    snapshot: (work, data, status) => call('snapshots', { workId: work.id, data }, status),
    due: async hours => (await call('due?now=' + at(hours))).due,
    report: (work, hours = 120) => call(`report?workId=${work.id}&now=${at(hours)}`),
    bot: hours => produce({ home, period: at(hours).slice(0, 10), now: () => Date.parse(at(hours)) }),
  };
}

test('只读已发回读，不用定时、提交、最近对账时间或证据页代替；登记不重复', async t => {
  const { call, put, get, due, snapshot, report, home } = await setup(t);
  const good = { platform: 'douyin', title: '已发', state: 'verified_published', scheduleAt: at(-10), attemptAt: at(-5), lastReadbackAt: at(5),
    post: { url: record.url, publishAt: origin / 1000 } };
  const bad = ['submitted', 'verified_scheduled', 'verified_reviewing', 'unknown', 'planned'].map(state => ({
    ...good, state, post: { ...good.post, url: record.url + state },
  }));
  const job = { id: 'job-one', video: join(home, 'movie', 'film.mp4'), targets: [good, ...bad,
    { ...good, post: { url: record.url + 'no-time' } }, { ...good, post: { publishAt: at(1) }, submitEvidence: { url: record.url + 'no-link' } }] };
  await put('movie/storyboard.json', board.shots);
  await put('data/jobs/job-one.json', job);
  await put('data/jobs/broken.json', '{');
  const { works, gaps } = await call('works');
  assert.equal(gaps.length, 3);
  assert.equal(works.length, 1);
  assert.equal(works[0].publishedAt, at(0));
  assert.deepEqual(works[0].checkpoints.map(c => c.dueAt), [at(24), at(72)]);
  assert.equal((await due(23)).length, 0);
  assert.equal((await due(24))[0].workId, works[0].id);
  await call('works', { ...record, id: works[0].id });
  await snapshot(works[0], curve);
  assert.equal((await report(works[0])).report.dropShot, '第 2 镜');
  assert.equal(JSON.parse(await get('workbench/retro/works.json')).length, 1);
  assert.equal(await get('data/jobs/job-one.json'), JSON.stringify(job));
});

test('手动登记、导入时间戳 JSON 和分镜，交付物结构与 Bot 一致', async t => {
  const { put, home, add, snapshot, get, bot, call, report } = await setup(t);
  await put('workbench/projects.json', [{ id: 'p', name: '片子', path: join(home, 'film') }]);
  await put('film/分镜.json', board);
  const work = await add({ projectId: 'p' });
  await call('works', record, 409);
  await call('works', { ...record, id: work.id, publishedAt: at(1) }, 409);
  await snapshot(work, JSON.stringify(curve));
  await snapshot(work, curve);
  assert.equal(JSON.parse(await get(`workbench/retro/snapshots/${work.id}.json`)).length, 1);
  const d = await bot(24);
  assert.match(d.id, /^d-/); assert.equal(d.period, '2026-12-11'); assert.equal(d.botId, 'retro');
  assert.equal(d.createdAt, at(24)); assert.equal(d.status, 'delivered'); assert.equal(d.adopted, null);
  assert.deepEqual(d.feedback, []); assert.deepEqual(d.gaps, []);
  assert.match(d.scope, /海风.*抖音/); assert.equal(d.sources[0].url, record.url);
  assert.equal(d.sources[0].collectedAt, at(24)); assert.match(await get(d.sources[0].path), /retention/);
  const r = d.report;
  assert.equal(r.hypothesis, record.hypothesis); assert.equal(r.dataEnough, true);
  assert.equal(r.dropShot, '第 2 镜'); assert.match(r.why, /不能.*因果/);
  assert.match(r.markdown, /第 4 秒.*21 个百分点/); assert.match(r.nextChange, /只试缩短第 2 镜/);
  for (const text of ['播放 520', '完播率 41.2%', '点赞 0', '评论 7', '分享 4', '平均播放时长 6.3 秒', '抖音', '短片', '版本 v2', '节奏 v1、风格 v2', '成本 0']) assert.ok(r.markdown.includes(text), text);
  assert.equal((r.markdown.match(/^## /gm) || []).length, 4);
  assert.deepEqual(Object.keys(d.items[0]).sort(), ['assets', 'evidence', 'id', 'missing', 'title']);
  assert.equal(d.items[0].title, r.nextChange); assert.match(d.items[0].evidence, /第 2 镜/);
  assert.deepEqual((await report(work, 24)).report, r);
});

test('只有汇总不定位；CSV 的空字段和真实零分开，错过窗口保留 +31h', async t => {
  const { add, snapshot, due, report, bot } = await setup(t);
  const work = await add();
  const csv = '\uFEFF采集时间,播放,完播率,点赞,评论,分享,平均播放时长\r\n2026-12-12 03:00,540,45%,0,,1,5.4\r\n';
  assert.equal((await due(31))[0].age, '+31h');
  const { snapshots: [r] } = await snapshot(work, csv);
  assert.equal(r.ageHours, 31); assert.equal(r.likes, 0); assert.equal(r.comments, null);
  assert.deepEqual((await due(30)).map(c => c.hours), [24]);
  assert.deepEqual(await due(31), []);
  assert.deepEqual((await due(72)).map(c => c.hours), [72]);
  const d = await bot(72);
  assert.equal(d.report.dropShot, null);
  assert.match(d.report.markdown, /只有汇总数据，不判断第几秒掉人/);
  assert.match(d.report.markdown, /实测 \+31h/); assert.match(d.gaps.join(), /72h 缺数/);
  assert.match(d.gaps.join(), /缺少评论/); assert.match(d.report.why, /不与准点/);
  assert.equal((await report(work, 30)).sources.length, 0);
  assert.equal(d.sources[0].collectedAt, at(31));
});

test('逐秒 CSV 引号、早采、乱序、多次采集与 +72h 边界不串窗口', async t => {
  const { add, snapshot, due, report } = await setup(t);
  const work = await add();
  await snapshot(work, `timestamp,retention,plays\n${at(72)},"[100,80,79]",420\n${at(23)},"[100,91,60]",312`);
  assert.deepEqual((await due(74)).map(c => c.hours), [24]);
  const early = await report(work, 23);
  assert.equal(early.report.dataEnough, false); assert.match(early.report.why, /不到/);
  await snapshot(work, [{ ...aggregate, collectedAt: at(31) }, aggregate]);
  assert.deepEqual(await due(75), []);
  const page = await report(work);
  assert.deepEqual(page.sources.map(s => s.collectedAt), [at(24), at(72)]);
  assert.equal(page.report.dropShot, null); assert.match(page.drop, /第 1 秒.*缺少.*分镜/);
});

test('原型 windows 样本以 taken_at 而非 age 为准，空窗口不算读数', async t => {
  const { add, snapshot, report } = await setup(t);
  const w = await add();
  await snapshot(w, { kind: 'platform-snapshot', platform: w.platform, url: w.url.slice(8), published_at: at(0), windows: [
    { age: '24h', taken_at: at(31.25), plays: 230, complete: 25, retain_3s: 77, per_second: [100, 98, 85, 77] },
    { age: '72h', taken_at: null, missing: '应用没开' },
  ] });
  const page = await report(w);
  assert.equal(page.values[0].value, '77%'); assert.match(page.values[0].label, /实测 \+31h15m/);
  assert.equal(page.report.dataEnough, false); assert.match(page.report.why, /不到 300/);
  assert.equal(page.checkpoints[1].state, 'missing');
});

test('没有样本、零播放、无掉点、分镜缺失或不匹配时不编造镜号', async t => {
  const { add, snapshot, put, report, home, bot } = await setup(t);
  assert.equal((await bot(24)).report.dataEnough, false);
  await put('workbench/projects.json', [{ id: 'p', path: join(home, 'film') }]);
  const w = await add({ projectId: 'p' });
  const missing = await bot(72);
  assert.deepEqual(missing.items, []); assert.deepEqual(missing.sources, []); assert.equal(missing.gaps.length, 2);
  await snapshot(w, { collectedAt: at(24), plays: 0 });
  assert.equal((await report(w)).report.dataEnough, false);
  await snapshot(w, { ...curve, collectedAt: at(72), shots: board.shots });
  const noShot = async () => assert.equal((await report(w)).report.dropShot, null);
  await noShot();
  await put('film/分镜.json', { ...board, version: 'v1' }); await noShot();
  await put('film/分镜.json', [{ n: 1, from: 0, to: 3.4 }, { n: 2, from: 3.4, to: 6 }]); await noShot();
  await put('film/分镜.json', board);
  for (const retention of [[90, 90, 92], [100, 98, 96]]) {
    const other = await add({ projectId: 'p', url: record.url + retention.join('') });
    await snapshot(other, { ...curve, retention });
    assert.equal((await report(other)).report.dropShot, null);
  }
  await rm(join(home, 'film/分镜.json')); await put('other.json', board);
  await symlink(join(home, 'other.json'), join(home, 'film/分镜.json')); await noShot();
});

test('坏时间、负数、跨作品、篡改时间戳和半坏批次都不写入', async t => {
  const { add, snapshot, call, due, report } = await setup(t);
  for (const change of [{ publishedAt: '2026-02-30T08:00:00Z' }, { url: 'javascript:alert(0)' }, { projectId: '../x' }]) {
    await call('works', { ...record, ...change }, 400);
  }
  await call('due?now=bad', undefined, 400);
  const w = await add();
  for (const data of [{ plays: 42 }, { collectedAt: at(24) }, { ...aggregate, collectedAt: at(-1) }, { ...aggregate, collectedAt: at(121) },
    { ...aggregate, url: record.url + '2' }, { ...aggregate, platform: 'bilibili' }, { ...aggregate, completionRate: 105 },
    { ...aggregate, retention: [100, null, 30] }, [aggregate, { ...aggregate, plays: -1 }], 'collectedAt,plays\n"broken', '{bad']) {
    await snapshot(w, data, 400);
  }
  assert.equal((await due(72)).length, 2);
  await snapshot(w, aggregate);
  await snapshot(w, { ...aggregate, plays: 333 }, 409);
  assert.equal((await report(w)).checkpoints[0].reading.plays, 520);
});

test('按北京日期出期，历史报告不引用后期数据，空档不重复交付旧候选', async t => {
  const { home, add, snapshot } = await setup(t);
  const w = await add();
  await snapshot(w, [aggregate, { ...aggregate, collectedAt: at(72), plays: 2800 }]);
  const day = period => produce({ home, period, now: at(90) });
  const first = await day('2026-12-11');
  assert.equal(first.sources.length, 1); assert.doesNotMatch(first.report.markdown, /2800/);
  assert.equal((await day('2026-12-12')).items.length, 0);
  const later = await day('2026-12-13');
  assert.equal(later.sources.length, 2); assert.match(later.report.markdown, /2800/);
});

test('同一期跨平台各用自己的快照和候选，不合并为同龄样本', async t => {
  const { add, snapshot, bot } = await setup(t);
  const a = await add(), b = await add({ platform: 'bilibili', url: 'https://example.invalid/video/2' });
  await snapshot(a, aggregate); await snapshot(b, { ...aggregate, collectedAt: at(25), plays: 400 });
  const d = await bot(26);
  assert.equal(d.items.length, 2); assert.equal(d.sources.length, 2);
  assert.match(d.report.markdown, /抖音/); assert.match(d.report.markdown, /B 站/);
  assert.ok(d.items.some(item => item.evidence.includes('B 站 · +25h')));
});
