import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { createWorkbench } from '../src/workbench.mjs';
import { choices } from '../src/workbench-agents.mjs';

// BOT-04's event surface: run actual composer actions and picker handlers without
// a webview. Keep search, list, track and composer as separate focus targets.
class Surface extends EventTarget {
  children = [];
  dataset = {};
  style = {};
  classList = { toggle() {} };
  nodes = new Map();
  querySelector(s) {
    if (s.startsWith('[data-row=') || s === '[aria-selected=true][role=option]') return null;
    if (!this.nodes.has(s)) this.nodes.set(s, new Surface());
    return this.nodes.get(s);
  }
  querySelectorAll() { return []; }
  setAttribute(name, value) { this[name] = String(value); }
  removeAttribute(name) { delete this[name]; }
  toggleAttribute(name, value) { this[name] = value; }
  setPointerCapture() {}
  setSelectionRange() {}
  getBoundingClientRect() { return { left: 0, width: 222, height: 28, top: 440, right: 500 }; }
  showPopover() {}
  focus() { document.activeElement = this; }
  remove() { this.removed = true; }
  closest() { return null; }
  contains() { return true; }
  replaceChildren() {}
}
class Observer { observe() {} disconnect() {} }
const floating = new Surface();
floating.append = node => { floating.menu = node; };
Object.assign(globalThis, {
  MutationObserver: Observer, IntersectionObserver: Observer, ResizeObserver: Observer,
  window: new EventTarget(), location: { hash: '' }, innerWidth: 1024, innerHeight: 768,
  document: Object.assign(new EventTarget(), { createElement: () => new Surface(),
    querySelector: s => s === '#floating' ? floating : null }),
});
for (const name of ['localStorage', 'sessionStorage']) Object.defineProperty(globalThis, name, {
  configurable: true, value: { getItem() { return null; }, setItem() {}, removeItem() {} },
});
const { createComposer } = await import('../app/workbench/composer.js');
const { openAgentLaunch, openSessionPicker, searchSetups, updateTrigger } = await import('../app/workbench/agent-picker.js');
const q = (root, selector) => root.querySelector(selector);
const click = dataset => floating.menu.onclick({ target: { closest: () => ({ dataset }) } });
const key = (target, key) => ({ target, key, preventDefault() {}, stopPropagation() {} });
const pointer = x => ({ clientX: x, pointerId: 1, button: 0, preventDefault() {} });
const read = name => readFileSync(new URL(`../app/workbench/${name}`, import.meta.url), 'utf8');
const store = { choices, agents: ['claude', 'codex', 'pi'] };

function fixture(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'pk01-')));
  const stub = join(home, 'agent.mjs'), path = join(home, 'project');
  mkdirSync(path);
  writeFileSync(stub, readFileSync(new URL('fixtures/bot02/agent.mjs', import.meta.url)), { mode: 0o700 });
  const wb = createWorkbench(home, false, { claude: stub, codex: stub, pi: stub });
  const project = wb.post('projects', { path }).id;
  t.after(async () => { await wb.close(); rmSync(home, { recursive: true, force: true }); });
  return { wb, create: ({ agent }) => wb.post('sessions', { project, agent }), path };
}

test('Orca trigger: 12px agent icon + selected model + compact effort, full tooltip', () => {
  const button = new Surface();
  updateTrigger(button, { agent: 'claude', options: { model: 'opus', effort: 'xhigh' } }, choices);
  assert.match(button.innerHTML, /data-agent-icon="claude"[^>]*><svg[^>]*height="12"[\s\S]*>Opus<.*>XHigh</);
  assert.equal(button.title, 'Opus · Claude Code · Extra high');
  assert.equal(button['aria-label'], 'Opus XHigh, Claude Code');
});

test('switcher: search and rail, one stepped slider, preview/cancel/release and keyboard', async () => {
  const selections = [], trigger = new Surface();
  const close = openSessionPicker(trigger, store, { session: { agent: 'claude' }, save: pick => selections.push(pick) });
  const menu = floating.menu, body = q(menu, '.pkBody'), input = q(menu, 'input'), slider = q(body, '[role=slider]');
  assert.equal(document.activeElement, input);
  assert.match(menu.innerHTML, /<input role="combobox"/);
  assert.match(body.innerHTML, /role="tablist"[\s\S]*data-agent="codex"[\s\S]*data-agent="gemini" disabled/);
  assert.match(body.innerHTML, /role="slider" aria-label="推理强度"/);
  assert.doesNotMatch(body.innerHTML, /role="radio"|<button[^>]*data-effort|composerEffort/);
  assert.equal(slider['data-unplaced'], true);
  slider.onpointerdown(pointer(11));
  slider.onpointermove(pointer(161));
  assert.equal(slider['aria-valuetext'], 'Extra high');
  slider.onpointercancel(pointer(161));
  assert.equal(selections.length, 0);
  slider.onpointerdown(pointer(11));
  slider.onpointermove(pointer(111));
  slider.onpointerup(pointer(111));
  await wait(0);
  assert.equal(selections[0].options.effort, 'high');
  slider.onkeydown(key(slider, 'ArrowRight'));
  await wait(0);
  assert.equal(selections[1].options.effort, 'xhigh');
  await click({ agent: 'codex' });
  assert.match(body.innerHTML, /role="status"[^<]*Codex/);
  await click({ cancel: '' });
  assert.equal(selections.at(-1).agent, 'claude');
  assert.equal(selections.at(-1).options.effort, 'xhigh');
  assert.doesNotMatch(body.innerHTML, /role="status"/);
  menu.onkeydown(key(input, 'Escape'));
  assert.equal(trigger['aria-expanded'], 'false');
  close();
});

test('ACP agent stays disabled until a successful probe and has no invented options', async t => {
  const selections = [];
  let available = false;
  t.mock.method(globalThis, 'fetch', async path => {
    assert.equal(path, '/api/wb/acp/agents');
    return Response.json({ agents: [{ id: 'gemini', available }] });
  });
  for (available of [false, true]) {
    const trigger = new Surface();
    openSessionPicker(trigger, { choices, agents: ['claude', 'gemini'] }, {
      session: { agent: 'claude' }, save: pick => selections.push(pick),
    });
    const body = q(floating.menu, '.pkBody');
    assert.match(body.innerHTML, /data-agent="gemini" disabled/);
    await wait(0);
    assert.equal(q(body, '[data-agent=gemini]').disabled, !available);
    await click({ agent: 'gemini' });
    assert.equal(selections.length, Number(available));
    if (available) assert.match(body.innerHTML, /role="slider"[^>]+aria-disabled="true"/);
    trigger.dispatchEvent(new Event('click'));
    assert.ok(floating.menu.removed);
  }
});

test('cross-agent search: named agent first; model, effort and provider matches', () => {
  assert.deepEqual(searchSetups(store.agents, choices, 'codex')[0], { agent: 'codex' });
  assert.deepEqual(searchSetups(store.agents, choices, 'opus').map(r => r.agent), ['claude', 'pi']);
  const [row] = searchSetups(store.agents, choices, 'codex gpt 5.4 extra-high');
  assert.deepEqual([row.agent, row.model.id, row.effort], ['codex', 'gpt-5.4', 'xhigh']);
  assert.deepEqual(searchSetups(['claude'], choices, 'gpt'), []);
});

test('project composer: next send changes harness in place and passes the selected CLI flags (BOT-04 fixture)', async t => {
  const { wb, create, path } = fixture(t), s = create({ agent: 'claude' }), id = s.id;
  const dock = new Surface(), picker = q(dock, '.picker'), input = q(dock, '.prompt');
  picker.closest = () => ({ dataset: { pane: id } });
  input.ownerDocument = document;
  const session = () => wb.state().sessions.find(row => row.id === id);
  const composer = createComposer({ store: wb.state(), session, post: (action, data) => wb.post(action, data), say: assert.fail });
  composer.mount(dock, id);
  t.after(() => composer.unmount(id));
  await composer.click('agents', picker);
  const menu = floating.menu, search = q(menu, 'input');
  search.value = 'codex gpt-5.4 high';
  search.oninput();
  assert.match(q(q(menu, '.pkBody'), '[role=listbox]').innerHTML, /data-model="gpt-5.4"/);
  menu.onkeydown(key(search, 'Enter'));
  await wait(0);
  assert.equal(session().agent, 'claude');
  assert.match(picker.innerHTML, /GPT-5.4.*High/);
  input.value = '拍什么？';
  input.dispatchEvent(new Event('input'));
  await composer.click('send', picker);
  for (let i = 0; i < 250 && session().running; i++) await wait(20);
  const call = JSON.parse(readFileSync(join(path, 'calls.jsonl'), 'utf8'));
  assert.equal(call.agent, 'codex');
  assert.ok(call.args.includes('gpt-5.4'));
  assert.ok(call.args.includes('model_reasoning_effort="high"'));
  assert.equal(wb.state().sessions.length, 1);
  assert.equal(session().messages.at(-1).agent, 'codex');
});

test('project + and ⌘N open the launch menu; only confirmation creates a Codex session', async t => {
  const { wb, create } = fixture(t);
  const shell = read('shell.js');
  assert.match(shell, /'新会话 ⌘N', 'new-project'/);
  assert.match(shell, /n: 'new-project'/);
  assert.match(shell, /case 'new-project': return id \? launchProject\(id\) : chooseProject\(true\)/);
  assert.match(shell, /function launchProject[\s\S]*?openAgentLaunch\(trigger, store, options => newSession\(pid, options\)/);
  const trigger = new Surface();
  openAgentLaunch(trigger, store, create, assert.fail);
  const menu = floating.menu;
  await click({ agent: 'codex' });
  assert.match(q(menu, '.pkBody').innerHTML, /role="tablist"[\s\S]*role="listbox"[\s\S]*role="radiogroup"/);
  assert.equal(wb.state().sessions.length, 0);
  menu.onkeydown(key(q(menu, 'input'), 'Escape'));
  assert.equal(wb.state().sessions.length, 0);
  t.mock.method(globalThis, 'fetch', async (path, init) => {
    assert.equal(path, '/api/workbench/options');
    return Response.json(wb.post('options', JSON.parse(init.body)));
  });
  openAgentLaunch(trigger, store, create, assert.fail);
  await click({ agent: 'codex' });
  await click({ row: '1' });
  await click({ level: 'high' });
  assert.equal(wb.state().sessions.length, 0);
  await click({ launch: '' });
  assert.deepEqual(wb.state().sessions.map(s => s.agent), ['codex']);
  assert.deepEqual(wb.state().sessions[0].options, { model: 'gpt-5.4', effort: 'high' });
});

test('old picker implementation and discrete composer styles removed', () => {
  assert.doesNotMatch(read('composer-menus.js') + read('composer.css'), /openPicker|composerModels|composerEffort|composerPicker/);
});
