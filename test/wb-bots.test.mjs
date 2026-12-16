import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { registerHooks } from 'node:module';
import { routes, start } from '../src/wb-bots.mjs';
import { createWorkbench } from '../src/workbench.mjs';
import { setTimeout as wait } from 'node:timers/promises';

const period = '2026-12-15', topic = { botId: 'topic', period };
const questions = ['雨天怎么拍？', '为什么要带伞？', '哪条路更近？', '第四个问题？'];
const items = questions.map((title, n) => ({ title, evidence: `实测记录 ${n}`, missing: `还缺 ${n}`,
  assets: [{ ref: `asset${n}`, title: '不可信的模型署名', private: '不要写入' }] }));
const output = '```json\n' + JSON.stringify({ items, gaps: ['没有新热榜数据'], feedback: [{ text: '伪造' }], status: 'adopted' }) + '\n```';
const bj = s => Date.parse(s + ':00+08:00');
function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'wb-bots-')), wb = join(home, 'workbench');
  const file = name => join(wb, name);
  function seed(name, value) {
    const f = file(name); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, JSON.stringify(value));
  }
  const json = name => JSON.parse(readFileSync(file(name), 'utf8'));
  const addedAt = '2026-12-14T01:00:00.000Z';
  seed('projects.json', [{ id: 'p1', name: '短片' }, { id: 'p2', name: '纪录' }]);
  seed('assets.json', items.map((_, i) => ({ id: `asset${i}`, name: `参考图 ${i}`, status: '已保存原件', addedAt,
    tags: i === 2 ? ['选题池'] : [], origins: [{ addedAt, source: !i ? 'https://example.org/rain' : '', author: `青石${i}` }] })));
  const api = routes({ home });
  assert.ok(api.every(r => r.path.startsWith('/api/wb/bots/')));
  async function call(name, data = {}, want = 200) {
    const r = api.find(r => r.path === '/api/wb/bots/' + name);
    assert.ok(r, name);
    const u = new URL(r.path, 'http://localhost');
    if (r.method === 'GET') u.search = new URLSearchParams(data);
    const { status, json } = await r.handle(null, u, data);
    assert.equal(status, want, `${name}: ${json.error || status}`);
    return json;
  }
  let ms = bj('2026-12-15T08:59'), service;
  const calls = [], stub = join(home, 'claude');
  writeFileSync(stub, `#!${process.execPath}\nconst fs = require('node:fs');
    fs.writeFileSync('question.txt', fs.readFileSync(0));
    console.log(JSON.stringify({type:'assistant',message:{content:[{type:'text',text:${JSON.stringify(output)}}]}}));
    console.log(JSON.stringify({type:'result',subtype:'success'}));`, { mode: 0o700 });
  const workbench = createWorkbench(home, false, { claude: stub });
  const boot = (fn = async () => output) => {
    service = start({ home, now: () => ms, workbench, runAgent: (prompt, options) => {
      calls.push([prompt, options]);
      return fn(prompt, options);
    } });
    return service.ready;
  };
  t.after(async () => { await workbench.close(); await service?.stop(); rmSync(home, { recursive: true, force: true }); });
  const at = value => { ms = bj(value); };
  return { home, call, file, json, seed, calls, boot, at, stop: () => service.stop(), tick: () => service.tick() };
}

test('定时交付 → 追问 → 退回当期 → 只收第二条进选题库；反馈不改计划', async t => {
  const f = fixture(t);
  f.seed('retro/works.json', [
    { title: '实验中', publishedAt: '2026-12-14T00:00:00Z', hypothesis: '跟拍能否更稳' },
    { title: '实验结束', publishedAt: '2026-12-01T00:00:00Z', hypothesis: '已过窗口' },
  ]);
  await f.boot();
  assert.equal(f.calls.length, 0);
  const plan = f.file('bots/topic/plan.json');
  const original = readFileSync(plan, 'utf8'), inode = statSync(plan).ino;
  const list = await f.call('list');
  assert.deepEqual(list.bots.map(x => [x.botId, x.nextAt]), [['topic','12-15 09:00'],['retro','12-21 09:00']]);
  f.at('2026-12-15T09:00');
  await Promise.all([f.tick(), f.tick()]);
  await f.tick();
  assert.equal(f.calls.length, 1);
  const [prompt, opts] = f.calls[0];
  assert.equal(opts.cwd, f.file('bots/topic'));
  for (const term of ['最多三个问题', '一句证据', '不编热度', 'https://example.org/rain', '选题池', '实验中', '跟拍能否更稳']) assert.ok(prompt.includes(term), term);
  assert.doesNotMatch(prompt, /实验结束/);
  const d = await f.call('delivery', topic);
  assert.deepEqual(Object.keys(d).sort(), 'id botId period createdAt scope sources gaps items report status feedback adopted'.split(' ').sort());
  assert.equal(d.status, 'delivered'); assert.equal(d.report, null); assert.equal(d.adopted, null);
  assert.equal(d.createdAt, '2026-12-15T01:00:00.000Z');
  assert.equal(d.items.length, 3); assert.deepEqual(d.feedback, []);
  assert.deepEqual(d.items[1].assets, [{ ref: 'asset1', title: '参考图 1 · 青石1' }]);
  assert.deepEqual(d.sources.find(s => s.url), { title: '参考图 0 · 青石0', url: 'https://example.org/rain', path: '', collectedAt: '2026-12-14T01:00:00.000Z' });
  assert.deepEqual(d.gaps, ['没有新热榜数据']);
  const other = { ...d, id: 'd-prior', period: '2026-12-14', scope: '上一期的资料' };
  f.seed('bots/topic/deliveries/2026-12-14.json', other);
  const { qid } = await f.call('ask', { ...topic, text: '第二条来源？' });
  for (let i = 0; i < 300 && (await f.call('thread', topic)).running; ++i) await wait(15);
  const question = readFileSync(f.file('bots/topic/question.txt'), 'utf8');
  assert.match(question, /第二条来源？/); assert.match(question, /example.org\/rain/);
  assert.match(question, /为什么要带伞/); assert.doesNotMatch(question, /上一期的资料/);
  const thread = await f.call('thread', topic);
  assert.equal(thread.messages.at(-2).id, qid); assert.equal(thread.messages.at(-1).text, output);
  await f.call('reject', { ...topic, text: '  ' }, 400);
  await f.call('reject', { ...topic, text: '还要现场图' });
  const rejected = await f.call('delivery', topic);
  assert.equal(rejected.status, 'rejected');
  assert.deepEqual(rejected.feedback.map(v => [v.kind, v.text]), [['ask','第二条来源？'],['reject','还要现场图']]);
  assert.deepEqual(await f.call('delivery', { ...topic, period: other.period }), other);
  const choose = { ...topic, itemId: 'i2' };
  await f.call('adopt', { ...choose, itemIds: ['i1','i2'] }, 400);
  await f.call('adopt', { ...choose, itemId: ['i1','i2'] }, 400);
  await f.call('adopt', { ...choose, itemId: 'i4' }, 400);
  f.seed('projects/p2/inbox.json', [{ title: '此前的选题' }]);
  await Promise.all([f.call('adopt', { ...choose, text: '不要对话', title: '伪造' }), f.call('adopt', { ...choose, itemId: 'i3' }, 409)]);
  const adopted = await f.call('delivery', topic);
  assert.equal(adopted.status, 'adopted'); assert.equal(adopted.adopted.itemId, 'i2');
  const rows = f.json('topics.json');
  assert.equal(rows.length, 1); assert.equal(adopted.adopted.topicId, rows[0].id);
  assert.equal(rows[0].title, items[1].title); assert.deepEqual(rows[0].assets, d.items[1].assets);
  assert.deepEqual(f.json('projects/p2/inbox.json'), [{ title: '此前的选题' }]);
  assert.ok(!existsSync(f.file('projects/p1/inbox.json')) && !existsSync(f.file('sessions.json')));
  assert.equal(readFileSync(plan, 'utf8'), original); assert.equal(statSync(plan).ino, inode);
  assert.equal(f.calls.length, 1); // 追问使用对话通道，不触发交付。
});

test('停机后重开：只记最新一期 missed，不追跑；只有用户补这一期才执行一次', async t => {
  const f = fixture(t); await f.boot(); f.stop();
  f.at('2026-12-18T12:23'); await f.tick();
  assert.equal(f.calls.length, 0);
  await f.boot(); await f.tick(); f.stop(); await f.boot();
  const missed = { ...topic, period: '2026-12-18' };
  assert.deepEqual(readdirSync(f.file('bots/topic/deliveries')), ['2026-12-18.json']);
  const d = await f.call('delivery', missed);
  assert.equal(d.status, 'missed'); assert.match(d.gaps[0], /12-18 09:00/);
  assert.equal((await f.call('list')).bots[0].history[0].status, 'missed');
  assert.equal(f.calls.length, 0); assert.ok(!existsSync(f.file('sessions.json')));
  await f.call('ask', { ...missed, text: '来源' }, 409);
  await f.call('plan', { botId: 'topic', scope: '以后只看选题池' });
  await Promise.all([f.call('makeup', missed), f.call('makeup', missed, 409)]);
  const made = await f.call('delivery', missed);
  assert.equal(made.period, missed.period); assert.equal(made.status, 'delivered');
  assert.equal(made.createdAt, '2026-12-18T04:23:00.000Z'); assert.equal(made.scope, d.scope);
  await f.call('makeup', missed, 409); assert.equal(f.calls.length, 1);
});

test('计划独立改频率、时间、范围；暂停期间不留漏跑，周日跨北京时间零点', async t => {
  const f = fixture(t); await f.boot();
  await f.call('plan', { botId: 'topic', paused: true });
  f.at('2026-12-16T09:01'); await f.tick();
  const paused = (await f.call('list')).bots[0]; assert.equal(paused.nextAt, null); assert.deepEqual(paused.history, []);
  await f.call('plan', { botId: 'topic', paused: false, frequency: 'weekly', weekday: 7, time: '00:00', scope: '本周选题池' });
  assert.equal((await f.call('list')).bots[0].nextAt, '12-20 00:00');
  f.at('2026-12-19T23:59'); await f.tick(); assert.equal(f.calls.length, 0);
  f.at('2026-12-20T00:00'); await f.tick(); assert.equal(f.calls.length, 1);
  assert.equal((await f.call('delivery', { ...topic, period: '2026-12-20' })).scope, '本周选题池');
  assert.equal((await f.call('list')).bots[0].nextAt, '12-27 00:00');
  for (const bad of [{ time:'29:99' }, { frequency:'hourly' }, { weekday: 0 }, { paused: 1 }, { scope: ' ' }]) await f.call('plan', { botId:'topic', ...bad }, 400);
  await f.call('plan', { botId:'patrol' }, 404);
  await f.call('delivery', { ...topic, period:'../plan' }, 400);
  await f.call('delivery', { ...topic, period:'2026-02-30' }, 400);
  await f.call('delivery', { ...topic, botId:'__proto__' }, 404);
});

test('Agent 文本不合法或运行失败保存缺口；过滤非问题和未知资产，忽略伪造来源', async t => {
  const f = fixture(t);
  const answers = ['不是 JSON', '{"items":null}', null, JSON.stringify({ sources: [{ url:'https://fake.invalid' }], items: [
    { ...items[1], title: '这是答案' }, { ...items[0], assets: [{ ref:'../private' }] },
  ] })];
  await f.boot(async () => { const next = answers.shift(); if (!next) throw Error('Agent 失败\n不要保存原始错误'); return next; });
  for (let day = 15; day <= 18; day++) {
    const p = '2026-12-' + day; f.at(p + 'T09:00'); await f.tick();
    const d = await f.call('delivery', { ...topic, period:p });
    assert.ok(d.gaps.length); assert.doesNotMatch(JSON.stringify(d), /不要保存原始错误|fake.invalid|private/);
    if (day === 18) { assert.equal(d.items.length, 1); assert.deepEqual(d.items[0].assets, []); }
    else assert.deepEqual(d.items, []);
  }
  f.seed('assets.json', []); f.at('2026-12-19T09:00'); await f.tick();
  assert.match((await f.call('delivery', { ...topic, period:'2026-12-19' })).gaps.join(''), /没有找到/);
});

test('应用每分钟检查，stop 清掉定时器；一次执行未结束不会重入', async t => {
  t.mock.timers.enable({ apis:['setTimeout'] });
  const f = fixture(t);
  let release;
  await f.boot(() => new Promise(resolve => { release = resolve; }));
  f.at('2026-12-15T09:00'); t.mock.timers.tick(60000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.calls.length, 1); await f.tick(); assert.equal(f.calls.length, 1);
  release(output); await new Promise(resolve => setImmediate(resolve));
  assert.equal((await f.call('delivery', topic)).items.length, 3);
  f.stop(); f.at('2026-12-16T09:00'); t.mock.timers.tick(60000);
  assert.equal(f.calls.length, 1);
});

test('复盘采纳：两次原子写之间中断，同一选择重试不重复写，也不能改投别的项目', async t => {
  const f = fixture(t); await f.boot();
  f.at('2026-12-15T09:00'); await f.tick();
  const d = await f.call('delivery', topic);
  const retro = { botId: 'retro', period };
  f.seed(`bots/retro/deliveries/${period}.json`, { ...d, ...retro });
  await f.call('adopt', { ...retro, projectId:'not-real', itemId:'i1' }, 400);
  const prior = { ...retro, period: '2026-12-14' };
  f.seed(`bots/retro/deliveries/${prior.period}.json`, { ...d, ...prior, id: 'd-prior' });
  f.seed('projects/p2/inbox.json', [{ title: '此前的选题' }]);
  await f.call('adopt', { ...prior, projectId: 'p2', itemId: 'i2' });
  const expected = [{ title: '此前的选题' }, {
    title: items[1].title, evidence: items[1].evidence, assets: d.items[1].assets,
    deliveryId: 'd-prior', itemId: 'i2', ...prior,
  }];
  assert.deepEqual(f.json('projects/p2/inbox.json'), expected);
  assert.equal((await f.call('delivery', prior)).adopted.projectId, 'p2');
  const pending = { projectId:'p1', itemId:'i1', at:d.createdAt };
  f.seed(`bots/retro/deliveries/${period}.json.adopting`, pending);
  const inbox = [{ deliveryId:d.id, itemId:'i1', title:d.items[0].title }];
  f.seed('projects/p1/inbox.json', inbox);
  await f.call('adopt', { ...retro, projectId:'p2', itemId:'i2' }, 409);
  await f.call('adopt', { ...retro, projectId:'p1', itemId:'i1' });
  assert.deepEqual(f.json('projects/p1/inbox.json'), inbox);
  assert.deepEqual(f.json('projects/p2/inbox.json'), expected);
  assert.deepEqual((await f.call('delivery', retro)).adopted, pending);
});

test('WB-08 模块缺席时本期仍可打开，并明确提示复盘模块未接', async t => {
  const f = fixture(t); await f.boot();
  const hook = registerHooks({ resolve(specifier, ctx, next) {
    if (specifier === './wb-retro.mjs') throw Object.assign(Error('module absent'), {
      code:'ERR_MODULE_NOT_FOUND', url:new URL(specifier, ctx.parentURL).href,
    });
    return next(specifier, ctx);
  } });
  try {
    await f.call('plan', { botId:'retro', frequency:'daily' });
    f.at('2026-12-15T09:00'); await f.tick();
    const d = await f.call('delivery', { botId:'retro', period });
    assert.deepEqual(d.gaps, ['复盘模块未接']); assert.equal(d.report, null);
  } finally { hook.deregister(); }
});

test('复盘调用 WB-08 produce 后独立生成摘要，不调选题 Agent', async t => {
  const f = fixture(t); await f.boot();
  await f.call('plan', { botId:'topic', paused:true });
  f.at('2026-12-21T09:00'); await f.tick();
  const d = await f.call('delivery', { botId:'retro', period:'2026-12-21' });
  assert.equal(d.status,'delivered');
  if (existsSync(new URL('../src/wb-retro.mjs', import.meta.url))) {
    assert.equal(f.calls.length, 1); assert.match(f.calls[0][0], /交付复盘/);
    assert.equal(d.report.summary, output);
    assert.equal(d.report.dataEnough,false); assert.ok(d.report.markdown);
  } else assert.deepEqual(d.gaps, ['复盘模块未接']);
});
