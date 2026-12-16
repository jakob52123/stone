import { $, $$, btn, chevron, dialog, esc, ic, labels, logo, pathInput, post, projectStates,
  projectTones, readError, safeURL, say, skeleton, svg, test } from './ui.js';
import { chat, projectViews } from './chat.js';
import { openAgentLaunch } from './agent-picker.js';
import { focusedSession, groupOf, legacyLayout, migrate, openSessions, visibleSessions } from './layout-model.js';
import { palette } from './palette.js';
import { mount as settings, help } from './settings.js';
import { bot } from './bot.js';
import { mount as assets } from './mod-assets.js';
import { mount as memory } from './mod-memory.js';
import { mount as accounts, needsLogin } from './mod-accounts.js';
import { mount as acp } from './mod-acp.js';
import { mount as planned, mountList, plainPreview } from './mod-bots.js';
import { mount as reports } from './mod-retro.js';
import { mount as works } from './mod-works.js';
import { mount as capture } from './mod-capture.js';
import { moduleApi, signed, shortError } from './auth.js';

const bridge = window.webkit?.messageHandlers?.autopub;
const send = (cmd, body) => bridge?.postMessage({ cmd, ...body });
const nativeState = { appearance: 'system' };
window.__wbNative = state => {
  Object.assign(nativeState, state);
  window.dispatchEvent(new Event('wb-native'));
};
if (bridge) {
  document.documentElement.classList.add('native');
  const controls = 'button,input,textarea,select,label,a,summary,dialog,[contenteditable],[draggable=true],' +
    '[role=button],[role=tab],[role=separator],.seam,#sideGrip,#assetGrip';
  document.addEventListener('mousedown', e => {
    if (e.button !== 0 || e.ctrlKey || !e.target.closest('#shell') || e.target.closest(controls)) return;
    // Include gutters and the empty row above a page when the sidebar is folded.
    if (e.clientY >= $('#chrome').getBoundingClientRect().bottom &&
        !e.target.closest('.strip,.botHead,.pageTitle,.docHead')) return;
    // AppKit can consume mouseup during performDrag; don't wait for dblclick.
    e.preventDefault();
    send(e.detail === 2 ? 'zoomWindow' : 'dragWindow');
  }, true);
}
function openExternal(raw) {
  const url = safeURL(raw);
  if (!url) return;
  if (bridge) send('openExternal', { url });
  else window.open(url, '_blank', 'noopener,noreferrer');
}
const store = { projects: [], sessions: [], agents: [], quotas: [], drafts: {}, choices: {} };
let l = migrate(), ready = false, v2 = false, deferred, section = null, moduleCleanup, panelCleanup, generation = 0;
const layout = () => l;
const session = id => store.sessions.find(s => s.id === id);
const project = id => store.projects.find(p => p.id === id);
const current = () => focusedSession(l);
const shown = new Set(), more = new Set(), pendingSeen = new Set();
const history = [];
let offset = -1, navigating = false, queued = Promise.resolve();
function saveLayout() {
  if (!ready || !$('#offline').hidden) return;
  // While a v1 server is still running, serialize its representable subset only.
  const data = structuredClone(v2 ? l : legacyLayout(l));
  queued = queued.then(() => post('layout', data)).catch(() => {
    if (!$('#offline').hidden) return; // Replayed with the latest layout on reconnect.
    say('布局未保存', 'error');
  });
  return queued;
}
function historyPush(dest) {
  if (!dest || navigating || history[offset] === dest) return;
  history.splice(++offset);
  history.push(dest);
  arrows();
}
function arrows() {
  $('[data-do=back]').disabled = offset < 1;
  $('[data-do=forward]').disabled = offset >= history.length - 1;
}
async function navigate(step) {
  const dest = history[offset + step];
  if (!dest || navigating) return;
  navigating = true;
  try {
    if (dest === 'bot') openBot();
    else if (Object.hasOwn(sections, dest)) await openSection(dest);
    else if (dest.includes(':')) {
      const [name, owner, version] = dest.split(':');
      await openProjectView(name, owner, +version || undefined);
    } else select(dest);
    offset += step;
    arrows();
  } finally { navigating = false; }
}
function seen() {
  if (document.hidden || !ready) return;
  if (l.bot) return bots.markSeen();
  if (section) return;
  for (const id of visibleSessions(l)) {
    if (session(id)?.status !== 'unread' || pendingSeen.has(id)) continue;
    const pane = $(`[data-pane="${CSS.escape(id)}"]`);
    if (pane && !pane.getClientRects().length) continue;
    pendingSeen.add(id);
    post('seen', { id }).catch(() => say('标记失败')).finally(() => pendingSeen.delete(id));
  }
}
function onFocus(id) {
  if (section || l.bot) return;
  historyPush(id);
  seen();
}
function showProject() {
  if (!section && !l.bot) return;
  clearSection();
  bots.leave();
  l.bot = false;
  view();
  saveLayout();
}
function select(id) {
  const s = session(id);
  if (!s) return;
  showProject();
  if (l.ui.foldedProjects.includes(s.project)) foldProject(s.project);
  // Returning from a module can reopen the already-active tab (no focus change).
  if (panes.open(id, 'tab') !== false) onFocus(id);
}
function openBot() {
  for (const video of $$('#project video')) video.pause();
  clearSection();
  l.bot = true;
  view();
  saveLayout();
  historyPush('bot');
}
async function newSession(pid, options = {}) {
  showProject();
  if (l.ui.foldedProjects.includes(pid)) foldProject(pid);
  return panes.newSession(pid, 'tab', options);
}
async function openSession(projectId, prefill = {}) {
  const options = typeof prefill === 'string' ? { text: prefill } : prefill;
  if (!options.resume) return newSession(projectId, options);
  const last = store.sessions.filter(s => s.project === projectId && s.messages.length)
    .sort((a, b) => b.updated - a.updated)[0];
  if (last) select(last.id);
  else await newSession(projectId);
  const list = await moduleApi('GET', '/api/wb/boards/list?projectId=' + projectId);
  if (list.versions.length && session(current())?.project === projectId) await openProjectView('boards');
}
function relative(ms) {
  const age = Math.max(0, (Date.now() - ms) / 60000);
  return age < 1 ? '刚刚' : age < 60 ? `${Math.floor(age)} 分钟` :
    age < 1440 ? `${Math.floor(age / 60)} 小时` : `${Math.floor(age / 1440)} 天`;
}
function statusbar() {
  const items = store.quotas.filter(q => q.until > Date.now() && Number.isFinite(q.remaining));
  $('#quotas').innerHTML = !items.length ? '' : '<span>剩余额度</span>' + items.map(q =>
    `<span class="row quota">${logo(q.agent, 12)}${esc(labels[q.agent] || q.agent)}<span class="track"><i></i></span>${q.remaining}% ${esc(q.period)}</span>`
  ).join('');
  $$('#quotas .track i').forEach((bar, i) => { bar.style.width = `${Math.max(0, Math.min(100, items[i].remaining))}%`; });
}
function foldProject(id) {
  const folded = new Set(l.ui.foldedProjects);
  if (!folded.delete(id)) {
    if (folded.size >= 200) return say('折叠已达上限');
    folded.add(id);
  }
  l.ui.foldedProjects = [...folded];
  sidebar();
  saveLayout();
}
function sidebar() {
  const groups = $('#groups'), opened = new Set(openSessions(l));
  const focused = !section && !l.bot && current(), visible = new Set(section ? [] : visibleSessions(l));
  groups.innerHTML = store.projects.map(p => {
    const all = store.sessions.filter(s => s.project === p.id && (s.messages.length || opened.has(s.id)))
      .sort((a, b) => b.updated - a.updated);
    const closed = l.ui.foldedProjects.includes(p.id);
    const important = s => s.status !== 'idle' || opened.has(s.id) || shown.has(s.id);
    let quota = 5 - all.filter(important).length;
    const rows = all.filter(s => more.has(p.id) || important(s) || quota-- > 0);
    const state = all.some(s => s.status !== 'idle');
    return `<section class="group" ${test('project-group')}><div class="projectLine"><button ${test('project-row')}
      data-do="fold" data-id="${p.id}" aria-expanded="${!closed}" title="${esc(p.path)}"><span data-part="monogram">${esc(Array.from(p.name)[0])}</span><span class="projectName cut">${esc(p.name)}</span>${closed && state ? '<span data-part="fold-dot"></span>' : ''}<span data-part="chevron">${chevron(12)}</span></button>${btn('plus', '新会话 ⌘N', 'new-project', `data-id="${p.id}" aria-haspopup="dialog" aria-expanded="false"`, 14)}</div>` +
      (closed ? '' : rows.map(s => {
        shown.add(s.id);
        const active = s.id === focused;
        const { state, label, path } = projectStates[{ working: 'busy', needs: 'ask', unread: 'unread', idle: 'done' }[s.status]];
        const preview = plainPreview(s.title);
        const title = [preview, labels[s.agent] || '未选择', s.options?.model || s.model, label].filter(Boolean).join(' · ');
        return `<button ${test('session-row')} class="session ${visible.has(s.id) ? 'visible' : s.status === 'idle' ? 'quiet' : ''}"
          draggable="true" data-do="select" data-id="${s.id}" title="${esc(title)}" ${active ? 'aria-current="true"' : ''}>
          <span data-part="agent-icon" class="${['codex', 'pi'].includes(s.agent) ? 'monoAgent' : ''}">${logo(s.agent, 14)}</span><span class="sessionTitle cut">${esc(preview)}</span><span class="statusSlot" ${test('status-dot')} data-state="${state}">${
            path ? `<span>${svg(`<path d="${path}" stroke-width="2"/>`, 12)}${label}</span>` : `<time>${relative(s.updated)}</time>`
          }</span></button>`;
      }).join('') + (rows.length < all.length ? `<button class="moreSessions" data-do="more" data-id="${p.id}">${chevron(16)}展开 ${all.length - rows.length}</button>` : '')) + '</section>';
  }).join('');
  $$('[data-part=monogram]', groups).forEach((n, i) => {
    const [light, dark] = projectTones[i % projectTones.length];
    n.style.setProperty('--tone', light);
    n.style.setProperty('--tone-dark', dark);
  });
  $('#panel').dataset.project = session(focused)?.project || '';
  bots.row();
}
$('#groups').ondragstart = e => {
  const row = e.target.closest('.session');
  if (!row) return;
  const sessionId = row.dataset.id, fromGroup = groupOf(l, sessionId)?.id ?? null;
  e.dataTransfer.setData('application/x-workbench-tab', JSON.stringify({ sessionId, fromGroup }));
  e.dataTransfer.effectAllowed = 'move';
};
const toast = message => say(/[。；]|[\u4e00-\u9fff]{8}|Error|ENOENT|fetch/i.test(message) ? shortError(message) : message);
const reportError = e => say(shortError(e.message), 'error');
function accountIndicator(platforms) {
  const nav = $('[data-testid="nav-accounts"]'), dot = $('.accountDot', nav);
  if (!platforms.some(needsLogin)) dot?.remove();
  else if (!dot) nav.insertAdjacentHTML('beforeend', '<span class="accountDot end" data-testid="nav-accounts-dot" aria-label="需要登录"></span>');
}
const moduleCtx = { api: moduleApi, toast, shortError, openSession, capture, privateMedia: true, pick: pathInput,
  accountIndicator, relative, openReport: id => openSection('reports', true, id),
  botChoices: () => store.choices, botAgents: () => store.agents,
  projects: () => store.projects, attach: (id, items) => panes.attach(id, items),
  openExternal: raw => { if (!store.demo) openExternal(raw); },
  native: !!bridge, nativeState, send, refreshPatrol: () => bots.refresh(true) };
const ctx = { store, layout, session, project, saveLayout, sidebar, onFocus, post, say, moduleCtx, openProjectView, openSection };
const panes = chat(ctx), bots = bot(ctx);
const botList = $('#plannedBots');
const plannedBot = (host, ctx) => planned(host, { ...ctx, botList, botId: section });
const topics = async (el, ctx) => (await import('./mod-topics.js')).mount(el, ctx);
const sections = { topics, assets, accounts, memory, topic: plannedBot, retro: plannedBot, reports, settings };
const commands = { bot: '运营 Bot', topic: '选题 Bot', retro: '复盘 Bot', reports: '复盘报告', works: '最近作品',
  acp: 'Agent 设置 · ACP', inbox: '项目收件箱', ...projectViews, topics: '选题', assets: '素材', accounts: '账号', memory: '记忆', settings: '设置' };
mountList(botList, { ...moduleCtx, patrolSummary: bots.summary }, id => dispatch(id))
  .then(dispose => window.addEventListener('pagehide', dispose, { once: true }))
  .catch(() => say('计划加载失败', 'error'));

// /resume belongs above the active composer, not in the sidebar.
async function picker(name) {
  const dock = !section && !l.bot && name === 'works' && $(`[data-pane="${current()}"] .dock`);
  const host = document.createElement('div');
  const life = new AbortController();
  const modal = !dock && $('#dialog');
  let dispose;
  function dismiss() {
    life.abort();
    dispose?.();
    if (modal && modal.contains(host)) modal.close();
    host.remove();
  }
  if (dock) {
    dock.prepend(host);
    host.className = 'workPicker';
    document.addEventListener('pointerdown', e => { if (!host.contains(e.target)) dismiss(); }, { capture: true, signal: life.signal });
  } else {
    modal.replaceChildren(host);
    modal.showModal();
    modal.addEventListener('close', () => { if (!modal.open) dismiss(); }, { signal: life.signal });
    modal.addEventListener('click', e => { if (e.target === modal) dismiss(); }, { signal: life.signal });
  }
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !e.isComposing) dismiss(); }, { signal: life.signal });
  try {
    dispose = await (name === 'works' ? works : acp)(host, { ...moduleCtx,
      openSession: (...args) => { dismiss(); return openSession(...args).catch(reportError); } });
    if (!host.isConnected) dismiss();
    else $('.workChoice', host)?.focus({ preventScroll: true });
  } catch (e) { dismiss(); throw e; }
}
async function openProjectView(name, id = current(), version) {
  if (!session(id)?.project) {
    if (!store.projects.length) return say('未选项目');
    if (store.projects.length > 1) {
      const picker = dialog('选择项目', store.projects.map(p =>
        `<button class="option" data-project="${p.id}">${ic('folder', 14)}${esc(p.name)}</button>`).join(''));
      for (const b of $$('button', picker)) b.onclick = async () => {
        picker.close();
        try { await newSession(b.dataset.project); await openProjectView(name); } catch (e) { reportError(e); }
      };
      return;
    }
    await newSession(store.projects[0].id);
    id = current();
  }
  if (section || l.bot || id !== current()) select(id);
  if (name === 'inbox') {
    const pid = session(id).project;
    const { items } = await moduleApi('GET', '/api/wb/bots/inbox?projectId=' + pid);
    const picker = dialog('项目收件箱', items.map((item, i) =>
      `<button class="option" data-index="${i}">${esc(item.title)}<small>${esc(item.period)}</small></button>`).join(''));
    for (const b of $$('button', picker)) b.onclick = () => {
      picker.close();
      const item = items[b.dataset.index];
      openSession(pid, [item.title, item.evidence, ...item.assets.map(a => a.title)].join('\n')).catch(reportError);
    };
    return;
  }
  await panes.openView(name, id, version);
  historyPush(`${name}:${id}:${version || ''}`);
}
function clearSection() {
  moduleCleanup?.();
  moduleCleanup = null;
  section = null;
  $('#module').replaceChildren();
}
async function openSection(name, record = true, target) {
  if (name === 'works' || name === 'acp') return picker(name);
  for (const video of $$('#project video')) video.pause();
  bots.leave();
  clearSection();
  section = name;
  l.bot = false;
  view();
  saveLayout();
  if (name === 'reports') {
    botList.dataset.active = 'retro';
    botList.dispatchEvent(new Event('refresh'));
  }
  const host = document.createElement('div');
  host.className = 'col grow';
  host.dataset.section = name;
  $('#module').append(host);
  let cleanup;
  moduleCleanup = () => {
    cleanup?.();
    if (name === 'reports') {
      delete botList.dataset.active;
      botList.dispatchEvent(new Event('refresh'));
    }
  };
  if (record) historyPush(name);
  try {
    const destination = name === 'accounts' ? { platform: target } : { workUrl: target };
    cleanup = await sections[name](host, { ...moduleCtx, ...destination });
    if (!host.isConnected) { cleanup?.(); return; }
    if (name === 'assets' && target) host.querySelector(`[data-id="${CSS.escape(target)}"]`)?.click();
  } catch (error) {
    if (host.isConnected) readError(host, '加载失败', error, () => openSection(name, false, target));
  }
}
// Orca right-sidebar/layout/{right-sidebar-width,use-window-width}.ts: reserve 320px.
function fit(width = l.ui.sideWidth) {
  const side = l.ui.sideFolded ? 0 : width;
  const panel = l.ui.panelOpen ? Math.min(350, Math.max(260, innerWidth - side - 332)) : 0;
  document.documentElement.style.setProperty('--w', width + 'px');
  document.documentElement.style.setProperty('--pw', (panel || 350) + 'px');
  $('#shell').classList.toggle('fold', l.ui.sideFolded);
  $('#shell').classList.toggle('autofold', !!side && innerWidth - side - panel < 332);
  if (ready) panes.fit();
}
async function renderPanel() {
  const host = $('#panel'), rev = ++generation;
  host.hidden = !l.ui.panelOpen;
  $('#toggle').setAttribute('aria-expanded', String(!host.hidden));
  panelCleanup?.();
  panelCleanup = null;
  fit();
  seen();
  if (!host.hidden) {
    const cleanup = await assets(host, moduleCtx);
    if (rev === generation) panelCleanup = cleanup;
    else cleanup();
  }
}
function view() {
  for (const nav of $$('#nav [data-do],.sideFoot [data-do]')) {
    nav.classList.toggle('active', nav.dataset.do === section);
    if (nav.dataset.do === section) nav.setAttribute('aria-current', 'page');
    else nav.removeAttribute('aria-current');
  }
  $('#module').hidden = !section;
  $('#project').hidden = !!section || l.bot;
  $('#other').hidden = !l.bot;
  if (l.bot) bots.open();
  else if (!section) panes.draw();
  sidebar();
}
function launchProject(pid, initial = '') {
  const trigger = $(`#groups [data-do=new-project][data-id="${CSS.escape(pid)}"]`);
  return openAgentLaunch(trigger, store, options => newSession(pid, options), reportError, initial);
}
function chooseProject(launch = false) {
  const pid = session(current())?.project;
  if (pid || store.projects.length === 1) return (launch ? launchProject : newSession)(pid || store.projects[0].id);
  if (!store.projects.length) return action('add');
  const d = dialog('选择项目', store.projects.map(p =>
    `<button class="option" data-do="${launch ? 'new-project' : 'choose-project'}" data-id="${p.id}">${ic('folder', 14)}${esc(p.name)}</button>`
  ).join(''));
  $('button', d)?.focus();
}
async function search() {
  const entries = { ...commands }, notes = new Map();
  try {
    const { groups } = await moduleApi('GET', '/api/wb/memory/list');
    for (const group of groups) for (const item of group.items) {
      const key = `memory:${item.project}:${item.id}`;
      entries[key] = `${item.title} · ${item.path}`;
      notes.set(key, item);
    }
  } catch { /* Keep other commands available even if a memory source fails. */ }
  palette({ commands: entries, store, api: moduleApi, projectName: project(session(current())?.project)?.name,
    choose: (key, id) => notes.has(key) ? openNote(notes.get(key)).catch(reportError) : dispatch(key, id) });
}
async function openNote(note) {
  await openSection('memory');
  const list = $('#module .memoList');
  if (!list) return;
  // The memory module loads asynchronously and owns all editor permissions.
  const observer = new MutationObserver(selectNote);
  function selectNote() {
    if ($('.wbSkeleton', list)) return;
    observer.disconnect();
    const matches = $$('.memoRow', list).filter(row => $('small', row).title === note.path && $('.grow', row).title === note.title);
    if (matches.length === 1) $('[data-testid=memory-open]', matches[0]).click();
  }
  observer.observe(list, { childList: true });
  selectNote();
}
async function action(name, id, el) {
  if (el?.dataset.botAction) return bots.action(el);
  if (el?.closest('#dialog')) $('#dialog').close();
  if (el && await panes.click(name, el)) return;
  if (Object.hasOwn(sections, name) || name === 'works' || name === 'acp') return openSection(name);
  if (Object.hasOwn(projectViews, name) || name === 'inbox') return openProjectView(name);
  switch (name) {
    case 'add': {
      const path = await pathInput('folder');
      if (!path) return;
      const p = await post('projects', { path });
      if (!project(p.id)) store.projects.push(p);
      return newSession(p.id);
    }
    case 'panel':
      l.ui.panelOpen = !l.ui.panelOpen;
      saveLayout();
      return renderPanel();
    case 'side':
      l.ui.sideFolded = !l.ui.sideFolded;
      fit();
      seen();
      saveLayout();
      return;
    case 'asset-result': return openSection('assets', true, id);
    case 'select': return select(id);
    case 'bot': return openBot();
    case 'new-publish': openBot(); return bots.openForm();
    case 'new-project': return id ? launchProject(id) : chooseProject(true);
    case 'choose-project': return id ? newSession(id) : chooseProject();
    case 'fold': return foldProject(id);
    case 'more': more.add(id); return sidebar();
    case 'search': return search();
    case 'back': return navigate(-1);
    case 'forward': return navigate(1);
    case 'help': return help({ native: !!bridge, send, openExternal });
  }
}
function dispatch(name, id, el) {
  if (!ready) { deferred = { name, id, el }; return; }
  action(name, id, el).catch(reportError);
}
document.addEventListener('click', e => {
  const el = e.target.closest('[data-do],[data-bot-action]');
  if (el) dispatch(el.dataset.do, el.dataset.id, el);
});
const nativeCommands = { settings: 'settings', toggleSide: 'side', togglePanel: 'panel', openSession: 'select', newSession: 'new-project' };
window.__wbCommand = (name, arg) => {
  if (Object.hasOwn(nativeCommands, name) && !$('dialog[open]')) dispatch(nativeCommands[name], arg);
};
// Orca v1.4.304 src/shared/keybindings/definitions-core-1..4.ts. WP5 maps 1–9 to tabs.
const shortcuts = {
  k: 'search', b: 'side', l: 'panel', t: 'choose-project', n: 'new-project', ',': 'settings',
  d: 'splitRight', 'shift+d': 'splitDown', w: 'closeTab', 'shift+t': 'reopenClosed',
  ']': 'focusNext', '[': 'focusPrev', 'shift+]': 'nextTab', 'shift+[': 'prevTab',
  'shift+enter': 'toggleZoom', 'alt+arrowleft': 'back', 'alt+arrowright': 'forward', r: 'reserve',
};
document.addEventListener('keydown', e => {
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || $('dialog[open]')) return;
  const key = ({ BracketLeft: '[', BracketRight: ']', Comma: ',' })[e.code] ||
    ({ '{': '[', '}': ']' })[e.key] || e.key.toLowerCase();
  let command;
  if (e.ctrlKey && !e.metaKey && !e.altKey && key === 'tab') command = e.shiftKey ? 'prevTab' : 'nextTab';
  else if (e.metaKey && !e.ctrlKey || e.ctrlKey && !e.metaKey && key === 'k') {
    const chord = (e.altKey ? 'alt+' : '') + (e.shiftKey ? 'shift+' : '') + key;
    command = /^[1-9]$/.test(chord) ? 'selectTab' : shortcuts[chord];
  }
  if (ready && e.target.dataset?.do === 'new-project' && !e.metaKey && !e.ctrlKey && !e.altKey &&
      (key === 'arrowdown' || (e.key.length === 1 && e.key !== ' '))) {
    e.preventDefault();
    return launchProject(e.target.dataset.id, e.key.length === 1 ? e.key : '');
  }
  if (!command) return;
  e.preventDefault();
  if (command === 'reserve') return;
  if (['search', 'side', 'panel', 'choose-project', 'new-project', 'settings', 'back', 'forward'].includes(command)) return dispatch(command);
  if (!ready || section || l.bot) return;
  const handled = panes.command(command, command === 'selectTab' ? Number(key) : undefined);
  if (command === 'closeTab' && handled === false && bridge) send('closeWindow');
});
document.addEventListener('visibilitychange', seen);
window.addEventListener('resize', () => { fit(); seen(); });
$('#chrome').insertAdjacentHTML('beforeend', btn('side', '切换侧栏 ⌘B', 'side') + btn('left', '后退 ⌘⌥←', 'back') + btn('right', '前进 ⌘⌥→', 'forward'));
arrows();
$('#nav').innerHTML = `<button class="nav" id="search" data-do="search" title="搜索 ⌘K">${ic('search')}搜索<small class="end">⌘K</small></button>
  <button class="nav" data-do="topics" data-testid="nav-topics">${ic('list')}选题</button>
  <button class="nav" data-do="assets" data-testid="nav-assets">${ic('image')}素材</button>
  <button class="nav" data-do="accounts" data-testid="nav-accounts">${ic('user')}账号</button>`;
$('.sideFoot').innerHTML = btn('settings', '设置 ⌘,', 'settings', '', 14) + btn('help', '帮助', 'help', '', 14);
$('#toggle').innerHTML = ic('panel');
$('#projectHead').insertAdjacentHTML('beforeend', '<span class="end"></span>' + btn('plus', '添加项目', 'add'));
$('#offline').innerHTML = ic('triangleAlert', 12) + '未连接';
$('#groups').innerHTML = skeleton(6);
$('#project').innerHTML = skeleton(8);
$('#sideGrip').onpointerdown = e => {
  if (!ready || e.button || !e.isPrimary) return;
  e.preventDefault();
  const grip = e.currentTarget, start = l.ui.sideWidth;
  let width = start;
  grip.setPointerCapture(e.pointerId);
  grip.onpointermove = ev => {
    if (ev.pointerId !== e.pointerId) return;
    width = Math.round(Math.max(220, Math.min(500, start + ev.clientX - e.clientX)));
    grip.classList.add('dragging');
    fit(width);
  };
  grip.onlostpointercapture = () => {
    grip.onpointermove = grip.onlostpointercapture = null;
    grip.classList.remove('dragging');
    if (width === start) return;
    l.ui.sideWidth = width;
    seen();
    saveLayout();
  };
};
let badgeCount;
function badge() {
  const count = store.sessions.filter(s => ['unread', 'needs'].includes(s.status)).length;
  if (count === badgeCount) return;
  badgeCount = count;
  if (bridge) send('badge', { count });
  else document.title = count ? `(${count}) 磐石` : '磐石';
}
let retryDelay = 1500, dismissReconnect;
function disconnected() {
  if ($('#offline').hidden) dismissReconnect = say('重连中', 'warning');
  $('#offline').hidden = false;
  setTimeout(connect, retryDelay);
  retryDelay = Math.min(15000, retryDelay * 2);
}
async function connect() {
  try {
    const events = new EventSource(await signed('/api/workbench/events'));
    events.onmessage = receive;
    events.onerror = () => { events.close(); disconnected(); };
  } catch { disconnected(); }
}
function receive({ data }) {
  const m = JSON.parse(data);
  if (m.type === 'snapshot') {
    const { layout: serverLayout, type, ...snapshot } = m;
    Object.assign(store, snapshot);
    v2 = serverLayout?.v === 2;
    retryDelay = 1500;
    $('#offline').hidden = true;
    dismissReconnect?.();
    dismissReconnect = null;
    statusbar();
    badge();
    // Orca startup-ui-hydration.ts: hydrate once. Reconnect must not move local focus.
    if (ready) {
      sidebar();
      for (const s of store.sessions) panes.update(s);
      saveLayout();
    } else {
      l = migrate(serverLayout, store.sessions.map(s => s.id));
      $('#project').replaceChildren();
      ready = true;
      view();
      renderPanel().catch(reportError);
      historyPush(l.bot ? 'bot' : current());
      if (deferred && (!deferred.el || deferred.el.isConnected)) dispatch(deferred.name, deferred.id, deferred.el);
      deferred = null;
    }
    seen();
    bots.refresh();
    document.dispatchEvent(new CustomEvent('wb-bot', { detail: {} }));
  } else if (m.type === 'bot') {
    document.dispatchEvent(new CustomEvent('wb-bot', { detail: m }));
    if (m.session) botList.dispatchEvent(new Event('refresh'));
  } else if (m.type === 'quotas') {
    store.quotas = m.quotas;
    statusbar();
  } else if (m.type === 'projects') {
    store.projects = m.projects;
    sidebar();
  } else if (m.type === 'event') panes.delta(m.id, m.event);
  else if (m.type === 'updated') {
    const s = m.session, prev = session(s.id);
    if (prev?.status === 'working' && ['unread', 'needs'].includes(s.status)) {
      send('attention', { sessionId: s.id, title: s.title, status: s.status });
    }
    if (prev) store.sessions[store.sessions.indexOf(prev)] = s;
    else store.sessions.push(s);
    badge();
    sidebar();
    panes.update(s);
    seen();
  }
}
connect();
setInterval(() => {
  if (!document.hidden && ready) {
    statusbar();
    bots.refresh();
  }
}, 12000);
