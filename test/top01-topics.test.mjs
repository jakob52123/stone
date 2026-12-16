import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { routes } from '../src/wb-topics.mjs';
import { routes as bots, start } from '../src/wb-bots.mjs';
import { createWorkbench } from '../src/workbench.mjs';
import { startServer } from '../src/server.mjs';

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'top01-'));
  const file = name => join(home, 'workbench', name);
  const seed = (name, data) => writeFileSync(file(name), JSON.stringify(data));
  const bench = createWorkbench(home, true);
  const api = [...routes({ home, workbench: bench }), ...bots({ home })];
  let service;
  t.after(async () => {
    await service?.stop();
    await bench.close();
    rmSync(home, { recursive: true, force: true });
  });
  async function call(name, data = {}, expected = 200) {
    const route = api.find(r => r.path === '/api/wb/' + (name.includes('/') ? name : 'topics/' + name));
    const url = new URL(route.path, 'http://localhost');
    if (route.method === 'GET') url.search = new URLSearchParams(data);
    const result = await route.handle(null, url, data);
    assert.equal(result.status, expected, `${name}: ${result.json.error || result.status}`);
    return result.json;
  }
  const bot = async runAgent => {
    let ms = Date.parse('2026-12-16T08:59:00+08:00');
    service = start({ home, workbench: bench, now: () => ms, runAgent });
    await service.ready;
    ms += 60000;
    await service.tick();
  };
  return { home, seed, file, call, bench, bot };
}
const link = 'https://example.invalid/rain?a=1&b=2';
const tagged = { id: 'photo', name: '石桥', description: '怎样拍到完整倒影？', tags: ['选题池'],
  origins: [{ author: '摄影者甲', source: link }], status: '已保存原件' };

test('链接并发去重，想法保留原文，编辑不丢来源', async t => {
  const { call } = fixture(t);
  const [a, b] = await Promise.all([call('add', { text: link }), call('add', { text: link })]);
  assert.equal(a.source, '链接'); assert.equal(a.url, link); assert.deepEqual(a, b);
  const text = '一段原话'.repeat(100);
  const idea = await call('add', { text });
  assert.equal(idea.source, '想法'); assert.ok(idea.title.length < text.length);
  const fields = { id: idea.id, title: '为什么？', why: '有反差', assets: [{ title: '原片' }], gaps: '收音' };
  await call('update', { ...fields, status: '已发' });
  const edited = await call('get', { id: idea.id });
  assert.deepEqual(edited, { ...idea, ...fields, updatedAt: edited.updatedAt });
  assert.equal((await call('list')).topics.length, 2);
  await call('add', { text: '  ' }, 400);
  await call('get', { id: 'missing' }, 404);
});

test('按素材 ID 和链接导入，保留署名及原素材，重复启动不复活不做项', async t => {
  const { home, seed, call, file } = fixture(t);
  const rows = [tagged, { ...tagged, id: 'two' }, { ...tagged, id: 'local', origins: [] }, { ...tagged, id: 'other', tags: [] }];
  seed('assets.json', rows);
  writeFileSync(join(home, 'app-demo.json'), '{}');
  const server = await startServer({ home, port: 0 });
  try {
    const { topics } = await call('list');
    assert.equal(topics.length, 2);
    const found = topics.find(x => x.url === link);
    assert.match(found.assets[0].title, /摄影者甲/);
    assert.equal(found.assets.length, 2);
    await call('drop', { id: found.id, reason: '没机位' });
    assert.deepEqual(await call('import-tagged'), { imported: 0 });
    assert.equal((await call('add', { text: link })).status, '不做');
    assert.deepEqual(JSON.parse(readFileSync(file('assets.json'))), rows);
  } finally { await server.close(); }
  const restarted = await startServer({ home, port: 0 });
  try {
    const { topics } = await call('list');
    assert.equal(topics.length, 2);
    assert.equal(topics.at(-1).status, '不做');
  } finally { await restarted.close(); }
});

test('开做在指定项目只开一个新会话，第一条就是原文、链接和五行骨架要求', async t => {
  const { bench, home, seed, call } = fixture(t);
  const path = join(home, 'project'); mkdirSync(path);
  const project = bench.post('projects', { path });
  seed('assets.json', [tagged]);
  assert.equal((await call('import-tagged')).imported, 1);
  const { id } = (await call('list')).topics[0];
  await call('update', { id, title: '哪里最适合拍倒影？' });
  await call('start', { id, projectId: 'unknown' }, 404);
  assert.equal((await call('get', { id })).status, '待定');
  const [a, b] = await Promise.all([1, 2].map(() => call('start', { id, projectId: project.id })));
  assert.equal(a.sessionId, b.sessionId);
  const { sessions } = bench.state();
  assert.equal(sessions.length, 1);
  const [session] = sessions;
  assert.equal(a.status, '在做'); assert.equal(a.projectId, project.id);
  assert.equal(session.id, a.sessionId); assert.equal(session.project, project.id);
  assert.equal(session.messages[0].role, 'user');
  for (const part of [tagged.description, link, '先问我的观点，再写五行骨架']) assert.ok(session.messages[0].text.includes(part));
  for (let i = 0; i < 100 && session.running; i++) await wait(50);
  assert.equal((await call('get', { id })).sessionId, session.id);
});

test('不做原因进入排除清单，待定进入证据，Bot 即使重复推荐也被过滤，直接采纳无需项目', async t => {
  const { bot, call, seed, file } = fixture(t);
  seed('assets.json', [tagged]);
  await call('import-tagged');
  const { id } = (await call('list')).topics[0];
  await call('drop', { id, reason: '  ' }, 400);
  const reason = '已拍过同一构图';
  await call('drop', { id, reason });
  assert.equal((await call('get', { id })).reason, reason);
  await call('start', { id, projectId: 'any' }, 409);
  const pending = await call('add', { text: '雨声能让人听出季节吗？' });
  const item = { title: '春雨和秋雨听起来一样吗？', evidence: '同机位的两次录音', missing: '同期画面', assets: [{ ref: 'photo' }] };
  let prompt;
  await bot(async input => {
    prompt = input;
    return JSON.stringify({ items: [{ ...item, title: tagged.description.replace('？', '?') }, item] });
  });
  const { evidence, dropped } = JSON.parse(prompt.split('\n').at(-1));
  assert.match(prompt, /不做/); assert.equal(dropped[0].title, tagged.description); assert.equal(dropped[0].reason, reason);
  assert.deepEqual(evidence.map(e => e.title), [pending.title]);
  const period = { botId: 'topic', period: '2026-12-16' };
  const d = await call('bots/delivery', period);
  assert.deepEqual(d.items.map(i => i.title), [item.title]);
  const choose = { ...period, itemId: d.items[0].id };
  const { adopted } = await call('bots/adopt', choose);
  assert.equal(adopted.projectId, undefined);
  const row = await call('get', { id: adopted.topicId });
  assert.equal(row.source, 'Bot'); assert.equal(row.why, item.evidence); assert.equal(row.gaps, item.missing);
  assert.deepEqual(row.assets, [{ ref: 'photo', title: '石桥 · 摄影者甲' }]);
  assert.equal(row.status, '待定'); assert.ok(!existsSync(file('projects')));
  await call('bots/adopt', choose, 409);
  const { topics } = await call('list');
  assert.equal(topics.length, 3); assert.equal(topics.at(-1).id, id);
});

test('CLI topic add/list 和工作台共享同一份数据，不启动发布链路', async t => {
  const { call, home } = fixture(t);
  const cli = (...args) => JSON.parse(execFileSync(process.execPath,
    [fileURLToPath(new URL('../bin/autopub.mjs', import.meta.url)), 'topic', ...args],
    { env: { ...process.env, AUTOPUB_HOME: home }, encoding: 'utf8', timeout: 10000 }));
  const row = cli('add', link);
  assert.deepEqual(await call('add', { text: link }), row);
  assert.deepEqual(cli('list'), [row]);
  assert.ok(!existsSync(join(home, 'data/jobs')));
});
