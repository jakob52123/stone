import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import { createWorkbench } from '../src/workbench.mjs';
import { routes, start } from '../src/wb-bots.mjs';
import { routes as skills } from '../src/wb-skills.mjs';

// Capture markup written by the real module, composer and picker without a webview.
// The transcript stays offscreen; layout, focus and native input are browser checks.
class Surface extends EventTarget {
  dataset = {};
  style = {};
  children = [];
  classList = { add() {}, toggle() {} };
  toggleAttribute() {}
  innerHTML = '';
  insertAdjacentHTML(_, html) { this.innerHTML += html; }
  setAttribute() {}
  removeAttribute() {}
  replaceChildren(...nodes) { this.children = nodes; }
  prepend() {}
  contains(node) { return node === this || this.children.includes(node); }
  closest(selector) { return selector === 'button' ? this : null; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  focus() { document.activeElement = this; }
  getBoundingClientRect() { return { top: 500, right: 800 }; }
  showPopover() {}
  remove() {}
}
class Observer { observe() {} disconnect() {} }
Object.assign(globalThis, { window: new EventTarget(), document: new Surface(), location: { hash: '' },
  MutationObserver: Observer, IntersectionObserver: Observer, ResizeObserver: Observer,
  innerWidth: 1000, innerHeight: 800, cancelAnimationFrame() {} });
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem() { return null; }, setItem() {}, removeItem() {},
} });
const { mount } = await import('../app/workbench/mod-bots.js');

async function fixture(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'bot04-'))), stub = join(home, 'agent.mjs');
  writeFileSync(stub, readFileSync(new URL('fixtures/bot02/agent.mjs', import.meta.url)), { mode: 0o700 });
  const wb = createWorkbench(home, false, { claude: stub, codex: stub });
  const clock = start({ home, workbench: wb, now: () => Date.parse('2026-12-15T08:59:00+08:00') });
  t.after(async () => { await clock.stop(); await wb.close(); rmSync(home, { recursive: true, force: true }); });
  await clock.ready;
  const endpoints = [...routes({ home }), ...skills({ home })];
  async function api(method, path, data) {
    const url = new URL(path, 'http://localhost');
    const route = endpoints.find(r => r.path === url.pathname && r.method === method);
    const result = await route.handle(null, url, data);
    assert.equal(result.status, 200, result.json.error);
    return result.json;
  }
  const post = (kind, data) => api('POST', '/api/wb/bots/' + kind, { botId: 'topic', ...data });
  const thread = () => api('GET', '/api/wb/bots/thread?botId=topic');
  const dir = join(home, 'workbench/bots/topic');
  const call = () => JSON.parse(readFileSync(join(dir, 'calls.jsonl'), 'utf8').trim());
  return { wb, api, post, thread, dir, call };
}
async function until(fn) {
  for (let i = 0; i < 250; i++) { if (await fn()) return; await wait(20); }
  assert.fail('等待 Bot 超时');
}

async function render(t, f) {
  const root = new Surface(), view = new Surface(), dock = new Surface(), pane = new Surface();
  const head = new Surface(), feed = new Surface(), input = new Surface(), trigger = new Surface();
  const floating = new Surface(), send = new Surface();
  const surfaces = { '.botView': view, '.botHead': head, '.botFeed': feed, '.dock': dock,
    '.prompt': input, '.picker': trigger, '.send': send, '.botLane': new Surface(),
    '.botFailure': new Surface(), '.files': new Surface(), '.compose': new Surface(),
    '.composerQueue': new Surface(), '.composerError': new Surface(), '.draftWarning': new Surface() };
  const find = s => surfaces[s] || null;
  document.createElement = () => Object.assign(new Surface(), { querySelector: find });
  document.querySelector = s => s === '#floating' ? floating : s === '[data-testid=agent-menu]' ? floating.menu : null;
  floating.append = node => {
    floating.menu = node;
    node.body = new Surface();
    node.models = new Surface();
    node.querySelector = selector => selector === '.pkBody' ? node.body : new Surface();
    node.body.querySelector = selector => selector === '[role=listbox]' ? node.models :
      selector.startsWith('[data-row') ? null : new Surface();
  };
  view.querySelector = dock.querySelector = find;
  dock.children = [input, trigger, send];
  feed.parentElement = pane;
  feed.firstElementChild = feed.lastElementChild = new Surface();
  feed.closest = () => pane;
  input.ownerDocument = document;
  input.closest = () => surfaces['.compose'];
  trigger.closest = s => s === '[data-pane]' ? pane : s === 'button' ? trigger : null;
  function click() {
    const event = new Event('click');
    Object.defineProperty(event, 'target', { value: trigger });
    view.dispatchEvent(event);
  }
  trigger.click = click;
  const dispose = await mount(root, { api: f.api, toast: assert.fail, botAgents: () => f.wb.state().agents,
    botChoices: () => f.wb.state().choices });
  t.after(dispose);
  await until(() => trigger.innerHTML);
  return { root, head, feed, input, dock, trigger, floating, click };
}

test('Bot 对话仅挂一个两行 composer，标题栏无选择器', async t => {
  const { root, head, feed, dock } = await render(t, await fixture(t));
  const html = root.children[0].innerHTML;
  const header = html.match(/<header class="row botHead">([\s\S]*?)<\/header>/)[1] + head.innerHTML;
  assert.match(header, /选题 Bot/);
  assert.doesNotMatch(header, /<select|agent-picker|botModel/);
  const rendered = html + feed.innerHTML + dock.innerHTML;
  assert.equal(rendered.match(/<textarea\b/g)?.length, 1);
  for (const id of ['composer', 'composer-input', 'agent-picker', 'send']) {
    assert.equal(rendered.split(`data-testid="${id}"`).length - 1, 1, id);
  }
  assert.match(dock.innerHTML, /<textarea[^>]+rows="2"[^>]+placeholder="消息"/);
  assert.match(dock.innerHTML, /class="workspace row".*选题 Bot/);
});

test('输入框打开菜单切换 Codex，下一次 Enter 由 BOT-02 的 Codex CLI 夹具收到', async t => {
  const f = await fixture(t);
  const { input, dock, trigger, floating, click } = await render(t, f);
  assert.match(trigger.innerHTML, /Claude Code/);
  trigger.dataset.do = dock.innerHTML.match(/data-testid="agent-picker"[^>]+data-do="([^"]+)"/)[1];
  click();
  await until(() => floating.menu?.onclick);
  const menu = floating.menu;
  const agent = menu.body.innerHTML.match(/data-agent="(codex)"[^>]*>/)[1];
  assert.match(menu.body.innerHTML, /Pi 未安装[^>]+data-agent="pi" disabled/);
  await menu.onclick({ target: { closest: () => ({ dataset: { agent } }) } });
  assert.equal(floating.menu, menu); // Orca keeps the search and rail mounted.
  assert.match(trigger.innerHTML, /Codex/);
  assert.match(menu.models.innerHTML, /data-model="gpt-5\.4"/);
  assert.match(menu.body.innerHTML, /data-effort-stop="high"/);
  assert.match(menu.body.innerHTML, /role="status"[^<]*Codex/);
  assert.equal((await f.thread()).agent, 'claude'); // Cancelable up to send.
  input.value = '拍什么？';
  input.dispatchEvent(new Event('input'));
  const enter = new Event('keydown', { cancelable: true });
  Object.defineProperties(enter, { target: { value: input }, key: { value: 'Enter' } });
  dock.dispatchEvent(enter);
  assert.ok(enter.defaultPrevented);
  await until(async () => (await f.thread()).messages.at(-1)?.text === 'OK');
  assert.equal(f.call().agent, 'codex');
  assert.match(f.call().input, /拍什么？/);
  assert.deepEqual(f.wb.state().sessions, []);
});

test('Bot 附件随草稿保存、发送后清空；@ 限本工作区，技能内容不触发改计划', async t => {
  const f = await fixture(t), file = join(f.dir, '选题.md');
  writeFileSync(file, '石桥');
  const skill = join(f.dir, 'SKILL.md');
  writeFileSync(skill, '---\nname: 镜头\n---\n每天 8 点检查机位');
  const registered = await f.api('POST', '/api/wb/skills/register', { path: skill });
  await f.post('draft', { text: '开场', files: [file] });
  assert.deepEqual((await f.thread()).draftFiles, [file]);
  assert.deepEqual((await f.post('files', { q: '选题' })).files, ['选题.md']);
  assert.deepEqual((await f.post('files', { botId: 'retro', q: '选题' })).files, []);
  assert.deepEqual((await f.post('files', { q: 'thread' })).files, []);
  await f.post('send', { text: '开场', files: [file], skillIds: [registered.skill.id] });
  await until(async () => !(await f.thread()).running);
  const s = await f.thread();
  assert.deepEqual(s.draftFiles, []);
  assert.equal(s.draft, '');
  assert.equal(s.messages.at(-1).text, 'OK');
  assert.match(f.call().input, /每天 8 点检查机位/);
  assert.ok(f.call().input.includes(file));
});
