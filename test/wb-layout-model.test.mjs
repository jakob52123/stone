import test from 'node:test';
import assert from 'node:assert/strict';
import {
  closeTab, dropZone, equalize, focusGroup, focusedSession, group, groupOf, groups,
  legacyLayout, migrate, minWidth, moveTab, openSessions, removeGroup, splitGroup,
  splitTab, successorOf, visibleSessions,
} from '../app/workbench/layout-model.js';

const three = () => migrate({ panes: ['a', 'b', 'c'], focus: 'b', weights: [2, 1, 3] });

test('v1 weights become right-nested ratios; zoom and focus refer to groups', () => {
  const l = three();
  assert.equal(l.v, 2);
  assert.equal(l.root.dir, 'row');
  assert.equal(l.root.ratio, 2 / 6);
  assert.equal(l.root.b.ratio, 1 / 4);
  assert.equal(l.focus, groupOf(l, 'b').id);
  assert.equal(focusedSession(l), 'b');
  assert.deepEqual(l.ui, { sideWidth: 280, sideFolded: false, panelOpen: false, foldedProjects: [], botSeenAt: 0 });
  const z = migrate({ panes: ['one', 'two'], focus: 'two', zoom: 'two', weights: [99, 1] });
  assert.equal(z.root.ratio, .85);
  assert.equal(z.zoom, z.focus);
  assert.deepEqual(visibleSessions(z), ['two']);
  assert.deepEqual(visibleSessions({ ...z, bot: true }), []);
  assert.deepEqual(openSessions(z), ['one', 'two']);
  assert.equal(migrate(z), z);
  assert.equal(migrate().root, null);
});

test('split landing keeps the source, can be above or beside; removing it collapses only its parent', () => {
  const l = three(), next = splitGroup(l, l.focus, 'col', 'up', group('top'));
  assert.equal(next.root.b.a.dir, 'col');
  assert.equal(next.root.b.a.a.id, 'top');
  assert.equal(next.root.b.a.ratio, .5);
  assert.equal(next.focus, 'top');
  assert.equal(focusedSession(next), null);
  assert.deepEqual(openSessions(next), ['a', 'b', 'c']);
  assert.equal(minWidth(next.root), 482);
  assert.deepEqual(removeGroup(next, 'top').root, l.root);
  assert.equal(removeGroup(next, l.focus).root.b.a.id, 'top');
  assert.equal(removeGroup(l, 'absent'), l);
  const only = splitGroup(migrate(), null, 'row', 'right', group('empty'));
  assert.deepEqual(removeGroup(only, 'empty'), migrate());
});

test('successor of first goes right; every other pane goes left; close elsewhere preserves focus', () => {
  const l = three(), [a, b, c] = groups(l);
  assert.equal(successorOf(l, a.id), b.id);
  assert.equal(successorOf(l, b.id), a.id);
  assert.equal(successorOf(l, c.id), b.id);
  assert.equal(removeGroup(l, c.id).focus, b.id);
  assert.equal(removeGroup(l, b.id).focus, a.id);
  assert.equal(removeGroup(focusGroup(l, a.id), a.id).focus, b.id);
  assert.equal(removeGroup({ ...l, zoom: c.id }, c.id).zoom, null);
});

test('moveTab appends without replacing, reorders insertion gaps and collapses empty sources', () => {
  const l = three(), gid = l.focus;
  const plus = moveTab(l, 'new', gid);
  assert.deepEqual(groupOf(plus, 'b').tabs, ['b', 'new']);
  assert.equal(focusedSession(plus), 'new');
  assert.deepEqual(visibleSessions(plus), ['a', 'new', 'c']);
  const merged = moveTab(plus, 'c', gid, 1);
  assert.equal(groups(merged).length, 2);
  assert.deepEqual(groupOf(merged, 'b').tabs, ['b', 'c', 'new']);
  const ordered = moveTab(merged, 'b', gid, 3);
  assert.deepEqual(groupOf(ordered, 'b').tabs, ['c', 'new', 'b']);
  assert.equal(focusedSession(closeTab(merged, 'c')), 'new');
  assert.equal(focusedSession(closeTab(ordered, 'b')), 'new');
  assert.equal(focusedSession(closeTab(merged, 'b')), 'c');
  assert.deepEqual(openSessions(l), ['a', 'b', 'c']);
  assert.equal(moveTab(l, 'b', 'missing'), l);
});

test('own-edge split requires another tab; moving a sole tab elsewhere leaves no phantom group', () => {
  const l = three();
  assert.equal(splitTab(l, 'b', l.focus, 'down', 'n'), l);
  const next = splitTab(moveTab(l, 'd', l.focus), 'd', l.focus, 'down', 'n');
  assert.deepEqual(openSessions(next), ['a', 'b', 'd', 'c']);
  assert.equal(next.root.b.a.b.id, 'n');
  const moved = splitTab(l, 'a', l.focus, 'right', 'm');
  assert.deepEqual(openSessions(moved), ['b', 'a', 'c']);
  assert.equal(groups(moved).length, 3);
  assert.equal(moved.focus, 'm');
});

test('equalize counts only consecutive splits on the same axis', () => {
  const l = splitGroup(three(), 'g0', 'col', 'after', group('under'));
  const even = equalize(l);
  assert.equal(even.root.ratio, 1 / 3);
  assert.equal(even.root.a.ratio, .5);
  assert.equal(even.root.b.ratio, .5);
  assert.equal(l.root.b.ratio, .25);
});

test('migrate prunes missing sessions and preserves intentional empty landings', () => {
  const l = splitGroup(moveTab(three(), 'extra', 'g1'), 'g1', 'row', 'right', group('landing'));
  const pruned = migrate({ ...l, zoom: 'g0', focus: 'g0' }, new Set(['b']));
  assert.deepEqual(groups(pruned), [group('g1', ['b']), group('landing')]);
  assert.equal(pruned.focus, 'g1');
  assert.equal(pruned.zoom, null);
  assert.equal(focusedSession(pruned), 'b');
  assert.deepEqual(migrate(three(), []), migrate());
});

test('16 groups, depth 8, 20 tabs; exceeding limits rejects the entire edit', () => {
  let l = migrate({ panes: ['a'] });
  // Split each level in full so the group cap is tested independently of depth.
  for (let level = 0; level < 4; level++) for (const g of groups(l)) {
    const i = groups(l).length;
    l = splitGroup(l, g.id, 'row', 'right', group('x' + i, ['s' + i]));
  }
  assert.equal(groups(l).length, 16);
  assert.equal(splitGroup(l, l.focus, 'col', 'after', group('over')), l);
  assert.equal(splitTab(l, 'not-open', l.focus, 'down', 'more'), l);
  const projection = legacyLayout(l);
  assert.equal(projection.panes.length, 4);
  assert.ok(projection.panes.includes(focusedSession(l)));
  assert.ok(projection.weights.every(w => w > 0));
  l = migrate({ panes: ['first'] });
  for (let i = 1; i < 8; i++) l = splitGroup(l, l.focus, 'row', 'right', group('d' + i));
  assert.equal(groups(l).length, 8);
  assert.equal(splitGroup(l, l.focus, 'row', 'right', group('d8')), l);
  assert.equal(splitGroup(l, 'g0', 'row', 'right', group('duplicate', ['first'])), l);
  for (let i = 0; i < 20; i++) l = moveTab(l, 'tab' + i, l.focus);
  assert.equal(moveTab(l, 'first', l.focus), l);
  assert.equal(moveTab(l, 'extra', l.focus), l);
  assert.equal(groupOf(l, 'first').id, 'g0');
});

test('Orca body edges use 20%, strip and source drift are reserved, corners favour columns', () => {
  const zone = (x, y, source) => dropZone({ left: 100, top: 44, width: 500, height: 436 }, 80, x, y, source);
  assert.equal(zone(110, 79), 'strip');
  assert.equal(zone(110, 97, true), 'strip');
  assert.equal(zone(110, 98, true), 'left');
  assert.equal(zone(501, 479), 'right');
  assert.equal(zone(350, 159), 'up');
  assert.equal(zone(350, 401), 'down');
  assert.equal(zone(200, 160), 'center');
  assert.equal(zone(500, 400), 'center');
});
