import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createWorkbench } from '../src/workbench.mjs';
import { routes as assetRoutes } from '../src/wb-assets.mjs';
import { routes, commitWork } from '../src/wb-works.mjs';

const draft = '第 1 镜：雪地\n第 2 镜：旧车站\n第 3 镜：火车进站\n第 4 镜：下车';
const revised = draft.replace('火车进站', '车灯从雾中亮起');
const receipt = { tool: '画布', id: 'job-7', status: 'accepted' };
const request = { fromAgent: 'gemini', toAgent: 'codex', scope: '只改第 3 镜', selectedRefs: [] };
const digest = value => createHash('sha256').update(value).digest('hex');
function setup(t, queryReceipt) {
  const home = realpathSync(mkdtempSync(path.join(tmpdir(), 'wb-works-')));
  const bench = createWorkbench(home, true, { gemini: path.join(home, 'mock-a.mjs'), codex: path.join(home, 'mock-b.mjs') });
  t.after(async () => { await bench.close(); rmSync(home, { recursive: true, force: true }); });
  const make = name => {
    const folder = path.join(home, name);
    mkdirSync(folder);
    return bench.post('projects', { path: folder });
  };
  const { id: projectId, path: folder } = make('旅行短片');
  const wb = path.join(home, 'workbench');
  const stateFile = path.join(wb, 'works', projectId + '.json');
  const call = async (name, data = {}, status = 200) => {
    // A new routes instance per request: no session-local source of truth.
    const route = routes({ home, queryReceipt }).find(r => r.path === '/api/wb/works/' + name);
    assert.equal(route.method, ['recent', 'state'].includes(name) ? 'GET' : 'POST');
    const url = new URL(route.path, 'http://localhost');
    const b = { projectId, ...data };
    url.searchParams.set('projectId', b.projectId);
    const result = await route.handle({}, url, route.method === 'POST' ? b : undefined);
    assert.equal(result.status, status, `${name}: ${result.json.error || result.status}`);
    return result.json;
  };
  const collect = assetRoutes({ home, inspect: async (_file, _type, thumb) => {
    writeFileSync(thumb, 'mock-thumb');
    return { hasThumb: true, tags: [], description: '' };
  } }).find(r => r.path.endsWith('/collect'));
  async function asset(name, project = projectId, bytes = 'fixture') {
    const file = path.join(folder, name);
    writeFileSync(file, bytes);
    const result = await collect.handle({}, null, { kind: 'file', reference: true, name, project, path: file,
      author: '纸船', source: 'https://example.org/hidden-origin', description: '隐藏的素材说明' });
    assert.equal(result.status, 200, result.json.error);
    return result.json.asset;
  }
  return { call, make, projectId, stateFile, folder, home, wb, bench, asset };
}

test('A 定稿，B 只改第 3 镜，旧 A 得到 409 的双边差异，换回时读新版', async t => {
  const { call, projectId, stateFile, home, bench, wb } = setup(t);
  const a = bench.post('sessions', { project: projectId, agent: 'gemini' });
  const b = bench.post('sessions', { project: projectId, agent: 'codex' });
  assert.notEqual(a.agent, b.agent);
  writeFileSync(path.join(wb, 'sessions', a.id + '.json'), JSON.stringify({ ...a, messages: ['旧会话内容'], skillContexts: { gemini: '旧方法正文' } }));
  const first = commitWork({ home, projectId, path: '分镜.md', baseHash: null, content: draft });
  assert.equal(first.current.version, 1);
  assert.equal(first.baseHash, digest(draft));
  const pack = await call('handoff', { ...request, fromAgent: a.agent, toAgent: b.agent, chat: '历史对话', skills: ['旧方法正文'],
    credentials: '隐藏的凭据', authorization: '曾获准执行', candidates: ['落选文案'] });
  assert.ok(pack.prompt.includes(draft));
  assert.match(pack.prompt, /只改第 3 镜/);
  assert.doesNotMatch(JSON.stringify(pack), /旧会话内容|旧方法正文|历史对话|隐藏的凭据|曾获准执行|落选文案/);
  assert.deepEqual(pack.excluded, ['之前的聊天', '旧 Skill', '未选候选', '登录凭据', '执行授权']);
  const second = await call('commit', { baseHash: pack.baseHash, content: revised });
  assert.equal(second.current.version, 2);
  assert.equal(second.current.hash, digest(revised));
  const stale = await call('commit', { baseHash: first.baseHash, content: draft }, 409);
  assert.deepEqual(stale.diff, { line: 3, current: ['第 3 镜：车灯从雾中亮起'], proposed: ['第 3 镜：火车进站'] });
  assert.equal(stale.baseHash, second.baseHash);
  const current = await call('state');
  assert.equal(current.content, revised);
  assert.equal(current.changed, false);
  assert.equal(readFileSync(current.current.path, 'utf8'), revised);
  const back = await call('handoff', { ...request, fromAgent: b.agent, toAgent: a.agent });
  assert.ok(back.prompt.includes(revised));
  assert.doesNotMatch(back.prompt, /火车进站/);
  assert.equal(back.baseHash, second.baseHash);
  assert.equal((await call('commit', { baseHash: second.baseHash, content: revised })).current.version, 2);
  assert.doesNotMatch(readFileSync(stateFile, 'utf8'), /车灯|火车|messages|skills|authorization/);
});

test('工作台两套模拟 CLI：新会话只收到交接包，切回使用新版', async t => {
  const { call, projectId, home, bench } = setup(t);
  const stub = (name, events) => writeFileSync(path.join(home, name), `#!/usr/bin/env node
    import { readFileSync } from 'node:fs';
    const input = readFileSync(0, 'utf8');
    for (const event of ${events}) console.log(JSON.stringify(event));
  `, { mode: 0o700 });
  stub('mock-a.mjs', `[{type:'text',text:input},{type:'complete'}]`);
  stub('mock-b.mjs', `[{type:'item.completed',item:{id:'b',type:'agent_message',text:input}},{type:'turn.completed'}]`);
  async function fresh(agent, text) {
    const s = bench.post('sessions', { project: projectId, agent });
    await bench.post('send', { id: s.id, text });
    for (let i = 0; s.running && i < 250; i++) await delay(20);
    assert.equal(s.running, false);
    assert.equal(s.messages.at(-1).error, undefined);
    return s.messages.at(-1).text;
  }
  await fresh('gemini', '本轮旧对话：旧方法正文');
  const a = await call('commit', { content: draft, baseHash: null });
  const b = await call('handoff', request);
  const input = await fresh('codex', b.prompt);
  assert.equal(input, b.prompt);
  assert.doesNotMatch(input, /旧对话|旧方法正文/);
  await call('commit', { content: revised, baseHash: a.baseHash });
  const back = await call('handoff', { ...request, fromAgent: 'codex', toAgent: 'gemini' });
  assert.ok((await fresh('gemini', back.prompt)).includes(revised));
});

test('复用素材库，批注按镜号和引用过滤；去掉参考时相关批注也不交，不转交回执和授权', async t => {
  const { call, asset, make } = setup(t);
  const selected = await asset('站台.png'), unused = await asset('落选参考.png', undefined, 'other');
  const other = await asset('跨项目.png', make('别的项目').id);
  const notes = [{ text: '保留雾气', shot: 3, author: '小桥' }, { text: '不相关的镜头', shot: 1 },
    { text: '取这个构图', refId: selected.id }, { text: '候选意见', refId: unused.id }];
  await call('commit', { baseHash: null, content: draft });
  await call('progress', { notes, questions: ['未确认选题'], account: '关联账号', episode: '第六集', experiment: '片头实验',
    receipt: { ...receipt, account: '外部账号', authorized: true, result: '不交给新会话' } });
  const state = await call('state');
  assert.deepEqual([state.account, state.episode, state.experiment], ['关联账号', '第六集', '片头实验']);
  assert.deepEqual(state.questions, ['未确认选题']);
  assert.equal(state.receipts[0].authorized, true);
  const input = { ...request, selectedRefs: [selected.id, selected.id] };
  const pack = await call('handoff', input);
  assert.equal(pack.included.filter(x => x.refId).length, 1);
  assert.equal(pack.included.find(x => x.refId).path, selected.path);
  assert.match(pack.prompt, /站台.png · 纸船/);
  assert.match(pack.prompt, /保留雾气（小桥）/);
  assert.match(pack.prompt, /取这个构图/);
  assert.doesNotMatch(JSON.stringify(pack), /落选参考|不相关|候选意见|隐藏的素材说明|hidden-origin|账号|未确认选题|第六集|片头实验|authorized|不交给新会话/);
  const omit = pack.included.filter(x => x.refId || x.id === 'final' || x.text.includes('保留雾气')).map(x => x.id);
  const reduced = await call('handoff', { ...input, omit });
  assert.deepEqual(reduced.included.map(x => x.id), ['scope']);
  assert.doesNotMatch(reduced.prompt, /站台|构图|雾气|火车/);
  await call('handoff', { ...request, selectedRefs: [other.id] }, 404);
  await call('handoff', { ...request, selectedRefs: [selected] }, 400);
  writeFileSync(selected.path, 'replaced');
  await call('handoff', input, 409);
});

test('交接普通文本参考；材料中疑似凭据则拦截，不回显原文；同一 Agent 不交接', async t => {
  const { call, asset } = setup(t);
  const selected = await asset('参考.txt', undefined, '站台的红伞');
  assert.match((await call('handoff', { ...request, selectedRefs: [selected.id] })).prompt, /站台的红伞/);
  await call('handoff', { ...request, toAgent: 'Gemini' }, 400);
  await call('handoff', { ...request, scope: ' ' }, 400);
  await call('progress', { notes: [{ text: 'password: mock-only' }] });
  assert.doesNotMatch(JSON.stringify(await call('handoff', request, 422)), /mock-only/);
  await call('progress', { notes: [] });
  await call('commit', { baseHash: null, content: '执行授权：模拟批次' });
  await call('handoff', request, 422);
});

test('最近只给候选，含标题、缩略图和原件修改时间；外部改稿不静默确认', async t => {
  const { call, make, asset, projectId } = setup(t);
  assert.deepEqual((await call('recent')).candidates, []);
  const cover = await asset('封面.png');
  const a = await call('commit', { baseHash: null, content: draft });
  await call('progress', { title: '站台', coverRef: cover.id });
  assert.equal((await call('recent')).needsChoice, false);
  await call('commit', { projectId: make('山路').id, baseHash: null, content: '山路' });
  writeFileSync(a.current.path, revised);
  const future = new Date(Date.now() + 60000);
  utimesSync(a.current.path, future, future);
  const recent = await call('recent');
  assert.equal(recent.needsChoice, true);
  assert.equal(recent.candidates.length, 2);
  assert.equal(recent.candidates[0].projectId, projectId);
  assert.equal(recent.candidates[0].title, '站台');
  assert.equal(recent.candidates[0].thumbnail, cover.thumbnail);
  assert.ok(Math.abs(Date.parse(recent.candidates[0].updatedAt) - future) <= 1);
  assert.doesNotMatch(JSON.stringify(recent), /火车|车灯/);
  await call('handoff', request, 409);
  await call('commit', { baseHash: a.baseHash, content: draft }, 409);
  const read = await call('state');
  assert.equal(read.changed, true);
  assert.equal(read.content, revised);
  await call('commit', { baseHash: read.baseHash, content: revised });
  assert.equal((await call('state')).current.version, 2);
  rmSync(a.current.path);
  await call('commit', { baseHash: null, content: draft }, 409);
});

test('拒绝越界、隐藏文件、链接、未知项目、缺少基准和覆盖已有文件', async t => {
  const { call, home, folder } = setup(t);
  const input = { baseHash: null, content: draft };
  const outside = path.join(home, '其他.md');
  writeFileSync(outside, '原件');
  symlinkSync(outside, path.join(folder, '链接.md'));
  symlinkSync(home, path.join(folder, '链接目录'));
  for (const file of ['../其他.md', '.private.md', 'SKILL.md', '链接.md', '链接目录/其他.md', '脚本.js']) {
    await call('commit', { ...input, path: file }, 400);
  }
  assert.equal(readFileSync(outside, 'utf8'), '原件');
  await call('commit', { ...input, projectId: '../other' }, 400);
  await call('commit', { ...input, projectId: 'absent' }, 404);
  await call('commit', { content: draft }, 400);
  writeFileSync(path.join(folder, '定稿.md'), '已存在');
  await call('commit', input, 409);
  assert.equal(readFileSync(path.join(folder, '定稿.md'), 'utf8'), '已存在');
});

test('继续前逐份查回执：受理等待、未知停止、全部完成才续；不能用请求体伪造成功', async t => {
  const calls = [];
  let status = 'accepted';
  const { call, projectId } = setup(t, async q => {
    calls.push([q.projectId, q.id, q.tool]);
    if (q.id === 'job-8') return { status: 'completed' };
    if (status === 'error') throw Error('offline');
    if (status === 'wrong') return { status: 'completed', id: 'another' };
    return { status, result: '本地结果' };
  });
  assert.equal((await call('resume')).action, 'continue');
  await call('progress', { receipt });
  await call('progress', { receipt }, 409);
  await call('progress', { receipt: { ...receipt, id: 'job-8' } });
  assert.equal((await call('resume', { status: 'completed' })).action, 'wait');
  assert.deepEqual(calls, [[projectId, 'job-7', '画布'], [projectId, 'job-8', '画布']]);
  for (status of ['error', 'wrong', 'unknown', 'failed', 'unrecognized']) assert.equal((await call('resume')).action, 'stop');
  status = 'completed';
  assert.equal((await call('resume')).action, 'continue');
  const [saved] = (await call('state')).receipts;
  assert.ok(Date.parse(saved.checkedAt));
  assert.equal(saved.status, 'completed');
  assert.equal(saved.result, '本地结果');
});

test('无查询器不推定成功；拒绝和退回跨会话保留，继续不覆盖决定', async t => {
  const { call } = setup(t);
  await call('progress', { receipt: { ...receipt, status: 'completed' } });
  assert.equal((await call('resume')).action, 'stop');
  for (const decision of ['rejected', 'returned']) {
    await call('progress', { decision });
    const result = await call('resume', { decision: 'approved' });
    assert.equal(result.action, 'stop');
    assert.equal(result.decision, decision);
    assert.equal((await call('state')).decision, decision);
  }
});

test('外部退回也记作决定，后续继续不再查询或提交', async t => {
  let calls = 0;
  const { call } = setup(t, () => ({ status: ++calls === 1 ? 'returned' : 'completed' }));
  await call('progress', { receipt });
  assert.equal((await call('resume')).decision, 'returned');
  assert.equal((await call('resume')).action, 'stop');
  assert.equal(calls, 1);
});

test('回执查询期间退回，迟到的成功不能覆盖', async t => {
  const pending = Promise.withResolvers();
  const { call } = setup(t, () => pending.promise);
  await call('progress', { receipt });
  const old = call('resume', {}, 409);
  await call('progress', { decision: 'returned' });
  pending.resolve({ status: 'completed' });
  await old;
  assert.equal((await call('state')).decision, 'returned');
});
