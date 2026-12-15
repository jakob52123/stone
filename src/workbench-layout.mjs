import { fail } from './app-files.mjs';

// Orca v1.4.304 TabGroupSplitNodeTree.tsx / SplitPaneLanding.tsx: a split has
// two subtrees; an intentionally empty leaf is different from a lost session.
const defaults = () => ({ sideWidth: 280, sideFolded: false, panelOpen: false, foldedProjects: [], botSeenAt: 0 });
const clamp = x => Math.max(.15, Math.min(.85, x));
const list = x => Array.isArray(x) ? x : [];
const ids = items => items instanceof Map || items instanceof Set ? items :
  new Set(Array.from(items || [], x => typeof x === 'string' ? x : x?.id));

export function migrate(raw) {
  if (raw?.v === 2) return raw;
  const panes = list(raw?.panes).slice(0, 8);
  const group = i => `g${i}`;
  let root = null, sum = 0;
  for (let i = panes.length - 1; i >= 0; --i) {
    const id = panes[i], w = raw.weights?.[i];
    const weight = Number.isFinite(w) && w > 0 ? w : 1;
    sum += weight;
    const a = { type: 'group', id: group(i), tabs: [id], active: id };
    root = root ? { type: 'split', dir: 'row', ratio: clamp(weight / sum), a, b: root } : a;
  }
  const lookup = id => panes.includes(id) ? group(panes.indexOf(id)) : null;
  return { v: 2, root, focus: lookup(raw?.focus) ?? (root && group(0)), zoom: lookup(raw?.zoom),
    bot: raw?.bot === true, ui: defaults() };
}

function parse(layout, sessions, projects, strict) {
  function check(ok) {
    if (!ok && strict) fail('分屏布局无效');
    return ok;
  }
  check(layout?.v === 2);
  const known = ids(sessions), projectIds = ids(projects), groups = new Set(), seen = new Set();
  function walk(n, depth) {
    if (!check(depth <= 8 && n && groups.size < 16)) return null;
    if (n.type === 'split') {
      const dir = check(n.dir === 'row' || n.dir === 'col') ? n.dir : 'row';
      const ratio = check(Number.isFinite(n.ratio) && n.ratio >= .15 && n.ratio <= .85) ? n.ratio : .5;
      const a = walk(n.a, depth + 1), b = walk(n.b, depth + 1);
      return a && b ? { type: 'split', dir, ratio, a, b } : a || b;
    }
    const { id } = n;
    if (!check(n.type === 'group' && typeof id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(id) &&
      !groups.has(id) && Array.isArray(n.tabs))) return null;
    check(n.tabs.length <= 20);
    const tabs = [];
    for (const sid of n.tabs) {
      if (!check(typeof sid === 'string' && known.has(sid) && !seen.has(sid))) continue;
      seen.add(sid);
      tabs.push(sid);
      if (tabs.length === 20) break;
    }
    if (n.tabs.length && !tabs.length) return null;
    groups.add(id);
    const active = check(tabs.length ? tabs.includes(n.active) : n.active === null) ? n.active : tabs[0] ?? null;
    return { type: 'group', id, tabs, active };
  }
  const root = layout.root === null ? null : walk(layout.root, 1);
  const focus = check(root ? groups.has(layout.focus) : layout.focus === null) ? layout.focus : groups.values().next().value ?? null;
  const zoom = check(layout.zoom === null || groups.has(layout.zoom)) ? layout.zoom : null;
  const ui = defaults(), raw = layout.ui ?? {};
  if (check(Number.isInteger(raw.sideWidth) && raw.sideWidth >= 220 && raw.sideWidth <= 500)) ui.sideWidth = raw.sideWidth;
  for (const k of ['sideFolded', 'panelOpen']) if (check(typeof raw[k] === 'boolean')) ui[k] = raw[k];
  if (check(Number.isFinite(raw.botSeenAt) && raw.botSeenAt >= 0)) ui.botSeenAt = raw.botSeenAt;
  check(Array.isArray(raw.foldedProjects) && raw.foldedProjects.length <= 200);
  ui.foldedProjects = list(raw.foldedProjects).filter(id => check(typeof id === 'string' && projectIds.has(id))).slice(0, 200);
  check(typeof layout.bot === 'boolean');
  return { v: 2, root, focus, zoom, bot: layout.bot === true, ui };
}

export const normalize = (layout, sessionIds, projectIds) => parse(migrate(layout), sessionIds, projectIds, false);
export const validate = (body, sessions, projects) => parse(body, sessions, projects, true);
