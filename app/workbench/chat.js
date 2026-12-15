import { $, $$, btn, esc, ic, logo, post as defaultPost, projectTones, say as defaultSay, svg, test } from './ui.js';
import { moduleApi } from './auth.js';
import { createTranscript } from './transcript.js';
import { createComposer } from './composer.js';
import {
  MAX_TABS, clampRatio, closeTab, dropZone, equalize, focusGroup, focusedSession, group, groupOf,
  groups, migrate, minWidth, moveTab, openSessions, removeGroup, splitGroup, splitTab,
} from './layout-model.js';
import { mount as boards } from './mod-boards.js';
import { mount as review } from './mod-review.js';
import { mount as copy } from './mod-copy.js';

const mounts = { boards, review, copy };
export const projectViews = { boards: '分镜', review: '审片', copy: '五端文案' };
const MIME = 'application/x-workbench-tab';
const freshId = () => crypto.randomUUID();
const at = (l, id = l.focus) => groups(l).find(g => g.id === id);
const shape = n => !n ? '' : n.type === 'group' ? n.id : `${n.dir}(${shape(n.a)},${shape(n.b)})`;
function element(className, html = '', tag = 'div') {
  const el = document.createElement(tag);
  el.className = className;
  el.innerHTML = html;
  return el;
}

// Orca v1.4.304 onboarding/landing/Landing.tsx + landing-layout.tsx.
// Icon.swift, variant A: flip Core Graphics' Y axis, retaining its clipped strata.
const rock = `<svg width="80" height="80" viewBox="5 5 90 90" aria-hidden="true">
  <defs><linearGradient id="stoneSky" gradientUnits="userSpaceOnUse" x1="75" y1="10" x2="30" y2="94"><stop stop-color="#273447"/><stop offset="1" stop-color="#607285"/></linearGradient>
  <linearGradient id="stoneWash" gradientUnits="userSpaceOnUse" x1="57" y1="26" x2="44" y2="69"><stop stop-color="#84929e"/><stop offset="1" stop-color="#e8e4d7"/></linearGradient>
  <clipPath id="stoneFace"><path d="M19 29C14 32 19 48 25 57C32 67 43 73 54 72C64 72 69 65 74 58C80 50 87 39 83 31C81 26 74 26 62 26C43 26 25 25 19 29Z"/></clipPath></defs>
  <g transform="translate(0 100) scale(1 -1)"><rect x="5" y="5" width="90" height="90" rx="20" fill="url(#stoneSky)"/><ellipse cx="51" cy="26" rx="34" ry="3" opacity=".22"/>
  <g clip-path="url(#stoneFace)"><rect width="100" height="100" fill="url(#stoneWash)"/><g stroke="#333" stroke-opacity=".28" fill="none" stroke-linecap="round">
  ${[[38, 1.1], [41, .5], [54, .7]].map(([y, w]) => `<path stroke-width="${w}" transform="translate(0 ${y})" d="M14 -5C40 6 54 -8 84 5"/>`).join('')}</g></g></g></svg>`;
const folderPlus = svg('<path stroke-width="1.75" d="M12 10v6m-3-3h6M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8a2 2 0 0 1-1.6-.8l-.9-1.2A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>', 14);
function home(agents) {
  return element('paneHome scroll', `<div>${rock}<h1>磐石</h1>
    ${agents.length ? '' : `<div class="row">${ic('triangleAlert')}未装 Agent<button data-do="settings" title="去设置 ⌘,">去设置</button></div>`}
    <div class="homeActions row"><button class="outline" data-do="add">${folderPlus}添加项目</button><button class="outline" data-do="new-publish">${ic('plus', 14)}新建发布</button></div>
    <div class="homeKeys">${[['新会话', 'N'], ['搜索', 'K'], ['侧栏', 'B']].map(([name, key]) => `<div class="row">${name}<kbd class="end">⌘</kbd><kbd>${key}</kbd></div>`).join('')}</div></div>`);
}

// SplitPaneLanding.tsx: looping search, preserve a user's choice on late updates.
function landing(store, gid) {
  const host = element('splitLanding col', `<div class="landingCard col"><label class="row">${ic('search')}<input type="search" placeholder="搜索" aria-label="搜索" role="combobox" aria-expanded="true" aria-controls="choices-${gid}"></label><div id="choices-${gid}" class="scroll" role="listbox"></div></div>`);
  const input = $('input', host), list = $('[role=listbox]', host);
  let selected;
  function select(row, scroll = true) {
    selected?.setAttribute('aria-selected', 'false');
    selected = row;
    if (!row) return input.removeAttribute('aria-activedescendant');
    row.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', row.id);
    if (scroll) row.scrollIntoView({ block: 'nearest' });
  }
  function refresh(reset = false) {
    const q = input.value.trim().toLowerCase(), projects = new Map(store.projects.map((p, i) => [p.id, { ...p, i }]));
    const recent = store.sessions.filter(s => projects.has(s.project) && (s.messages.length || store.drafts?.[s.id]))
      .sort((a, b) => b.updated - a.updated);
    const rows = [...recent.map(s => [projects.get(s.project), s.title, s.id]),
      ...[...projects.values()].map(p => [p, '新会话', null])];
    const matches = rows.filter(([p, title]) => `${p.name} ${title}`.toLowerCase().includes(q));
    const previous = !reset && selected?.dataset.id;
    list.innerHTML = matches.map(([p, title, sid], i) => {
      const [tone, dark] = projectTones[p.i % projectTones.length];
      return `<button class="option" role="option" tabindex="-1" id="choice-${gid}-${i}" data-do="${sid ? 'land-tab' : 'land-new'}" data-id="${esc(sid || p.id)}" title="${esc(p.name + ' · ' + title)}"><span data-part="monogram" style="--tone:${tone};--tone-dark:${dark}">${esc([...p.name][0])}</span>${sid ? '' : ic('plus', 12)}<span class="grow cut">${esc(title)}</span><small class="cut">${esc(p.name)}</small></button>`;
    }).join('') || '<div class="muted">无结果</div>';
    const buttons = $$('button', list);
    select(buttons.find(b => b.dataset.id === previous) || buttons[0], false);
    if (reset) list.scrollTop = 0;
  }
  input.oninput = () => refresh(true);
  input.onkeydown = e => {
    if (e.isComposing || e.keyCode === 229 || e.metaKey || e.ctrlKey || e.altKey) return;
    const rows = $$('button', list), n = rows.length, i = rows.indexOf(selected);
    if (e.key === 'Enter') { if (!e.repeat) selected?.click(); }
    else if (e.key === 'Escape') { input.value = ''; refresh(true); }
    else if (n && e.key === 'ArrowDown') select(rows[(i + 1) % n]);
    else if (n && e.key === 'ArrowUp') select(rows[(i + n - 1) % n]);
    else if (n && e.key === 'Home') select(rows[0]);
    else if (n && e.key === 'End') select(rows.at(-1));
    else return;
    e.preventDefault();
  };
  list.onpointermove = e => { const b = e.target.closest('button'); if (b && b !== selected) select(b, false); };
  refresh();
  return { host, refresh };
}

// PaneSplitResizeHandle.tsx + pane-split-drag-ratio.ts. Measure from the painted
// seam, not the stored ratio: a column may already be against its 160px floor.
function resizeHandle(vertical, commit) {
  const el = element(vertical ? 'seam y' : 'seam', '<i></i>');
  el.dataset.testid = 'pane-splitter';
  el.tabIndex = 0;
  el.setAttribute('role', 'separator');
  el.setAttribute('aria-label', '调整大小');
  el.setAttribute('aria-orientation', vertical ? 'horizontal' : 'vertical');
  el.setAttribute('aria-valuemin', '15');
  el.setAttribute('aria-valuemax', '85');
  const size = vertical ? 'height' : 'width', pos = vertical ? 'clientY' : 'clientX', origin = vertical ? 'top' : 'left';
  function measure() {
    const a = el.previousElementSibling, b = el.nextElementSibling;
    const span = el.parentElement.getBoundingClientRect()[size] - el.getBoundingClientRect()[size];
    const start = a.getBoundingClientRect()[size];
    const min = vertical ? .15 : Math.max(.15, parseFloat(a.style.minWidth) / span);
    const max = vertical ? .85 : Math.min(.85, 1 - parseFloat(b.style.minWidth) / span);
    return { a, b, span, start, clamp: ratio => clampRatio(Math.min(max, Math.max(min, ratio))) };
  }
  el.onpointerdown = e => {
    if (e.button || el.classList.contains('dragging')) return;
    e.preventDefault();
    e.stopPropagation();
    const initial = measure(), offset = e[pos] - el.getBoundingClientRect()[origin];
    let next;
    el.setPointerCapture(e.pointerId);
    el.classList.add('dragging');
    const life = new AbortController(), opts = { signal: life.signal };
    function move(ev) {
      if (ev.pointerId !== e.pointerId || !el.isConnected) return;
      const { a, b, span, clamp } = measure();
      const px = ev[pos] - offset - el.parentElement.getBoundingClientRect()[origin];
      if (span <= 0 || next == null && px === initial.start) return;
      next = clamp(px / span);
      a.style.flexGrow = next;
      b.style.flexGrow = 1 - next;
      el.setAttribute('aria-valuenow', Math.round(next * 100));
    }
    function end(ev) {
      if (life.signal.aborted || ev.pointerId != null && ev.pointerId !== e.pointerId) return;
      if (ev.type === 'pointerup' && next != null) move(ev);
      life.abort();
      el.classList.remove('dragging');
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
      if (next != null && el.isConnected) commit(next);
    }
    window.addEventListener('pointermove', ev => ev.buttons ? move(ev) : end(ev), opts);
    for (const event of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(event, end, opts);
    el.addEventListener('lostpointercapture', end, opts);
    document.addEventListener('visibilitychange', ev => { if (document.hidden) end(ev); }, opts);
  };
  el.onkeydown = e => {
    if (e.metaKey || e.ctrlKey || e.altKey || el.classList.contains('dragging')) return;
    const { start, span, clamp } = measure(), step = e.shiftKey ? .1 : .02;
    const [dec, inc] = vertical ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight'];
    const value = { [dec]: start / span - step, [inc]: start / span + step, Home: .15, End: .85 }[e.key];
    if (value != null) { e.preventDefault(); commit(clamp(value)); }
  };
  return el;
}

// The transcript owns the message and retry payload. Only shorten the rendered
// chip, including rows added later by “更早” or after deferred selection updates.
function shortenAttachments(records) {
  for (const { addedNodes } of records) for (const node of addedNodes) {
    if (node.nodeType !== 1 || !node.matches('.promptRow,.mine,.turn')) continue;
    for (const chip of node.querySelectorAll('.mine .attachment')) {
      const name = chip.textContent.split(/[\\/]/).pop();
      chip.replaceChildren(...chip.querySelectorAll('svg'), element('cut', esc(name), 'span'));
    }
  }
}
function unavailableAgents(store) {
  const menu = $('#floating [data-testid=agent-menu]');
  if (!menu) return;
  for (const button of $$('button[data-agent]:disabled', menu)) {
    const status = element('agentReason', '未安装', 'small');
    button.append(status);
    if (!store.agents.includes(button.dataset.agent)) continue;
    status.textContent = '检测中';
    // Same server-cached probe as composer-menus; the picker owns disabled state.
    moduleApi('GET', '/api/wb/acp/agents').then(({ agents }) => {
      const a = agents.find(a => a.id === button.dataset.agent);
      status.textContent = /not_installed|未安装/i.test(a?.reason) ? '未安装'
        : /login|auth|登录|认证/i.test(a?.reason) ? '未登录' : '不可用';
    }).catch(() => { status.textContent = '不可用'; });
  }
}

export function chat(ctx) {
  const { store, layout, session, project, post = defaultPost, say = defaultSay } = ctx;
  const root = $('#project'), composer = createComposer(ctx), transcript = createTranscript({ ...ctx, post, say });
  const panes = new Map(), sessions = new Map(), docs = new Map(), closed = [];
  let signature, temporary = false, zoomed = null, drag, preview;
  // shell.js owns the shared layout object and projects v1 saves via legacyLayout.
  function assign(next) { Object.assign(layout(), next); }
  function focusInput() {
    const g = at(layout());
    if (!g || root.hidden) return;
    if (!g.active) return $('input', panes.get(g.id).landing.host)?.focus({ preventScroll: true });
    if (!docs.has(g.active)) composer.focus(g.active, { restore: true });
  }
  function change(next, focus = false, persist = true) {
    const prev = layout(), sid = focusedSession(next), moved = prev.focus !== next.focus || focusedSession(prev) !== sid;
    assign(next);
    draw(focus);
    ctx.sidebar();
    if (moved && sid) ctx.onFocus?.(sid);
    if (persist) ctx.saveLayout();
    return true;
  }
  function activate(gid) {
    const l = layout();
    if (l.focus === gid || l.bot || root.hidden) return;
    const next = focusGroup(l, gid);
    if (next === l) return;
    assign(next);
    for (const [id, p] of panes) p.el.dataset.focused = id === gid;
    ctx.sidebar();
    const sid = focusedSession(next);
    if (sid) ctx.onFocus?.(sid);
    ctx.saveLayout();
  }

  function discardView(id) {
    const view = docs.get(id);
    if (!view) return;
    docs.delete(id);
    view.cleanup?.();
    view.host.remove();
    view.tab.remove();
  }
  function closeView(id) {
    if (!docs.has(id)) return;
    discardView(id);
    draw();
  }
  async function openView(name, id, version) {
    const s = session(id);
    if (!s?.project || !sessions.has(id) || !Object.hasOwn(mounts, name)) return;
    discardView(id);
    const projectId = s.project, host = element('projectDocument grow col');
    host.dataset.view = name;
    const tab = element('tab docTab on', `<div class="tabBody row">${ic('file', 13)}<span class="grow cut">${projectViews[name]}</span>${btn('x', '关闭 ⌘W', 'show-chat', '', 12)}</div>`);
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-selected', 'true');
    const view = { host, tab };
    docs.set(id, view);
    draw();
    try {
      const cleanup = await mounts[name](host, {
        ...ctx.moduleCtx, projectId, version, title: project(projectId).name,
        openSession: (pid, text, options) => ctx.moduleCtx.openSession(pid, { text, owner: id, ...options }),
        onSkillPick: board => ctx.moduleCtx.openSession(projectId, { owner: id, board,
          text: board.shotNo ? `只重做第 ${board.shotNo} 镜` : board.baseVersion ? '重写分镜' : '写分镜' }),
      });
      if (docs.get(id) !== view) cleanup?.();
      else view.cleanup = cleanup;
    } catch (error) {
      if (docs.get(id) === view) closeView(id);
      throw error;
    }
  }

  // TabGroupHeaderStrip.tsx / TabGroupStripActions.tsx. The strip and each tab
  // keep their nodes; only the action set differs on an empty landing.
  function makePane(gid) {
    const el = element('pane', `<div class="strip row"><div class="tabSurface"><div class="tabs row" role="tablist"></div></div>
      <span class="newTab">${btn('plus', '新会话 ⌘T', 'new-pane', '', 14)}</span>
      <div class="stripActions row end">${btn('split', '向右拆分 ⌘D', 'split', test('split-right'), 14)}${btn('below', '向下拆分 ⌘⇧D', 'split-down', test('split-down'), 14)}${btn('equalize', '平均分配', 'equalize', test('equalize'), 14)}${btn('maximize', '放大 ⌘⇧Enter', 'zoom', '', 14)}${btn('right', '下一窗格 ⌘]', 'next-group', '', 14)}${btn('panel', '收起面板 ⌘L', 'panel', '', 14)}${btn('x', '关闭窗格 ⌘W', 'close-pane', '', 14)}</div></div>`, 'section');
    Object.assign(el.dataset, { group: gid, testid: 'pane', context: 'unknown' });
    const strip = $('.strip', el), tabs = $('.tabs', el);
    // TabGroupPanel.tsx:232 isFocusKeepingPress. Prevent the button's default
    // focus too, or focusin will activate the pane just before removing it.
    strip.onpointerdown = e => {
      if (e.target.closest('button')) { e.stopPropagation(); e.preventDefault(); }
      else if (e.target.closest('[role=tab]')) e.stopPropagation();
    };
    const enter = e => { if (!e.target.closest('.strip button, .strip [role=tab]')) activate(gid); };
    el.addEventListener('pointerdown', enter);
    el.addEventListener('focusin', enter);
    tabs.onkeydown = e => {
      if (e.target.matches('[role=tab]') && ['Enter', ' '].includes(e.key)) { e.preventDefault(); e.target.click(); }
    };
    tabs.onwheel = e => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && tabs.scrollWidth > tabs.clientWidth) {
        tabs.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    };
    el.ondragover = el.ondrop = e => drop(e, gid, el);
    el.ondragleave = e => { if (!el.contains(e.relatedTarget)) clearPreview(); };
    const pane = { el, strip, tabs };
    panes.set(gid, pane);
    return pane;
  }
  function makeSession(s, pane) {
    const { id } = s;
    const tab = element('tab', `<div class="tabBody row"><span class="tabLogo"></span><span class="cut grow"></span>${btn('x', '关闭标签 ⌘W', 'close-pane', '', 12)}</div>`);
    tab.draggable = true;
    tab.dataset.sid = id;
    tab.dataset.do = 'show-chat';
    tab.setAttribute('role', 'tab');
    let press;
    tab.onpointerdown = e => { press = [e.clientX, e.clientY]; };
    tab.ondragstart = e => {
      const payload = { sessionId: id, fromGroup: groupOf(layout(), id).id };
      drag = { ...payload, press };
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData(MIME, JSON.stringify(payload));
    };
    const view = element('sessionView chat', '<div class="timeline"></div><div class="dock"></div>');
    view.dataset.pane = id;
    view.hidden = true;
    pane.el.append(view);
    const timeline = $('.timeline', view), dock = $('.dock', view);
    const item = { tab, view, timeline, observer: new MutationObserver(shortenAttachments) };
    sessions.set(id, item);
    label(item, s);
    item.observer.observe(timeline, { childList: true, subtree: true });
    transcript.mount(timeline, id);
    composer.mount(dock, id);
    item.input = $('.prompt', dock);
    return item;
  }
  function label(item, s) {
    const { tab, view } = item;
    if (tab.title !== s.title) $('.cut', tab).textContent = tab.title = s.title;
    if (item.agent !== s.agent || !$('.tabLogo', tab).firstChild) {
      $('.tabLogo', tab).innerHTML = logo(s.agent, 13);
      item.agent = s.agent;
    }
    view.classList.toggle('empty', !s.messages.length);
  }
  function update(s) {
    const item = sessions.get(s.id);
    if (item) {
      label(item, s);
      transcript.update(s);
      composer.update(s);
    }
    for (const p of panes.values()) p.landing?.refresh();
  }
  function syncGroup(g, p) {
    const { el, tabs } = p;
    el.dataset.focused = g.id === layout().focus;
    if (!g.active && !p.landing) {
      p.landing = landing(store, g.id);
      el.append(p.landing.host);
    } else if (g.active && p.landing) {
      p.landing.host.remove();
      p.landing = null;
    }
    el.classList.toggle('unassigned', !g.active);
    const doc = docs.get(g.active);
    g.tabs.forEach((sid, i) => {
      const item = sessions.get(sid) || makeSession(session(sid), p);
      const { tab, view } = item, active = sid === g.active && !doc;
      if (view.parentNode !== el) el.append(view);
      if (tab !== tabs.children[i]) tabs.insertBefore(tab, tabs.children[i] || null);
      tab.tabIndex = active ? 0 : -1;
      tab.classList.toggle('on', active);
      tab.setAttribute('aria-selected', active);
      view.hidden = !active;
      const d = docs.get(sid);
      if (d) {
        d.host.hidden = d !== doc;
        d.tab.hidden = d !== doc;
        if (d.host.parentNode !== el) el.append(d.host);
        if (d.tab.parentNode !== tabs) tabs.append(d.tab);
      }
    });
  }
  // TabGroupSplitNodeTree.tsx / TabGroupSplitLayout.tsx: rebuild only the
  // branch skeleton on structural changes. Resize handles resolve the current
  // node by path, never a stale pre-reorder object.
  function tree(node, path = '') {
    if (node.type === 'group') return panes.get(node.id).el;
    const col = node.dir === 'col', branch = element(col ? 'branch vertical' : 'branch');
    branch.append(tree(node.a, path + 'a'), resizeHandle(col, ratio => {
      const n = [...path].reduce((n, key) => n[key], layout().root);
      if (n.ratio !== ratio) { n.ratio = ratio; ctx.saveLayout(); }
      paintTree(layout().root, root.firstElementChild);
    }), tree(node.b, path + 'b'));
    return branch;
  }
  function paintTree(n, el, first = true, last = true, flex = 1) {
    el.style.flex = `${flex} 1 0%`;
    el.style.minWidth = `${minWidth(n)}px`;
    if (n.type === 'group') {
      const p = panes.get(n.id), big = zoomed === n.id;
      el.dataset.paneZoomed = big;
      el.hidden = !!zoomed && !big;
      p.strip.classList.toggle('firstStrip', first || big);
      p.strip.classList.toggle('topRightStrip', last || big);
      const zoom = $('[data-do=zoom]', p.strip), title = big ? '恢复 ⌘⇧Enter' : '放大 ⌘⇧Enter';
      if (zoom.title !== title) {
        zoom.title = title;
        zoom.setAttribute('aria-label', title);
        zoom.innerHTML = ic(big ? 'minimize' : 'maximize', 14);
      }
      return !el.hidden;
    }
    const [a, seam, b] = el.children;
    const left = paintTree(n.a, a, first, last && n.dir === 'col', n.ratio);
    const right = paintTree(n.b, b, false, last && n.dir === 'row', 1 - n.ratio);
    el.hidden = !(left || right);
    seam.hidden = !!zoomed;
    seam.setAttribute('aria-valuenow', Math.round(n.ratio * 100));
    return !el.hidden;
  }
  // expanded-pane-layout.ts: every ancestor along the path expands. Leave the
  // actual ratios, DOM, disclosure states and background editors intact.
  function fit() {
    const l = layout();
    if (!l.root || !root.firstElementChild || root.hidden || signature !== shape(l.root)) return;
    const width = root.clientWidth;
    temporary = !l.zoom && l.root.type === 'split' && width > 0 && width < minWidth(l.root);
    zoomed = temporary ? l.focus : l.zoom;
    root.dataset.paneZoomed = !!zoomed;
    root.classList.toggle('autoZoom', temporary);
    root.classList.toggle('multiPane', l.root.type === 'split');
    paintTree(l.root, root.firstElementChild);
    for (const [id, item] of sessions) {
      if (item.view.hidden || item.view.closest('[hidden]')) transcript.hide(id);
      else transcript.show(id);
    }
  }
  new ResizeObserver(() => { if (signature && root.clientWidth) fit(); }).observe(root);
  new MutationObserver(() => {
    if (root.hidden) { for (const id of sessions.keys()) transcript.hide(id); }
    else fit();
  }).observe(root, { attributes: true, attributeFilter: ['hidden'] });

  function draw(focus = false) {
    const l = layout();
    if (openSessions(l).some(sid => !session(sid))) assign(migrate(l, store.sessions.map(s => s.id)));
    const changed = signature !== shape(l.root), before = document.activeElement;
    const restore = focus || before?.matches('#project .prompt, #project .splitLanding input');
    const keep = [];
    const ids = new Set(openSessions(l)), all = groups(l);
    // Read before any unmount can change geometry. A tall zoom can clamp a
    // scrolled timeline to zero; remember its offset until the user scrolls.
    for (const [id, item] of sessions) {
      if (!ids.has(id)) continue;
      const { view, timeline, input } = item;
      if (!view.closest('[hidden]')) {
        const actual = timeline.scrollTop;
        if (actual !== item.clamped) item.top = actual;
      }
      keep.push({ item, selection: [input.selectionStart, input.selectionEnd, input.selectionDirection] });
    }
    for (const [id, item] of sessions) {
      const { view, tab } = item;
      if (!ids.has(id)) {
        discardView(id);
        item.observer.disconnect();
        transcript.unmount(id);
        composer.unmount(id);
        view.remove(); tab.remove(); sessions.delete(id);
      }
    }
    for (const [id, p] of panes) if (!all.some(g => g.id === id)) { p.el.remove(); panes.delete(id); }
    signature = shape(l.root);
    if (!l.root) {
      root.classList.remove('multiPane', 'autoZoom');
      root.dataset.paneZoomed = 'false';
      root.replaceChildren(home(store.agents));
      return;
    }
    for (const g of all) syncGroup(g, panes.get(g.id) || makePane(g.id));
    if (changed) root.replaceChildren(tree(l.root));
    fit();
    for (const { item, selection } of keep) {
      const { input, timeline } = item;
      if (input.selectionStart !== selection[0] || input.selectionEnd !== selection[1] || input.selectionDirection !== selection[2]) {
        input.setSelectionRange(...selection);
      }
      if (item.top != null && !item.view.closest('[hidden]')) {
        timeline.scrollTop = item.top;
        item.clamped = timeline.scrollTop;
      }
    }
    for (const p of panes.values()) {
      const tab = $('.tab.on:not([hidden])', p.tabs);
      if (tab && p.current !== tab) tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      p.current = tab;
    }
    if (restore) focusInput();
  }

  function place(sid, where, gid) {
    const l = layout();
    if (!l.root) return splitGroup(l, null, 'row', 'right', group(freshId(), [sid]));
    if (where === 'right' || where === 'down') return splitTab(l, sid, gid, where, freshId());
    const existing = groupOf(l, sid);
    return existing ? focusGroup(l, existing.id, sid) : moveTab(l, sid, gid);
  }
  function open(sid, where = 'tab', gid = layout().focus) {
    if (!session(sid)) return false;
    const next = place(sid, where, gid);
    if (where !== 'tab' && next === layout()) { say('无法拆分'); return false; }
    if (!groupOf(next, sid)) { say('标签已满'); return false; }
    discardView(sid);
    return change(next, true);
  }
  async function newSession(pid, where = 'tab', options = {}) {
    const l = layout(), owner = options.owner || focusedSession(l);
    const dest = at(l, options.group || groupOf(l, owner)?.id);
    if (where === 'tab' && dest?.tabs.length >= MAX_TABS) return say('标签已满');
    if (where !== 'tab' && dest && splitGroup(l, dest.id, 'row', where, group(freshId())) === l) return say('无法拆分');
    const agent = options.agent || session(owner)?.agent;
    const s = await post('sessions', { project: pid, agent: store.agents.includes(agent) ? agent : store.agents[0], handoffBase: options.baseHash });
    if (!session(s.id)) store.sessions.push(s);
    const target = at(layout(), dest?.id)?.id || layout().focus;
    if (open(s.id, where, target) && (options.text || options.files || options.board || options.pickSkills)) composer.attach(s.id, options);
    return s;
  }
  function close(g, sid = g.active, keyboard = false) {
    const l = layout();
    if (sid) {
      closed.push(sid);
      if (closed.length > 10) closed.shift();
    }
    return change(sid ? closeTab(l, sid) : removeGroup(l, g.id), keyboard);
  }
  function command(name, arg, gid = layout().focus, keyboard = true) {
    const l = layout(), g = at(l, gid), all = groups(l);
    if (name === 'reopenClosed') {
      while (closed.length && !session(closed.at(-1))) closed.pop();
      if (!closed.length || !open(closed.at(-1))) return false;
      closed.pop();
      return true;
    }
    if (!g) return false;
    if (name === 'closeTab') {
      if (docs.has(g.active)) { closeView(g.active); focusInput(); return true; }
      return close(g, g.active, keyboard);
    }
    if (name === 'splitRight' || name === 'splitDown') {
      const next = splitGroup(l, gid, name === 'splitDown' ? 'col' : 'row', 'after', group(freshId()));
      if (next === l) { say('无法拆分'); return false; }
      // No POST on split. The next committed action (choice, close, resize)
      // saves the layout; opening the picker never allocates a session.
      return change(next, true, false);
    }
    if (name === 'selectTab' || name === 'nextTab' || name === 'prevTab') {
      const { tabs } = g;
      if (name !== 'selectTab' && tabs.length < 2) return false;
      const i = name === 'selectTab' ? Number(arg) - 1 : (tabs.indexOf(g.active) + (name === 'nextTab' ? 1 : -1) + tabs.length) % tabs.length;
      return !!tabs[i] && open(tabs[i]);
    }
    if (all.length < 2) return false;
    if (name === 'focusNext' || name === 'focusPrev') {
      const i = (all.findIndex(x => x.id === gid) + (name === 'focusNext' ? 1 : -1) + all.length) % all.length;
      return change(focusGroup(l, all[i].id), true);
    }
    if (name === 'equalize') return change(equalize(l), keyboard);
    if (name === 'toggleZoom' && !temporary) return change({ ...l, focus: gid, zoom: l.zoom ? null : gid }, keyboard);
    return false;
  }

  function clearPreview() { preview?.remove(); preview = null; }
  document.addEventListener('dragend', () => { drag = null; clearPreview(); }, true);
  function drop(e, gid, el) {
    if (!e.dataTransfer.types.includes(MIME)) return;
    e.preventDefault();
    if (drag?.press) {
      if (Math.hypot(e.clientX - drag.press[0], e.clientY - drag.press[1]) < 12) return;
      drag.press = null;
    }
    const rect = el.getBoundingClientRect(), top = $('.strip', el).getBoundingClientRect().bottom;
    const zone = dropZone(rect, top, e.clientX, e.clientY, gid === drag?.fromGroup);
    const strip = zone === 'strip', tabs = strip ? $$('.strip .tab[data-sid]', el) : [];
    const boxes = tabs.map(t => t.getBoundingClientRect());
    const index = boxes.filter(r => e.clientX >= r.left + r.width / 2).length;
    if (e.type === 'dragover') {
      e.dataTransfer.dropEffect = 'move';
      if (!preview) { preview = element('dropZone'); document.body.append(preview); }
      const w = rect.width, h = rect.bottom - top;
      const x = boxes[index]?.left ?? boxes.at(-1)?.right ?? rect.left + 6;
      preview.classList.toggle('insertion', strip);
      Object.assign(preview.style, {
        left: `${strip ? x : rect.left + (zone === 'right' ? w / 2 : 0)}px`,
        top: `${strip ? rect.top + 5 : top + (zone === 'down' ? h / 2 : 0)}px`,
        width: `${strip ? 2 : ['left', 'right'].includes(zone) ? w / 2 : w}px`,
        height: `${strip ? 26 : ['up', 'down'].includes(zone) ? h / 2 : h}px`,
      });
      return;
    }
    clearPreview();
    let sid;
    try { sid = JSON.parse(e.dataTransfer.getData(MIME)).sessionId; } catch { return; }
    if (!session(sid)) return;
    const l = layout(), merge = strip || zone === 'center';
    const next = merge ? moveTab(l, sid, gid, strip ? index : undefined) : splitTab(l, sid, gid, zone, freshId());
    if (next === l) {
      if (groupOf(l, sid)?.id !== gid) say(merge ? '标签已满' : '无法拆分');
      return;
    }
    change(next, true);
  }

  async function click(action, el) {
    const pane = el.closest('.pane[data-group]');
    if (!pane) return false;
    const g = at(layout(), pane.dataset.group);
    if (!g) return false;
    const sid = el.closest('.tab')?.dataset.sid || g.active;
    if (action === 'show-chat') open(sid);
    else if (action === 'close-pane') close(g, sid);
    else if (action === 'new-pane' || action === 'land-new') {
      const pid = action === 'new-pane' ? session(g.active)?.project : el.dataset.id;
      if (pid) await newSession(pid, 'tab', { group: g.id, owner: g.active });
    } else if (action === 'land-tab') {
      const id = el.dataset.id;
      if (session(id)) { discardView(id); change(moveTab(layout(), id, g.id), true); }
    } else if (Object.hasOwn(projectViews, action)) await ctx.openProjectView(action, sid, +el.dataset.version || undefined);
    else {
      const cmd = { split: 'splitRight', 'split-down': 'splitDown', equalize: 'equalize', zoom: 'toggleZoom', 'next-group': 'focusNext' }[action];
      if (cmd) command(cmd, null, g.id, false);
      else if (await composer.click(action, el)) {
        if (action === 'agents') unavailableAgents(store);
      } else return transcript.click(action, el);
    }
    return true;
  }
  return { draw, update, delta: transcript.delta, click, attach: composer.attach, open, newSession, command,
    fit, focusInput, openView, closeView };
}
