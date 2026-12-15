// Layout v2. Pure edits: a rejected operation returns its input, never a half-edited tree.
export const MAX_GROUPS = 16, MAX_TABS = 20, MAX_DEPTH = 8;
export const clampRatio = n => Math.max(.15, Math.min(.85, n));
export const group = (id, tabs = []) => ({ type: 'group', id, tabs, active: tabs[0] ?? null });
const split = (dir, a, b, ratio = .5) => ({ type: 'split', dir, ratio, a, b });
const join = (n, a, b) => !a ? b : !b ? a : a === n.a && b === n.b ? n : { ...n, a, b };
function mapGroups(n, fn) {
  if (!n) return null;
  if (n.type === 'group') return fn(n);
  return join(n, mapGroups(n.a, fn), mapGroups(n.b, fn));
}
function depth(n) {
  return n.type === 'group' ? 1 : 1 + Math.max(depth(n.a), depth(n.b));
}
export function groups(l) {
  const result = [];
  mapGroups(l.root, g => { result.push(g); return g; });
  return result;
}
export const groupOf = (l, sid) => groups(l).find(g => g.tabs.includes(sid));
export const focusedSession = l => groups(l).find(g => g.id === l.focus)?.active ?? null;
export const openSessions = l => groups(l).flatMap(g => g.tabs);
export const visibleSessions = l => l.bot ? [] : groups(l)
  .filter(g => g.active && (!l.zoom || g.id === l.zoom)).map(g => g.active);

// Orca v1.4.304 TabGroupSplitNodeTree.tsx: STRIP_FLOOR_WIDTH + 1px gutters.
export function minWidth(n) {
  if (!n) return 0;
  if (n.type === 'group') return 160;
  const a = minWidth(n.a), b = minWidth(n.b);
  return n.dir === 'row' ? a + 1 + b : Math.max(a, b);
}

export function migrate(raw = {}, sessionIds) {
  const known = sessionIds == null ? null : new Set(sessionIds);
  const ui = { sideWidth: 280, sideFolded: false, panelOpen: false, foldedProjects: [], botSeenAt: 0 };
  if (raw?.v === 2) {
    if (!known) return raw;
    const root = mapGroups(raw.root, g => {
      const tabs = g.tabs.filter(s => known.has(s));
      if (tabs.length === g.tabs.length) return g; // Intentional landing, not a stale reference.
      return tabs.length ? { ...g, tabs, active: tabs.includes(g.active) ? g.active : tabs[0] } : null;
    });
    const all = groups({ root }), has = id => all.some(g => g.id === id);
    return { ...raw, root, focus: has(raw.focus) ? raw.focus : all[0]?.id ?? null,
      zoom: has(raw.zoom) ? raw.zoom : null };
  }
  const ids = new Map();
  let root = null, total = 0;
  for (const [i, sid] of [...(raw?.panes || []).entries()].reverse()) {
    if (!sid || ids.has(sid) || known && !known.has(sid)) continue;
    const g = group(`g${i}`, [sid]), w = raw.weights?.[i];
    ids.set(sid, g.id);
    const weight = Number.isFinite(w) && w > 0 ? w : 1;
    total += weight;
    root = root ? split('row', g, root, clampRatio(weight / total)) : g;
  }
  return { v: 2, root, focus: ids.get(raw?.focus) ?? groups({ root })[0]?.id ?? null,
    zoom: ids.get(raw?.zoom) ?? null, bot: !!raw?.bot, ui };
}

// v1 can persist only four selected sessions, not landing panes or background tabs.
export function legacyLayout(l) {
  const weights = new Map();
  function visit(n, w) {
    if (!n) return;
    if (n.type === 'group') { if (n.active) weights.set(n.active, w); return; }
    visit(n.a, w * n.ratio);
    visit(n.b, w * (1 - n.ratio));
  }
  visit(l.root, 1);
  const panes = [...weights.keys()].slice(0, 4), focus = focusedSession(l) || panes[0] || null;
  if (focus && !panes.includes(focus)) panes[3] = focus;
  const zoom = groups(l).find(g => g.id === l.zoom)?.active;
  return { panes, focus, zoom: panes.includes(zoom) ? zoom : null, bot: l.bot, weights: panes.map(s => weights.get(s)) };
}

// Orca pane-close-focus-successor.ts: in reading order, the first gives way to
// its right neighbour; otherwise focus goes back one. Closing elsewhere never steals it.
export function successorOf(l, gid) {
  const all = groups(l), i = all.findIndex(g => g.id === gid);
  return i < 0 ? null : (all[i ? i - 1 : 1]?.id ?? null);
}
export function removeGroup(l, gid) {
  const root = mapGroups(l.root, g => g.id === gid ? null : g);
  if (root === l.root) return l;
  return { ...l, root, focus: l.focus === gid ? successorOf(l, gid) : l.focus,
    zoom: l.zoom === gid || root?.type !== 'split' ? null : l.zoom };
}
function change(l, gid, fn) {
  const root = mapGroups(l.root, g => g.id === gid ? fn(g) : g);
  return root === l.root ? l : { ...l, root };
}
export function splitGroup(l, gid, dir, side, fresh) {
  const all = groups(l);
  if (!['row', 'col'].includes(dir) || fresh?.type !== 'group' || !/^[A-Za-z0-9_-]{1,40}$/.test(fresh.id) ||
      all.length >= MAX_GROUPS || all.some(g => g.id === fresh.id) || fresh.tabs.length > MAX_TABS ||
      new Set(fresh.tabs).size !== fresh.tabs.length || fresh.tabs.some(sid => groupOf(l, sid)) ||
      (fresh.tabs.length ? !fresh.tabs.includes(fresh.active) : fresh.active !== null)) return l;
  const before = ['left', 'up', 'before'].includes(side);
  const root = l.root ? change(l, gid, g => before ? split(dir, fresh, g) : split(dir, g, fresh)).root : fresh;
  if (root === l.root || depth(root) > MAX_DEPTH) return l;
  return { ...l, root, focus: fresh.id, zoom: null };
}
export function focusGroup(l, gid, sid) {
  const g = groups(l).find(g => g.id === gid);
  if (!g || sid && !g.tabs.includes(sid)) return l;
  const next = sid && sid !== g.active ? change(l, gid, g => ({ ...g, active: sid })) : l;
  return next.focus === gid && (!l.zoom || l.zoom === gid) ? next : { ...next, focus: gid, zoom: l.zoom && gid };
}
export function closeTab(l, sid) {
  const g = groupOf(l, sid);
  if (!g) return l;
  if (g.tabs.length === 1) return removeGroup(l, g.id);
  const tabs = g.tabs.filter(s => s !== sid);
  const active = g.active !== sid ? g.active : tabs[g.tabs.indexOf(sid)] ?? tabs.at(-1);
  return change(l, g.id, () => ({ ...g, tabs, active }));
}
// `index` is an insertion gap in the original strip (before taking the source out).
export function moveTab(l, sid, gid, index) {
  const dest = groups(l).find(g => g.id === gid), src = groupOf(l, sid);
  if (!sid || !dest || src !== dest && dest.tabs.length >= MAX_TABS) return l;
  if (src === dest && index == null) return focusGroup(l, gid, sid);
  const next = src && src !== dest ? closeTab(l, sid) : l;
  const tabs = dest.tabs.filter(s => s !== sid);
  let gap = index ?? dest.tabs.length;
  if (src === dest && dest.tabs.indexOf(sid) < gap) gap--;
  tabs.splice(Math.max(0, gap), 0, sid);
  return focusGroup(change(next, gid, g => ({ ...g, tabs, active: sid })), gid);
}
export function splitTab(l, sid, gid, side, id) {
  const src = groupOf(l, sid);
  if (!sid || src?.id === gid && src.tabs.length === 1) return l;
  // Collapse first, so moving a sole tab between edges still works at the limit.
  const base = closeTab(l, sid), dir = ['up', 'down'].includes(side) ? 'col' : 'row';
  const result = splitGroup(base, gid, dir, side, group(id, [sid]));
  return result === base ? l : result;
}
export function equalize(l) {
  // A perpendicular subtree occupies one slot on this axis.
  function visit(n) {
    if (n.type === 'group') return { node: n, count: 1 };
    const a = visit(n.a), b = visit(n.b);
    const x = n.dir === n.a.dir ? a.count : 1, y = n.dir === n.b.dir ? b.count : 1;
    return { node: split(n.dir, a.node, b.node, clampRatio(x / (x + y))), count: x + y };
  }
  return l.root?.type === 'split' ? { ...l, root: visit(l.root).node } : l;
}

// Orca v1.4.304 drag/tab-drop-zone.ts: resolvePaneColumnEdgeZone takes
// precedence over resolveDropZone's centre. Leave 18px click drift on the source.
export function dropZone(rect, bodyTop, x, y, source) {
  const h = rect.top + rect.height - bodyTop;
  if (h <= 0 || y < bodyTop + (source ? 18 : 0)) return 'strip';
  const dx = (x - rect.left) / rect.width, dy = (y - bodyTop) / h;
  return dx < .2 ? 'left' : dx > .8 ? 'right' : dy < .2 ? 'up' : dy > .8 ? 'down' : 'center';
}
