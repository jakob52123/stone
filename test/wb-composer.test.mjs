import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';

// auth.js registers thumbnail observers on import. No browser storage, media or network.
const memory = new Map();
class Observer { observe() {} }
Object.assign(globalThis, {
  location: { hash: '' }, document: new EventTarget(), window: new EventTarget(),
  MutationObserver: Observer, IntersectionObserver: Observer,
});
for (const name of ['sessionStorage', 'localStorage']) {
  Object.defineProperty(globalThis, name, { configurable: true, value: {
    getItem: key => memory.get(key) ?? null, setItem: (key, value) => memory.set(key, value),
    removeItem: key => memory.delete(key),
  } });
}
const { createComposer, createDraft, recall, upload } = await import('../app/workbench/composer.js');
const { updateTrigger } = await import('../app/workbench/agent-picker.js');

function type(draft, text) { draft.text = text; draft.changed(); }

test('draft journal: 250 ms trailing debounce, no cross-pane writes, failures retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [], warnings = [], store = { drafts: { a: { text: 'old', files: ['/a'] } } };
  const d = createDraft('a', store, async (action, body) => {
    calls.push([action, body]);
    if (calls.length === 1) throw Error('offline');
  }, failed => warnings.push(failed));
  assert.equal(d.text, 'old');
  type(d, 'ab'); t.mock.timers.tick(249);
  type(d, 'abc'); t.mock.timers.tick(249);
  assert.equal(calls.length, 0);
  t.mock.timers.tick(1); await settle();
  assert.deepEqual(calls, [['draft', { id: 'a', text: 'abc', files: ['/a'] }]]);
  assert.deepEqual(warnings, [true]);
  assert.equal(JSON.parse(memory.get('wb.draft.a')).text, 'abc');
  const restored = createDraft('a', store, async () => {}, value => warnings.push(value));
  assert.equal(restored.text, 'abc');
  restored.flush(); await settle();
  assert.deepEqual(warnings, [true, false]);
  assert.equal(memory.has('wb.draft.a'), false);
  assert.equal(store.drafts.a.text, 'abc');
});

test('send waits for old draft; queued success clears files; new edits survive slow send', async () => {
  const gate = Promise.withResolvers(), later = Promise.withResolvers();
  const calls = [], store = {};
  const d = createDraft('b', store, async (action, body) => {
    calls.push([action, body.text, body.files]);
    if (calls.length === 1) await gate.promise;
    if (action === 'send' && body.text === 'second') await later.promise;
    return { queued: true, qid: 'q' };
  }, () => {});
  d.files.push('/b'); type(d, 'old'); d.flush(); type(d, 'first');
  const first = d.send({ skillIds: [] });
  await settle(); assert.equal(calls.length, 1);
  gate.resolve(); assert.equal(await first, true);
  assert.deepEqual(calls, [['draft', 'old', ['/b']], ['send', 'first', ['/b']]]);
  assert.deepEqual(d.files, []); assert.equal(d.text, '');
  assert.equal(store.drafts.b, undefined);
  assert.equal(memory.has('wb.draft.b'), false);
  type(d, 'second'); const second = d.send({});
  type(d, 'third'); later.resolve();
  assert.equal(await second, false); await settle();
  assert.deepEqual(calls.slice(2), [['send', 'second', []], ['draft', 'third', []]]);
  assert.equal(store.drafts.b.text, 'third');
});

test('rejected send does not lose its draft', async () => {
  const store = {};
  const d = createDraft('c', store, async action => { if (action === 'send') throw Error('full'); }, () => {});
  type(d, 'keep'); await assert.rejects(d.send({}), /full/); await settle();
  assert.equal(d.sending, false); assert.equal(d.text, 'keep'); assert.equal(store.drafts.c.text, 'keep');
});

test('pagehide flushes only dirty panes with keepalive; paths are absolute and unique', async t => {
  const writes = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    writes.push([url, init.keepalive, JSON.parse(init.body)]);
    return { ok: true };
  });
  const ctx = { store: {}, session: id => ({ id }), post: assert.fail };
  const composer = createComposer(ctx);
  assert.throws(() => composer.attach('x', ['relative']));
  composer.attach('x', ['/one', { path: '/one' }]); composer.attach('y', [{ path: '/two' }]);
  window.dispatchEvent(new Event('pagehide')); await settle();
  assert.deepEqual(writes, ['x', 'y'].map((id, i) => ['/api/workbench/draft', true, {
    id, text: '', files: [i ? '/two' : '/one'],
  }]));
  window.dispatchEvent(new Event('pagehide')); assert.equal(writes.length, 2);
});

test('recall ignores assistant, folds adjacent repeats and leaves edited text and selections alone', () => {
  const input = { value: '', selectionStart: 0, selectionEnd: 0,
    setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; } };
  const d = { changed() {} };
  const messages = ['first', 'a\nb', 'last', ' last '].flatMap(text => [
    { role: 'user', text }, { role: 'assistant', text: 'no' },
  ]);
  const step = key => recall(input, d, messages, 'Arrow' + key);
  step('Up'); assert.equal(input.value, 'last');
  step('Up'); assert.equal(input.value, 'a\nb');
  assert.equal(step('Up'), false);
  input.setSelectionRange(0, 0); step('Up'); assert.equal(input.value, 'first');
  assert.equal(step('Up'), false);
  step('Down'); step('Down'); step('Down'); assert.equal(input.value, '');
  input.value = 'edited'; assert.equal(step('Up'), false);
  input.setSelectionRange(0, 2); assert.equal(step('Down'), false);
});

test('image uploads use ordered 64 KiB chunks and preserve bytes', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, '/api/wb/assets/image-chunk');
    const body = JSON.parse(init.body); calls.push(body);
    return { ok: true, json: async () => body.last ? { asset: { path: '/shot.png' } } : { upload: 'u' } };
  });
  const bytes = Buffer.alloc(131073, 0xe1);
  assert.equal((await upload(new Blob([bytes]), 'project', '剪贴板截图')).path, '/shot.png');
  assert.deepEqual(calls.map(b => [b.seq, b.last, b.upload]), [[0, false, undefined], [1, false, 'u'], [2, true, 'u']]);
  assert.ok(calls.every(b => b.project === 'project' && b.preview === false && b.name === '剪贴板截图'));
  assert.deepEqual(Buffer.concat(calls.map(b => Buffer.from(b.base64, 'base64'))), bytes);
});

test('picker escapes model labels and falls back to the Agent name', () => {
  const s = { agent: 'claude', options: { model: 'm', effort: 'high' } };
  const trigger = { setAttribute() {} };
  updateTrigger(trigger, s, { claude: { models: [{ id: 'm', label: '<x>' }] } });
  assert.match(trigger.innerHTML, /&lt;x&gt;/); assert.match(trigger.innerHTML, />High<\/span>/);
  updateTrigger(trigger, { agent: 'claude' });
  assert.match(trigger.innerHTML, /Claude Code/);
});
