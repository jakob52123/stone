import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fromEvent, routes } from '../src/wb-usage.mjs';
import { decoder } from '../src/workbench-agents.mjs';
import { updates } from '../src/wb-acp-events.mjs';
import { readout, ring } from '../app/workbench/mod-usage.js';

const fixtures = JSON.parse(await readFile(new URL('./fixtures/wb-usage/events.json', import.meta.url)));
const fold = agent => fixtures[agent].reduce((prev, e) => fromEvent(agent, e, prev), undefined);
const unknown = { known: false };
const usage = data => ({ type: 'usage', usage: data });
const sample = usage({ used: 50, size: 100 });

for (const [agent, usedTokens, windowTokens, percentage] of [
  ['claude', 18000, 200000, 9], ['codex', 90000, 100000, 90],
  ['pi', 16000, 128000, 12.5], ['acp', 25000, 100000, 25],
]) {
  test(`${agent}: latest context, not cumulative billing`, () => {
    assert.deepEqual(fold(agent), { known: true, usedTokens, windowTokens, percentage,
      estimated: agent !== 'acp', rows: [] });
  });
}

test('Claude: one-turn result, stream input, deferred window and subagent isolation', () => {
  const result = { type: 'result', usage: { input_tokens: 100, cache_read_input_tokens: 25,
    cache_creation_input_tokens: 15, output_tokens: 30 }, modelUsage: { a: { contextWindow: 1000 } } };
  assert.equal(fromEvent('claude', result).usedTokens, 140);
  assert.deepEqual(fromEvent('claude', { ...result, num_turns: 3 }), unknown);
  const init = fromEvent('claude', { type: 'system', subtype: 'init', model: 'writer', contextWindow: 100000 });
  const stream = fromEvent('claude', fixtures.claude[1], init);
  assert.equal(stream.percentage, 7);
  assert.equal(fromEvent('claude', { ...fixtures.claude[2], parent_tool_use_id: 'other' }, stream), stream);
  assert.deepEqual(fromEvent('claude', fixtures.claude[2]), unknown);
  assert.equal(fromEvent('claude', { context_window: { used_percentage: 35 } }).percentage, 35);
});

test('Codex: last only, cached and reasoning tokens are subsets', () => {
  const e = { type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 10,
    output_tokens: 20, reasoning_output_tokens: 4, model_context_window: 300 } };
  assert.equal(fromEvent('codex', e).percentage, 40);
  const billed = { type: 'turn.completed', usage: { input_tokens: 650000 } };
  assert.deepEqual(fromEvent('codex', billed, fold('codex')), fold('codex'));
  assert.deepEqual(fromEvent('codex', { type: 'token_count', info: {
    total_token_usage: { total_tokens: 42 }, model_context_window: 100 } }), unknown);
  assert.equal(fromEvent('codex', { method: 'thread/tokenUsage/updated', params: { tokenUsage: {
    last: { totalTokens: 10 }, total: { totalTokens: 2000 }, modelContextWindow: 100 } } }).percentage, 10);
});

test('Pi: disjoint cache fields when no total; ACP: normalized update beats prompt billing', () => {
  const pi = usage({ input: 4, cacheRead: 3, cacheWrite: 2, output: 1, contextWindow: 100 });
  assert.equal(fromEvent('pi', pi).usedTokens, 10);
  const partial = { type: 'message_update', message: { role: 'assistant', usage: { totalTokens: 0 } } };
  assert.deepEqual(fromEvent('pi', partial, fold('pi')), fold('pi'));
  let prev;
  const acp = updates(e => { prev = fromEvent('pi', e, prev); });
  acp.update(fixtures.acp[0].params.update);
  acp.usage({ totalTokens: 65000 });
  assert.deepEqual(prev, fold('acp'));
});

test('missing window, bad data, account quota and non-usage events never imply 0%', () => {
  for (const e of [null, {}, { type: 'quota', remaining: 80 }, usage({ used: 1 }),
    usage({ percentage: NaN }), usage({ percentage: -1 }), usage({ percentage: null }),
    usage({ used: -3, size: 100 }), usage({ used: 4, size: 0 }), usage({ totalTokens: 30 }),
    usage({ size: 100, used: null }), usage({ size: 100, input: -1, cacheRead: 7 })]) {
    const data = fromEvent('pi', e);
    assert.deepEqual(data, unknown);
    assert.equal(readout(data), null);
  }
  assert.equal(readout(fromEvent('pi', usage({ percentage: 0 }))).value, '0%');
});

test('agent/model switches, compaction, restart and new session invalidate until a fresh reading', () => {
  const prev = Object.freeze(fold('pi'));
  assert.deepEqual(fromEvent('codex', { type: 'text' }, prev), unknown);
  for (const e of [
    { type: 'model', name: 'different' }, { type: 'model_change' }, { type: 'agent_changed' },
    { type: 'system', subtype: 'compact_boundary' }, { type: 'compact' }, { type: 'auto_compaction_end' },
    { type: 'event_msg', payload: { type: 'context_compacted' } }, { type: 'item.completed', item: { type: 'context_compaction' } },
    { type: 'thread.started' }, { type: 'session' }, { type: 'session.reopened' }, { type: 'reopen' },
    { type: 'system', subtype: 'init' }, { method: 'session/load' },
  ]) {
    const cleared = fromEvent('pi', e, prev);
    assert.deepEqual(cleared, unknown, JSON.stringify(e));
    assert.deepEqual(fromEvent('pi', { type: 'text' }, cleared), unknown);
    assert.equal(fromEvent('pi', sample, cleared).percentage, 50);
  }
  assert.deepEqual(fromEvent('pi', { type: 'model', name: 'draft' }, prev), prev);
  assert.deepEqual(fromEvent('pi', { type: 'complete' }, prev), prev);
  assert.equal(prev.percentage, 12.5);
});

test('provider rows only: largest first, deferred tokens never affect totals; percent only has no counts', () => {
  const data = fromEvent('acp', usage({ used: 12000, size: 100000, categories: [
    { name: '系统', tokens: 2000 }, { name: '空', tokens: 0 }, { name: '对话', tokens: 10000 },
    { name: '工具', tokens: 999960, deferred: true },
  ] }));
  const view = readout(data);
  assert.equal(view.value, '12k/100k · 12%');
  assert.deepEqual(view.counted.map(r => r.percentage), [10, 2]);
  assert.deepEqual(view.deferred, [{ name: '工具', tokens: 999960, deferred: true }]);
  const partial = fromEvent('acp', usage({ percentage: 37 }), data);
  assert.equal(readout(partial).value, '37%');
  assert.deepEqual(partial.rows, []);
  assert.equal(partial.usedTokens, null);
});

test('red threshold is inclusive and evaluated before rounding; clamp fill only', () => {
  const view = percentage => readout(fromEvent('pi', usage({ percentage })));
  assert.equal(view(89.999).level, 'normal');
  assert.equal(view(90).level, 'high');
  assert.equal(view(102).filled, 100);
  assert.equal(view(102).value, '102%');
  assert.match(readout(fold('pi')).label, /估算/);
});

test('a replaced or destroyed slot ignores late reads and unknown renders nothing', async () => {
  const slot = { replaceChildren() { this.empty = true; } };
  const late = Promise.withResolvers();
  ring(slot, late.promise);
  ring(slot, unknown);
  late.resolve(fold('claude'));
  await late.promise;
  assert.equal(slot.empty, true);
  ring(slot, Promise.resolve(fold('pi'))).destroy();
  await Promise.resolve();
});

test('ring hover timers, click, focus preservation, dismissal and cleanup', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const doc = new EventTarget();
  const body = { append(node) { this.card = node; } };
  const make = () => ({
    dataset: {}, style: {}, isConnected: true, offsetWidth: 28, offsetHeight: 28,
    setAttribute(k, v) { this[k] = v; }, contains(node) { return node === this; },
    getBoundingClientRect() { return { right: 454, top: 300 }; },
    remove() { this.isConnected = false; if (this === body.card) delete body.card; },
    querySelector() { return { style: {} }; },
  });
  const globals = { window: new EventTarget(), document: Object.assign(doc, { body, createElement: make }),
    innerWidth: 1024, MutationObserver: class { observe() {} disconnect() {} } };
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    t.after(() => { if (original) Object.defineProperty(globalThis, key, original); else delete globalThis[key]; });
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const slot = { replaceChildren() {}, append(button) { this.button = button; } };
  const handle = ring(slot, fromEvent('pi', usage({ percentage: 90 })));
  const b = slot.button, mouse = { pointerType: 'mouse' };
  const escape = () => doc.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
  const tick = ms => t.mock.timers.tick(ms);
  assert.equal(b.dataset.level, 'high');
  assert.match(b.innerHTML, /width="16" height="16"/);
  b.onpointerenter({ pointerType: 'touch' }); tick(200);
  assert.equal(body.card, undefined);
  b.onpointerenter(mouse); tick(149);
  assert.equal(body.card, undefined);
  escape(); tick(1);
  assert.equal(body.card, undefined);
  b.onpointerenter(mouse); tick(150);
  const card = body.card;
  assert.equal(card.dataset.testid, 'context-card');
  assert.equal(card.style.top, '264px');
  assert.equal(b['aria-expanded'], 'true');
  for (const el of [b, card]) {
    const down = new Event('mousedown', { cancelable: true });
    el.onmousedown(down);
    assert.ok(down.defaultPrevented);
  }
  b.onclick(new Event('click'));
  assert.equal(body.card, card);
  b.onpointerleave(mouse); tick(99);
  card.onpointerenter(mouse); tick(100);
  assert.equal(body.card, card);
  card.onpointerleave(mouse); tick(100);
  assert.equal(body.card, undefined);
  b.onclick(new Event('click')); escape();
  assert.equal(body.card, undefined);
  b.onclick(new Event('click')); doc.dispatchEvent(new Event('pointerdown'));
  assert.equal(body.card, undefined);
  b.onpointerenter(mouse); handle.destroy(); tick(300);
  assert.equal(body.card, undefined);
});

test('GET reads only current workbench snapshot; no resurrection, path traversal or file disclosure', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'wb-usage-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const dir = path.join(home, 'workbench', 'sessions');
  await mkdir(dir, { recursive: true });
  const id = '11111111-1111-4111-8111-111111111111', file = path.join(dir, id + '.json');
  const [route] = routes({ home });
  assert.equal(route.method, 'GET');
  assert.equal(route.path, '/api/wb/usage/session');
  const get = (key = id) => route.handle(null, new URL(`http://localhost${route.path}?id=${key}`));
  assert.equal((await get('../projects')).status, 400);
  assert.equal((await get()).status, 404);
  const m = { role: 'assistant', agent: 'pi', text: 'private' };
  decoder('pi', e => { if (e.type === 'usage') m.usage = e.usage; })(fixtures.pi[2]);
  const session = { id, agent: 'pi', messages: [m], model: 'draft' };
  const check = async (override, expected) => {
    await writeFile(file, JSON.stringify({ ...session, ...override }));
    const res = await get();
    assert.deepEqual(JSON.parse(JSON.stringify(res)), { status: 200, json: expected });
  };
  await check({}, unknown);
  await check({ contextWindow: 128000 }, fold('pi'));
  m.usage = { used: 25000, size: 100000 };
  await check({}, fold('acp'));
  await check({ agent: 'codex' }, unknown);
  await check({ messages: [m, { role: 'assistant', agent: 'pi', assembly: 'new' }] }, unknown);
  await check({ messages: [{ ...m, model: 'old' }] }, unknown);
  await check({ messages: [{ ...m, contextUsage: unknown }] }, unknown);
  await check({ messages: [{ ...m, contextUsage: fold('pi') }] }, fold('pi'));
  await writeFile(file, '{');
  assert.equal((await get()).status, 500);
  await rm(file);
  await symlink(path.join(home, 'private'), file);
  assert.equal((await get()).status, 404);
});
