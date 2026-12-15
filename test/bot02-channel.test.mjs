import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, realpathSync, readFileSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { createWorkbench } from '../src/workbench.mjs';
import { routes, start } from '../src/wb-bots.mjs';

async function until(get) {
  for (let i = 0; i < 600; i++) {
    const value = await get();
    if (value) return value;
    await wait(20);
  }
  assert.fail('等待 Bot 超时');
}
async function fixture(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'bot02-'))), dir = join(home, 'workbench/bots/topic');
  const stub = join(home, 'agent.mjs');
  writeFileSync(stub, readFileSync(new URL('fixtures/bot02/agent.mjs', import.meta.url)), { mode: 0o700 });
  const bins = { claude: stub, codex: stub, pi: stub, gemini: process.execPath };
  let wb, service, ms = Date.parse('2026-12-15T08:59:00+08:00');
  const events = [];
  async function boot() {
    wb = createWorkbench(home, false, bins);
    const output = Object.assign(new EventEmitter(), { writeHead() {}, end() { this.emit('close'); },
      write(frame) { if (frame.startsWith('data: ')) events.push(JSON.parse(frame.slice(6))); } });
    wb.listen(output);
    service = start({ home, workbench: wb, now: () => ms, patrol: async () => ({ recent: ['短片'] }) });
    await service.ready;
  }
  async function close() { await Promise.all([service.stop(), wb.close()]); }
  await boot();
  t.after(async () => { await close(); rmSync(home, { recursive: true, force: true }); });
  const api = routes({ home });
  async function call(kind, body = {}, status = 200) {
    const route = api.find(r => r.path.endsWith('/' + kind));
    const data = { botId: 'topic', ...body }, url = new URL('http://localhost/' + kind);
    if (route.method === 'GET') url.search = new URLSearchParams(data);
    const result = await route.handle(null, url, data);
    assert.equal(result.status, status, result.json.error);
    return result.json;
  }
  const thread = (botId = 'topic') => call('thread', { botId });
  const idle = botId => until(async () => { const s = await thread(botId); return !s.running && s; });
  async function ask(text, body) {
    await call('send', { text, ...body });
    const m = (await idle(body?.botId)).messages.at(-1);
    assert.ok(!m.error, m.error);
    return m;
  }
  const calls = (bot = 'topic') => readFileSync(join(dir, '..', bot, 'calls.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  return { home, dir, thread, call, ask, idle, calls, events, state: () => wb.state(),
    reboot: async () => { await close(); await boot(); },
    async tick(day) { ms = Date.parse(`2026-12-${day}T09:00:00+08:00`); await service.tick(); } };
}

for (const agent of ['claude', 'codex', 'pi']) test(`Bot ${agent}: native argv, SSE, restart and resume; no project or ACP`, async t => {
  const f = await fixture(t);
  assert.equal((await f.thread()).agent, 'claude');
  if (agent !== 'claude') await f.call('agent', { agent });
  const model = { claude: 'opus', codex: 'gpt-5.4', pi: 'claude-sonnet' }[agent];
  await f.call('options', { model, effort: 'high' });
  assert.equal((await f.ask('第一句')).text, 'OK');
  await f.reboot();
  assert.equal((await f.ask('第二句')).text, 'OK');
  const calls = f.calls();
  assert.equal(calls.length, 2);
  const [a, b] = calls;
  assert.equal(a.home, f.home); assert.equal(a.agent, agent); assert.equal(a.resume, null);
  assert.equal(b.resume, a.id); assert.equal(b.agent, agent);
  assert.ok(b.args.includes(model) && b.args.some(x => x.includes('high')));
  if (agent === 'claude') {
    assert.ok(a.args.includes('stream-json') && a.args.includes('bypassPermissions'));
    assert.deepEqual(b.args.slice(-2), ['--resume', a.id]);
  } else if (agent === 'codex') {
    assert.deepEqual(a.args.slice(0, 2), ['exec', '--json']);
    assert.ok(a.args.includes('--dangerously-bypass-approvals-and-sandbox'));
    assert.deepEqual(b.args.slice(0, 2), ['exec', 'resume']); assert.deepEqual(b.args.slice(-2), [a.id, '-']);
  } else {
    assert.deepEqual(a.args.slice(0, 3), ['-p', '--mode', 'json']);
    assert.deepEqual(b.args.slice(-2), ['--session', a.id]);
  }
  assert.ok(!calls.some(c => c.args.some(arg => /acp|workbench-gemini/.test(arg))));
  assert.ok(f.events.some(e => e.botId === 'topic' && e.event?.text === 'O'));
  assert.ok(!f.events.some(e => e.type === 'updated' || e.type === 'event'));
  assert.deepEqual(f.state().projects, []); assert.deepEqual(f.state().sessions, []);
  assert.deepEqual(readdirSync(join(f.home, 'workbench/sessions')), []);
});

test('Gemini uses the workbench ACP worker with session/load, not a native CLI', async t => {
  const f = await fixture(t), original = process.env.PATH;
  const fake = new URL('fixtures/wb-acp/fake-agent.mjs', import.meta.url);
  writeFileSync(join(f.home, 'gemini'), `#!${process.execPath}\nif(process.argv[2]!=='--acp')process.exit(1);import('${fake.href}');`, { mode: 0o700 });
  process.env.PATH = f.home + ':' + original;
  t.after(() => { process.env.PATH = original; });
  await f.call('agent', { agent: 'gemini' });
  assert.equal((await f.ask('第一句')).text, 'OK');
  assert.equal((await f.ask('第二句')).text, 'OK');
  const saved = JSON.parse(readFileSync(join(f.dir, 'thread.json')));
  assert.equal(saved.remote.gemini, 'fixture-session');
  assert.ok(saved.messages.at(-1).parts.some(p => p.kind === 'tool'));
});

test('stop kills the CLI; durable queue can send now after restart', async t => {
  const f = await fixture(t);
  await f.call('send', { text: '等一下' });
  await until(async () => (await f.thread()).messages.at(-1)?.text === 'O');
  const { pid } = f.calls()[0];
  const { qid, queued } = await f.call('send', { text: '接着聊' });
  assert.equal(queued, true);
  await f.call('cancel');
  assert.ok((await f.idle()).messages.at(-1).stopped);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  await f.reboot();
  assert.equal((await f.thread()).queue[0].qid, qid);
  await f.call('queue-now', { qid });
  const s = await f.idle();
  assert.equal(s.messages.at(-2).id, qid); assert.equal(s.messages.at(-1).text, 'OK');
  assert.equal(s.queue.length, 0);
});

test('fresh scheduled runs stay isolated while a reply streams; follow-up is scoped to its issue', async t => {
  const f = await fixture(t);
  writeFileSync(join(f.home, 'workbench/assets.json'), JSON.stringify([{ name: '实拍', tags: ['选题池'] }]));
  await f.call('agent', { agent: 'codex' });
  await f.call('send', { text: '等一下' });
  await until(async () => (await f.thread()).messages.at(-1)?.text === 'O');
  await f.tick(15); await f.tick(16);
  const [chat, first, second] = f.calls();
  for (const delivery of [first, second]) {
    assert.equal(delivery.agent, 'codex'); assert.equal(delivery.resume, null);
    assert.ok(delivery.args.includes('--dangerously-bypass-approvals-and-sandbox'));
    assert.doesNotMatch(delivery.input, /等一下/);
  }
  assert.notEqual(first.id, second.id);
  writeFileSync(join(f.dir, 'continue'), '');
  const s = await f.idle();
  assert.deepEqual(s.messages.map(m => m.role), ['user', 'assistant', 'delivery', 'delivery']);
  assert.equal(s.messages[1].text, 'OK'); assert.equal(s.messages[2].delivery.items[0].title, '2026-12-15 拍什么？');
  assert.equal(JSON.parse(readFileSync(join(f.dir, 'thread.json'))).remote.codex, chat.id);
  await f.ask('这期第一条', { period: '2026-12-15', itemId: 'i1' });
  await f.ask('今天拍什么');
  const [, , , prior, current] = f.calls();
  assert.equal(prior.resume, null); assert.equal(current.resume, null);
  assert.match(prior.input, /追问候选 i1/); assert.doesNotMatch(prior.input, /2026-12-16 拍什么/);
  assert.match(current.input, /2026-12-16 拍什么/); assert.doesNotMatch(current.input, /这期第一条|2026-12-15 拍什么/);
  assert.deepEqual(f.state().sessions, []);
});

test('switch back to the saved agent, stale resume retries once with a visible digest', async t => {
  const f = await fixture(t);
  await f.ask('石桥'); await f.call('agent', { agent: 'pi' }); await f.ask('晨雾');
  await f.call('agent', { agent: 'claude' });
  const reply = await f.ask('失效');
  const [first, pi, bad, fresh] = f.calls();
  assert.equal(bad.resume, first.id); assert.match(pi.input, /石桥/); assert.match(bad.input, /晨雾/);
  assert.equal(fresh.resume, null); assert.match(fresh.input, /最近对话摘要.*石桥.*晨雾/);
  assert.match(reply.assembly, /已带摘要新开/); assert.equal(reply.text, 'OK');
  const { summaries } = await f.call('list'); assert.equal(summaries.topic.unread, reply.id);
  await f.call('seen', { messageId: reply.id }); assert.ok(!(await f.thread()).unread);
  await f.call('agent', { agent: 'pi' });
  assert.match((await f.ask('也失效')).assembly, /已带摘要新开/);
  assert.equal(f.calls()[4].resume, pi.id); assert.equal(f.calls()[5].resume, null);
});

test('plan changes require a current confirmation; patrol gets absolute paths and its own cwd', async t => {
  const f = await fixture(t), plan = () => readFileSync(join(f.dir, 'plan.json'), 'utf8');
  const original = plan(), p = await f.ask('改成每天 8 点');
  assert.equal(p.proposal.after.time, '08:00'); assert.equal(plan(), original);
  await f.call('decision', { messageId: p.id, confirm: false }); assert.equal(plan(), original);
  await f.call('decision', { messageId: p.id, confirm: true }, 409);
  const q = await f.ask('暂停计划'); assert.equal(q.text, ''); assert.equal(plan(), original);
  await f.call('decision', { messageId: q.id, confirm: true }); assert.ok(JSON.parse(plan()).paused);
  await f.ask('进度', { botId: 'patrol' });
  const [patrol] = f.calls('patrol');
  assert.ok(patrol.input.includes(process.execPath) && patrol.input.includes('/bin/autopub.mjs'));
  assert.match(patrol.input, /短片/); assert.doesNotMatch(patrol.input, /暂停计划/);
});
