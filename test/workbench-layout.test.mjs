import test from 'node:test';
import assert from 'node:assert/strict';
import { migrate, normalize, validate } from '../src/workbench-layout.mjs';

const sessions = new Map([['a', {}], ['b', {}], ['c', {}]]), projects = [{ id: 'p' }];
const v1 = { panes: ['a', 'b', 'c'], weights: [2, 3, 5], focus: 'c', zoom: 'b', bot: true };
const group = (id, tabs = []) => ({ type: 'group', id, tabs, active: tabs[0] ?? null });
const split = (a, b, ratio = .5) => ({ type: 'split', dir: 'row', a, b, ratio });
const base = migrate(v1);
const post = update => validate({ ...base, ...update }, sessions, projects);
test('weighted v1 chain → v2 group focus, zoom, defaults and stable ids', () => {
  assert.deepEqual(base, { v: 2, root: split(group('g0', ['a']), split(group('g1', ['b']), group('g2', ['c']), 3 / 8), .2),
    focus: 'g2', zoom: 'g1', bot: true, ui: { sideWidth: 280, sideFolded: false, panelOpen: false, foldedProjects: [], botSeenAt: 0 } });
  assert.deepEqual(post({}), base);
  assert.deepEqual(normalize(base, sessions.keys(), ['p']), base);
  assert.deepEqual(validate(migrate(null), [], []), migrate(null));
  assert.throws(() => validate(v1, sessions, projects));
});
test('load prunes missing tabs, collapses damaged branches, keeps deliberate landing', () => {
  const root = split(split(group('lost', ['z']), group('left', ['z', 'b'])), group('landing'));
  const clean = normalize({ ...base, root, focus: 'lost', ui: { panelOpen: true, foldedProjects: ['x', 'p'] } }, ['b'], ['p']);
  assert.deepEqual(clean.root, split(group('left', ['b']), group('landing')));
  assert.equal(clean.focus, 'left');
  assert.equal(clean.zoom, null);
  assert.deepEqual(clean.ui.foldedProjects, ['p']);
  assert.equal(clean.ui.panelOpen, true);
  assert.equal(normalize(v1, [], []).root, null);
});
test('strict POST checks references, tab ownership, depth, counts, ratios and durable UI', () => {
  const root = { ...split(group('left', ['a', 'b']), group('right')), dir: 'col' };
  const ok = { root, focus: 'left', zoom: 'right', ui: { ...base.ui, sideWidth: 500, botSeenAt: 100, foldedProjects: ['p'] } };
  assert.deepEqual(post(ok).root, root);
  for (const invalid of [{ focus: 'no' }, { zoom: 'no' }, { root: null }, { bot: 'false' },
    ...[.9, .14, NaN, '0.2'].map(ratio => ({ root: { ...root, ratio } })),
    ...[group('left'), group('right', ['a']), group('right', ['z']), { ...group('right'), active: 'b' },
      { ...group('right', ['c']), active: null }, group('right', ['c', 'c']), group('bad!')]
      .map(b => ({ root: { ...root, b }, zoom: null })),
    ...[{ sideWidth: 219 }, { sideWidth: 280.5 }, { sideFolded: 1 }, { panelOpen: null }, { botSeenAt: -1 },
      { foldedProjects: ['x'] }, { foldedProjects: Array(201).fill('p') }].map(u => ({ ui: { ...ok.ui, ...u } }))]) {
    assert.throws(() => post({ ...ok, ...invalid }), /分屏/);
  }
  let chain = group('left');
  for (let n = 1; n < 8; n++) chain = split(chain, group('x' + n));
  post({ root: chain, focus: 'left', zoom: null });
  assert.throws(() => post({ root: split(chain, group('x8')), focus: 'left', zoom: null }));
  const tree = prefix => prefix.length === 4 ? group(prefix) : split(tree(prefix + 'a'), tree(prefix + 'b'));
  post({ root: tree(''), focus: 'aaaa', zoom: null });
  assert.throws(() => post({ root: split(tree(''), group('extra')), focus: 'aaaa', zoom: null }));
  const tabs = Array.from({ length: 21 }, (_, i) => String(i));
  assert.throws(() => validate({ ...base, root: group('x', tabs), focus: 'x', zoom: null }, tabs, []));
});
