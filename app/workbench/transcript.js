import { copyButton, diffLines, esc, icon, markdown } from './md.js';

const PAGE = 60;
const breaks = new WeakSet();
const utf8 = new TextEncoder();
function bounded(text, bytes) {
  if (text.length * 3 <= bytes) return text;
  const { read } = utf8.encodeInto(text, new Uint8Array(bytes));
  return text.slice(0, read);
}
function partsOf(m) {
  if (m.parts) return m.parts;
  const parts = (m.steps || []).map(step => step.type === 'thinking' || step.type === 'thinking_end'
    ? { ...step, kind: 'thinking', text: step.text || '' }
    : { ...step, kind: 'tool' });
  if (m.text) parts.push({ kind: 'text', text: m.text });
  return parts;
}

// The server owns redaction and final snapshots. Keep break out of the wire format.
export function reduceEvent(s, e) {
  const m = s?.botId ? s.messages.findLast(x => x.role === 'assistant') : s?.messages.at(-1);
  if (m?.role !== 'assistant') return false;
  const parts = m.parts ??= partsOf(m), at = e.at ?? Date.now();
  const active = kind => parts.findLast(p => p.kind === kind && p.key === e.key && p.end == null);
  function push(p) {
    if (parts.length >= 3000) return false;
    parts.push(p);
    return true;
  }
  function input(p) {
    if (e.target != null) p.target = Array.from(e.target).slice(0, 200).join('');
    if (e.edit) p.edit = { old: bounded(e.edit.old, 2048), new: bounded(e.edit.new, 2048) };
  }
  switch (e.type) {
    case 'break':
      breaks.add(m);
      return false;
    case 'text': {
      if (!e.text) return false;
      const tail = parts.at(-1);
      if (tail?.kind === 'text' && !breaks.has(m)) tail.text += e.text;
      else {
        if (!push({ kind: 'text', text: e.text })) return false;
        if (m.text) m.text += '\n\n';
      }
      breaks.delete(m);
      m.text = (m.text || '') + e.text;
      break;
    }
    case 'thinking': return push({ kind: 'thinking', key: e.key, text: '', at });
    case 'thinking_delta':
    case 'thinking_end': {
      const p = active('thinking');
      if (!p) return false;
      if (e.type === 'thinking_end') p.end = at;
      else p.text = bounded(p.text + e.text, 8192);
      break;
    }
    case 'tool_start': {
      const p = { kind: 'tool', key: e.key, name: e.name, at };
      input(p);
      return push(p);
    }
    case 'tool_input': {
      const p = active('tool');
      if (!p) return false;
      input(p);
      break;
    }
    case 'tool_end': {
      let p = active('tool');
      if (!p) {
        p = { kind: 'tool', key: e.key, name: e.name || '工具', at };
        if (!push(p)) return false;
      }
      p.end = at;
      if (e.output != null) p.output = bounded(e.output, 4096);
      if (e.error) p.error = true;
      if (m.waitKey != null && e.key === m.waitKey) { delete m.wait; delete m.waitKey; }
      break;
    }
    case 'usage': m.usage = e.usage; return false;
    case 'needs_user': m.wait = e.text; m.waitKey = e.key; break;
    case 'complete':
    case 'error':
      m.end = at;
      if (e.type === 'error') m.error = e.text;
      else m.stopped = !!e.stopped;
      for (const p of parts) {
        if (p.kind === 'text' || p.end != null) continue;
        p.end = at;
        if (m.stopped) p.interrupted = true;
      }
      // WP5 compares the previous status with the following updated event for attention.
      s.running = false;
      break;
    default: return false;
  }
  return true;
}

// Orca v1.4.304: tools/runs/NativeChatToolRun.tsx, native-chat-tool-run-label.ts.
const categories = [
  [/^(read|read_file|webfetch|读取.*)$/i, '读取', '个文件'],
  [/^(grep|glob|find|web_?search|search|搜索.*)$/i, '搜索', '次'],
  [/^(bash|shell|exec|command_execution|运行.*)$/i, '运行', '条命令'],
  [/^(edit|multiedit|write|notebookedit|file_change|apply_patch|编辑.*)$/i, '编辑', '个文件'],
  [/.*/, '调用', '个工具'],
];
const spinner = '<span class="turnSpinner" aria-hidden="true"></span>';
const arrow = `<span class="turnArrow">${icon('right')}</span>`;
const alert = `<span class="turnAlert">${icon('alert')}</span>`;
const activity = 'data-testid="activity-row"';
function disclosure(cls, key, label, body) {
  return `<details class="${cls}" data-part="${esc(key)}"><summary>${label}${arrow}</summary>${body}</details>`;
}
function toolState(tools, live) {
  if (tools.some(t => t.error || t.interrupted)) return alert;
  return live && tools.some(t => t.end == null) ? spinner : icon('check', 12);
}

// tools/lines/NativeChatToolLine.tsx, NativeChatToolOutput.tsx, tools/diffs/NativeChatDiffView.tsx.
function toolRun(tools, start, live) {
  const counts = categories.map(() => 0);
  const rows = tools.map((t, offset) => {
    const group = categories.findIndex(([pattern]) => pattern.test(t.name));
    counts[group]++;
    const target = esc(t.target || t.name || '工具');
    const label = `${toolState([t], live)}<span>${categories[group][1]}</span><code class="cut" title="${target}">${target}</code>` +
      (t.interrupted ? '<small>已中断</small>' : '');
    let body = '';
    if (t.edit) {
      const changes = ['old', 'new'].flatMap(field => t.edit[field]
        ? t.edit[field].split('\n').map(line => (field === 'old' ? '-' : '+') + line) : []);
      body += `<pre class="toolDiff"><code>${diffLines(changes.join('\n'))}</code></pre>`;
    }
    if (t.output) body += `<pre class="toolOutput${t.error ? ' turnAlert' : ''}">${esc(t.output)}</pre>`;
    return body ? disclosure('toolLine', `tool:${start + offset}:${t.key}`, label, body)
      : `<div class="toolLine turnRow">${label}</div>`;
  });
  const sentence = counts.map((n, i) => n ? `${categories[i][1]} ${n} ${categories[i][2]}` : '').filter(Boolean).join('、');
  const key = `run:${start}:${tools[0].key}`;
  return `<div ${activity}>${disclosure('toolRun', key, toolState(tools, live) + sentence, rows.join(''))}</div>`;
}

function elapsed(at, end = Date.now()) {
  const n = Math.max(0, Math.floor((end - at) / 1000)) || 0;
  return (n >= 60 ? `${Math.floor(n / 60)}m ` : '') + `${n % 60}s`;
}
function timer(at) {
  return `<time data-since="${Number(at)}">${elapsed(at)}</time>`;
}
function clock(at, beijing) {
  const d = new Date(at);
  if (beijing && Number.isFinite(+d)) return `<time>${new Date(+d + 28800000).toISOString().slice(11, 16)}</time>`;
  return Number.isFinite(+d) ? `<time>${[d.getHours(), d.getMinutes()].map(x => String(x).padStart(2, '0')).join(':')}</time>` : '';
}

// messages/reasoning/NativeChatReasoningDisclosure.tsx: no empty disclosure.
function thinking(p, i, live) {
  const label = p.end == null && live ? `思考中 ${timer(p.at)}` : `思考了 ${elapsed(p.at, p.end ?? p.at)}`;
  const row = p.text?.trim() ? disclosure('reasoning', `think:${i}:${p.key}`, label,
    `<div class="answer thoughtBody">${markdown(p.text)}</div>`) : label;
  return `<div class="thought" ${activity}>${row}</div>`;
}

// messages/notices/NativeChatNoticeRow.tsx and native-chat-failure-notice-text.ts.
function failureTitle(error) {
  if (/usage limit|rate.?limit|429|quota|额度/i.test(error)) return '额度用完';
  if (/认证失败|未登录|401|403|unauthoriz|forbidden|not (logged|signed) in|sign in|log.?in/i.test(error)) return '未登录';
  if (/未安装|not installed|command not found|spawn .*ENOENT/i.test(error)) return '未安装';
  if (/超时|超过一小时|timed?\s*out/i.test(error)) return '运行超时';
  if (/中断|interrupt|abort/i.test(error)) return '运行中断';
  return '运行失败';
}
function available(m, quotas) {
  const match = /try again in\s*~?\s*(\d+(?:\.\d+)?)\s*(min|hour|hr|h)/i.exec(m.error);
  const now = Date.now();
  const windows = quotas.filter(q => (!q.agent || q.agent === m.agent) && q.until > now);
  const exhausted = windows.filter(q => q.remaining === 0);
  const until = exhausted.length ? Math.max(...exhausted.map(q => q.until)) : windows[0]?.until;
  const minutes = Math.ceil(match ? Number(match[1]) * (/^h/i.test(match[2]) ? 60 : 1) : (until - now) / 60000);
  if (!(minutes > 0 && Number.isFinite(minutes))) return '';
  const h = Math.floor(minutes / 60), min = minutes % 60;
  return `<small>${h ? h + 'h' : ''}${min ? min + 'm' : ''} 后可用</small>`;
}
function notice(m, retry, quotas) {
  const title = failureTitle(m.error);
  return `<div class="turnNotice"><div class="turnRow">${alert}<strong>${title}</strong>${title === '额度用完' ? available(m, quotas) : ''}` +
    (retry ? '<button class="outline" data-do="retry">重试</button>' : '') + '</div>' +
    `<div class="cut">${esc(m.error.split(/\r?\n/, 1)[0])}</div>` +
    disclosure('errorDetail', 'error', '详情', `<pre>${esc(m.error)}</pre>`) + '</div>';
}

// conversation/turns/NativeChatWorkingStatus.tsx: one clock beneath the prompt;
// the settled clock reveals the process, never hides the final response.
export function turnHTML(m, live, last, quotas = [], beijing = false) {
  if (m.role === 'user') {
    const files = (m.files || []).map(f => `<small class="attachment">${icon('clip', 12)}${esc(f)}</small>`).join('');
    return `<div class="promptRow">${copyButton()}<div class="mine">${esc(m.text)}${files}</div></div>`;
  }
  const parts = partsOf(m);
  const skills = m.assembly?.replace(/^本轮装配：/, '').replace(/ · 新开干净上下文$/, '');
  let process = skills ? `<div class="turnRow" ${activity}>${esc(skills)}</div>` : '';
  const finalIndex = live ? -1 : parts.findLastIndex(p => p.kind === 'text');
  let answer = '';
  for (let i = 0; i < parts.length;) {
    const p = parts[i];
    if (p.kind === 'tool') {
      const start = i;
      while (parts[i]?.kind === 'tool') i++;
      process += toolRun(parts.slice(start, i), start, live);
      continue;
    }
    if (p.kind === 'thinking') process += thinking(p, i, live);
    if (p.kind === 'text' && !m.board) {
      const body = `<div class="answer">${markdown(p.text)}</div>`;
      if (i === finalIndex) answer = body;
      else process += body;
    }
    i++;
  }
  if (m.board) {
    const v = esc(m.board.version);
    answer = `<button class="fileLink" data-do="boards" data-version="${v}">${icon('file')}分镜.md · v${v}</button>`;
  }
  let html;
  if (live) {
    html = `<div class="turnRow">工作中 ${timer(m.at)}</div>` + process;
    if (!parts.length) html += `<div class="turnRow" role="status">${spinner}处理中</div>`;
  } else {
    const end = m.end ?? parts.reduce((n, p) => Math.max(n, p.end || 0), m.at);
    const duration = elapsed(m.at, end);
    const status = m.stopped ? `中断于 ${duration}` : m.error ? `${duration} 后失败` : `工作了 ${duration}`;
    html = process ? disclosure('turnWork', 'work', status, `<div class="workBody">${process}</div>`)
      : m.stopped || m.error ? `<div class="turnRow">${status}</div>` : '';
  }
  html += answer;
  if (m.boardError) html += '<small class="turnAlert">分镜未保存</small>';
  if (m.error) html += notice(m, last, quotas);
  if (m.wait && !m.stopped) html += `<small>${/未获许可/.test(m.wait) ? '未获许可' : '待选择'}</small>`;
  if (!live) html += `<div class="turnFoot">${m.text ? copyButton() : ''}${clock(m.end ?? m.at, beijing)}</div>`;
  return html;
}

// Preserve the existing project routes as well as the ordinary file preview.
async function file(ctx, s, raw) {
  const { path, preview } = await ctx.post('file', { id: s.id, path: raw });
  const name = path.split('/').pop();
  const view = /分镜.*\.md$/i.test(name) ? 'boards' : /\.(mp4|mov|webm|m4v)$/i.test(name) ? 'review'
    : /五端文案.*\.md$/i.test(name) ? 'copy' : null;
  if (s.project && view && ctx.openProjectView) return ctx.openProjectView(view, s.id);
  const { $, dialog } = await import('./ui.js');
  const shell = window.webkit?.messageHandlers?.autopub;
  const dlg = dialog(name, (preview != null ? `<pre class="filePreview">${esc(preview)}</pre>` : '') +
    `<input class="field" readonly value="${esc(path)}"><div class="row end">` +
    (shell ? '<button class="reveal">打开访达</button>' : '') +
    '<button class="outline">复制路径</button><button class="primary">完成</button></div>');
  if (shell) $('.reveal', dlg).onclick = () => shell.postMessage({ cmd: 'revealFile', path });
  $('.outline', dlg).onclick = async () => {
    try { await navigator.clipboard.writeText(path); ctx.say('已复制'); }
    catch { $('input', dlg).select(); ctx.say('复制失败'); }
  };
  $('.primary', dlg).onclick = () => dlg.close();
}

function selected(node) {
  const selection = document.getSelection();
  return selection?.rangeCount && !selection.isCollapsed && selection.getRangeAt(0).intersectsNode(node);
}
function renderRow(row, m, live, last, quotas, beijing) {
  // Include non-tail updates (parallel tool completions, same-length snapshots).
  // m.text covers all prose; compare boundaries without serializing the growing text again.
  const parts = m.parts?.map(p => p.kind === 'text' ? p.text.length : p) ?? m.steps;
  const stamp = JSON.stringify([m.role, m.at, parts, m.end, m.error, m.stopped, m.wait, live,
    m.error && last, m.assembly, m.board?.version, m.boardError, m.files, m.error && quotas]);
  if (row.stamp === stamp && row.text === m.text) return true;
  const { node } = row;
  if (selected(node)) return false;
  const open = new Set([...node.querySelectorAll('details[open]')].map(el => el.dataset.part));
  node.innerHTML = turnHTML(m, live, last, quotas, beijing);
  for (const el of node.querySelectorAll('details')) if (open.has(el.dataset.part)) el.open = true;
  row.stamp = stamp;
  row.text = m.text;
  return true;
}

// viewport/scroll/native-chat-autoscroll.ts, NativeChatJumpToLatest.tsx.
function onScroll(v) {
  const { root, jump } = v;
  if (!v.visible || !root.clientHeight) return;
  const distance = root.scrollHeight - root.clientHeight - root.scrollTop;
  if (distance > 48) v.follow = false;
  else if (distance <= 4) v.follow = true;
  const shown = !v.follow && distance > 48;
  if (jump.inert !== !shown) {
    jump.inert = !shown;
    jump.setAttribute('aria-hidden', String(!shown));
  }
}
function latest(v) {
  v.follow = true;
  v.root.scrollTop = v.root.scrollHeight;
  onScroll(v);
}

export function createTranscript(ctx) {
  const views = new Map(), seen = new Map(), copied = new WeakMap();
  let interval;

  // conversation/turns/use-native-chat-elapsed-seconds.ts: one visibility-gated clock.
  function tick() {
    if (document.hidden) return;
    for (const v of views.values()) {
      if (!v.visible || !ctx.session(v.id)?.running) continue;
      for (const t of v.lane.querySelectorAll('time[data-since]')) {
        if (!selected(t)) t.textContent = elapsed(+t.dataset.since);
      }
    }
  }
  function syncClock() {
    const active = [...views.values()].some(v => v.visible && ctx.session(v.id)?.running);
    if (active) interval ??= setInterval(tick, 1000);
    else { clearInterval(interval); interval = undefined; }
  }

  function paint(v, s, tailOnly = false) {
    if (!v?.visible || !s) return;
    const count = s.messages.length;
    if (!tailOnly) {
      const recent = Math.max(0, count - PAGE);
      v.first = v.rows.size ? Math.min(v.first, recent) : recent;
      v.earlier.hidden = !v.first;
      for (const [i, row] of v.rows) {
        if (i >= count) { row.node.remove(); v.rows.delete(i); }
      }
      v.deferred = false;
    }
    // Walk backwards so prepending history doesn't move any mounted turn.
    let next = null;
    for (let i = count - 1; i >= v.first; i--) {
      const last = i === count - 1, m = s.messages[i];
      let row = v.rows.get(i);
      if (!row) {
        const node = document.createElement('div');
        node.className = 'turn';
        node.dataset.msg = i;
        v.rows.set(i, row = { node });
        v.lane.insertBefore(node, next);
      }
      const live = (last || ctx.renderCard && m.role === 'assistant') && s.running && m.end == null && !m.stopped && !m.error;
      if (!ctx.renderCard?.(row, m, live) && !renderRow(row, m, live, last, ctx.store.quotas, !!s.botId)) v.deferred = true;
      next = row.node;
      if (tailOnly) break;
    }
    // viewport/new-rows/NativeChatNewRowsMarker.tsx. Keep the line until typing or leaving.
    const unread = v.rows.get(v.unread)?.node;
    if (unread && v.marker.nextSibling !== unread) unread.before(v.marker);
    seen.set(v.id, count);
    if (v.follow && !selected(v.lane)) latest(v);
    else onScroll(v);
    if (!tailOnly) syncClock();
  }
  function update(s) { paint(views.get(s.id), s); }
  function delta(id, e) {
    const s = ctx.session(id);
    if (!reduceEvent(s, e)) return;
    const v = views.get(id);
    if (!v?.visible) return;
    v.frame ??= requestAnimationFrame(() => {
      v.frame = undefined;
      const current = ctx.session(id);
      paint(v, current, current?.running && current.messages.at(-1)?.role === 'assistant' && v.rows.has(current.messages.length - 1));
    });
  }
  function selectionChanged() {
    if (!document.getSelection()?.isCollapsed) return;
    for (const v of views.values()) if (v.deferred && v.visible) paint(v, ctx.session(v.id));
  }
  function show(id) {
    const v = views.get(id), s = ctx.session(id);
    if (!v || v.visible || !s) return;
    v.visible = true;
    v.marker.remove();
    v.unread = seen.get(id) < s.messages.length ? seen.get(id) : undefined;
    paint(v, s);
    if (v.follow && v.marker.isConnected) {
      const offset = v.marker.getBoundingClientRect().top - v.root.getBoundingClientRect().top;
      if (offset < 0) v.root.scrollTop += offset;
      onScroll(v);
    }
  }
  function hide(id) {
    const v = views.get(id);
    if (!v) return;
    v.visible = false;
    cancelAnimationFrame(v.frame);
    v.frame = undefined;
    syncClock();
  }
  function unmount(id) {
    const v = views.get(id);
    if (!v) return;
    hide(id);
    v.observer.disconnect();
    v.listeners.abort();
    v.root.replaceChildren();
    views.delete(id);
    if (!views.size) document.removeEventListener('selectionchange', selectionChanged);
  }
  function mount(root, id) {
    if (views.get(id)?.root === root) return;
    unmount(id);
    root.innerHTML = '<div class="lane"><button hidden data-do="earlier">更早</button></div>' +
      `<button class="jumpLatest" data-do="latest" title="回到最新" aria-label="回到最新" inert aria-hidden="true">${icon('down', 16)}</button>`;
    const lane = root.firstElementChild, jump = root.lastElementChild;
    const marker = document.createElement('div');
    marker.className = 'newRows';
    marker.setAttribute('role', 'separator');
    marker.textContent = '新消息';
    const v = { id, root, lane, marker, jump, earlier: lane.firstElementChild, rows: new Map(),
      listeners: new AbortController(), follow: true, visible: false };
    views.set(id, v);
    const signal = v.listeners.signal;
    jump.onpointerdown = e => e.preventDefault();
    root.addEventListener('scroll', () => onScroll(v), { passive: true, signal });
    root.addEventListener('toggle', () => onScroll(v), { capture: true, signal });
    root.closest('[data-pane]')?.addEventListener('beforeinput', () => {
      v.unread = undefined;
      marker.remove();
    }, { signal });
    document.addEventListener('selectionchange', selectionChanged);
    v.observer = new ResizeObserver(() => {
      if (v.visible && root.clientHeight) v.follow ? latest(v) : onScroll(v);
    });
    v.observer.observe(root);
    if (!root.closest('[hidden]')) show(id);
  }

  // messages/actions/NativeChatCopyButton.tsx: inline acknowledgement, reset on repeat.
  async function copy(el, text) {
    try { await navigator.clipboard.writeText(text); }
    catch { ctx.say('复制失败'); return; }
    clearTimeout(copied.get(el));
    const label = el.dataset.do === 'copy-code' ? '复制代码' : '复制消息';
    function set(title, glyph) {
      el.title = title;
      el.setAttribute('aria-label', title);
      el.innerHTML = icon(glyph);
    }
    set('已复制', 'check');
    copied.set(el, setTimeout(() => set(label, 'copy'), 1500));
  }
  async function click(action, el) {
    const id = ctx.viewId ?? el.closest('[data-pane]')?.dataset.pane;
    const v = views.get(id);
    if (!v || !v.root.contains(el)) return false;
    const s = ctx.session(id);
    if (!s) return false;
    const i = Number(el.closest('.turn')?.dataset.msg);
    if (action === 'latest') latest(v);
    else if (action === 'earlier') {
      if (!v.first) return true;
      const anchor = v.rows.get(v.first).node;
      const before = anchor.getBoundingClientRect().top;
      v.first = Math.max(0, v.first - PAGE);
      v.follow = false;
      paint(v, s);
      v.root.scrollTop += anchor.getBoundingClientRect().top - before;
      onScroll(v);
    } else if (action === 'copy-message') await copy(el, s.messages[i].text);
    else if (action === 'copy-code') await copy(el, el.closest('.codeBlock').querySelector('code').textContent);
    else if (action === 'retry') {
      const user = s.messages.findLast(m => m.role === 'user');
      if (user && i === s.messages.length - 1 && s.messages[i].error && !s.running && !el.disabled) {
        el.disabled = true;
        try { await ctx.post('send', { id, text: user.text, files: user.files || [] }); }
        finally { el.disabled = false; }
      }
    } else if (action === 'file') await file(ctx, s, el.dataset.path);
    else return false;
    return true;
  }
  return { mount, update, delta, show, hide, unmount, click };
}
