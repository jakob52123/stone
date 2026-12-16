import { $, btn, esc, ic, pathInput, post as defaultPost, say as defaultSay, svg, test } from './ui.js';
import { moduleApi, request, shortError } from './auth.js';
import { attachSkillMenu } from './mod-skills.js';
import { ring } from './mod-usage.js';
import { mount as works } from './mod-works.js';
import { attachMentionMenu, openPicker, pickerLabel } from './composer-menus.js';

const usageReads = new WeakMap();
// The shell owns native file callbacks and the asset panel, even in a Bot view.
const botTargets = new Map();
const isBusy = s => s.running || s.status === 'working';
const projectViews = { boards: '分镜', review: '审片', copy: '五端文案' };

// Orca v1.4.304 drafts/native-chat-composer-draft-persistence.ts. The local journal only
// covers unconfirmed changes. WKWebView is nonpersistent, so the server owns saved drafts.
export function createDraft(id, store, post, warn) {
  const key = `wb.draft.${id}`;
  let cached;
  try { cached = JSON.parse(localStorage.getItem(key)); } catch { /* Storage may be unavailable. */ }
  if (typeof cached?.text !== 'string' || !Array.isArray(cached.files) ||
      !cached.files.every(path => typeof path === 'string' && path.startsWith('/'))) cached = null;
  const initial = cached || store.drafts?.[id];
  const d = { id, text: initial?.text || '', files: [...(initial?.files || [])], assets: new Map(), uploading: 0 };
  let revision = 0, timer, pending, normalWrite, dirty = false;
  const snapshot = () => ({ text: d.text, files: [...d.files] });
  function journal(value) {
    try {
      if (value) localStorage.setItem(key, JSON.stringify(value));
      else localStorage.removeItem(key);
    } catch { /* Still try the server. */ }
  }
  function confirmed(value) {
    store.drafts ??= {};
    if (value.text || value.files.length) store.drafts[id] = value;
    else delete store.drafts[id];
    dirty = d.failed = false;
    journal(null);
    warn(false);
  }
  function changed() {
    revision++;
    dirty = true;
    journal(snapshot());
    clearTimeout(timer);
    timer = setTimeout(flush, 250);
  }
  function flush(keepalive = false) {
    clearTimeout(timer);
    timer = null;
    // A regular fetch may be cancelled on navigation even after the debounce fired.
    if (d.sending || (!dirty && !(keepalive && normalWrite)) || (pending && !keepalive)) return;
    const rev = revision, value = snapshot(), body = { id, ...value };
    dirty = false;
    normalWrite = !keepalive;
    const write = async () => {
      if (!keepalive) return post('draft', body);
      const r = await request(store.botId ? '/api/wb/bots/draft' : '/api/workbench/draft', { method: 'POST', keepalive: true,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, botId: store.botId }) });
      if (!r.ok) throw Error('未保存');
    };
    const saved = write().then(() => {
      if (current === pending && rev === revision) confirmed(value);
    }, () => {
      if (current !== pending || rev !== revision) return;
      dirty = d.failed = true;
      warn(true);
    });
    // Send must follow every issued write, including a pagehide flush. Never let an
    // old draft finish after the server has deleted it on successful send.
    const current = pending = Promise.all([pending, saved]);
    current.then(() => {
      if (current !== pending) return;
      pending = null;
      normalWrite = false;
      if (!timer && dirty && rev !== revision && !d.sending) flush();
    });
  }
  async function send(payload) {
    const rev = revision, body = { id, ...snapshot(), ...payload };
    d.sending = true;
    clearTimeout(timer);
    try {
      await pending;
      await post('send', body);
      if (revision === rev) {
        d.text = '';
        d.files = [];
        d.assets.clear();
        confirmed(snapshot());
        return true;
      }
    } finally {
      d.sending = false;
      if (dirty) flush();
    }
    return false;
  }
  if (cached) changed();
  return Object.assign(d, { changed, flush, send });
}

// Orca v1.4.304 drafts/native-chat-sent-prompt-history.ts: derive stops on demand,
// not from a second history store. Adjacent repeats keep the newer position.
export function recall(input, d, messages, key) {
  const back = key === 'ArrowUp', pos = input.selectionStart;
  if (pos !== input.selectionEnd || (!d.recall && (!back || input.value))) return false;
  if ((back ? input.value.slice(0, pos) : input.value.slice(pos)).includes('\n')) return false;
  // A wrapped recalled prompt still needs its arrows for ordinary caret movement.
  if (input.value && input.clientWidth && !atVisualEdge(input, back)) return false;
  const prompts = [];
  messages.forEach((m, index) => {
    if (m.role !== 'user') return;
    const text = m.text?.trim();
    if (!text) return;
    if (prompts.at(-1)?.text === text) prompts.pop();
    prompts.push({ index, text });
  });
  let i = d.recall ? prompts.findIndex(p => p.index === d.recall.index) : prompts.length;
  if (i < 0) i = prompts.findLastIndex(p => p.text === d.recall.text);
  const next = prompts[i + (back ? -1 : 1)];
  if (back && !next) return false;
  d.recall = next;
  input.value = d.text = next?.text || '';
  input.setSelectionRange(d.text.length, d.text.length);
  d.changed();
  return true;
}

function atVisualEdge(input, back) {
  const mirror = document.createElement('div'), style = getComputedStyle(input);
  Object.assign(mirror.style, { position: 'fixed', visibility: 'hidden', width: `${input.clientWidth}px`,
    font: style.font, lineHeight: style.lineHeight, whiteSpace: 'pre-wrap', overflowWrap: 'break-word' });
  const caret = document.createElement('span');
  caret.textContent = '\u200b';
  mirror.append(input.value.slice(0, input.selectionStart), caret, input.value.slice(input.selectionStart));
  document.body.append(mirror);
  const distance = back ? caret.offsetTop : mirror.offsetHeight - caret.offsetTop - caret.offsetHeight;
  mirror.remove();
  return distance < parseFloat(style.lineHeight) / 2;
}

// Orca v1.4.304 paste/use-native-chat-composer-paste.ts. Use the same transport
// as mod-assets.js; 64 KiB binary stays under the JSON request limit after base64.
export async function upload(file, project, name) {
  if (file.size > 12 * 1024 ** 2) throw Error('文件过大');
  const step = 65536;
  let upload;
  for (let offset = 0; offset < file.size; offset += step) {
    const bytes = new Uint8Array(await file.slice(offset, offset + step).arrayBuffer());
    let raw = '';
    for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
    const last = offset + step >= file.size;
    const r = await moduleApi('POST', '/api/wb/assets/image-chunk', {
      project, name, preview: false, upload, seq: offset / step, base64: btoa(raw), last,
    });
    if (last) return r.asset;
    upload = r.upload;
  }
  throw Error('文件为空');
}

// Orca v1.4.304 queue/NativeChatQueuedMessageList.tsx, NativeChatQueuedMessageSendNow.tsx.
// Lucide Send. The running case interrupts first; it never steers the current turn.
const sendNow = svg('<path stroke-width="1.75" d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11zM21.854 2.147 10.94 13.06"/>', 14);
function queueCards(list, s) {
  const queue = s.queue || [], last = list.lastElementChild?.dataset.qid;
  if (queue.length === list.children.length && queue.every((q, i) => q.qid === list.children[i].dataset.qid)) return;
  list.innerHTML = queue.map(({ qid, text }) => `<li class="row" data-qid="${esc(qid)}">
    <span class="cut grow" title="${esc(text)}">${esc(text)}</span>
    <button class="icon" data-do="queue-now" title="立即发送" aria-label="立即发送">${sendNow}</button>
    ${btn('x', '移除', 'queue-remove', '', 14)}</li>`).join('');
  if (last && queue.at(-1)?.qid !== last) list.scrollTop = list.scrollHeight;
}

export function createComposer(ctx) {
  const { session, project, store, post = defaultPost, say = defaultSay } = ctx;
  const mounted = new Map(), drafts = new Map();
  function draft(id) {
    if (!drafts.has(id)) drafts.set(id, createDraft(id, store, post, failed => {
      const view = mounted.get(id);
      if (view) $('.draftWarning', view.dock).hidden = !failed;
    }));
    return drafts.get(id);
  }
  const focusedId = () => $('.botView [data-pane]')?.dataset.pane || $('.pane[data-focused=true] .sessionView[data-pane]:not([hidden])')?.dataset.pane;
  const flush = () => { for (const d of drafts.values()) d.flush(true); };
  const opts = { signal: ctx.signal };
  window.addEventListener('pagehide', flush, opts);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); }, opts);
  window.addEventListener('online', () => { for (const d of drafts.values()) d.flush(); }, opts);

  function focus(id, { restore = false } = {}) {
    const input = mounted.get(id)?.input;
    if (!input) return;
    const { selectionStart, selectionEnd, selectionDirection } = input;
    input.focus({ preventScroll: true });
    if (restore) input.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
  }
  function report(id, error, retry) {
    const message = String(error?.message || error);
    const view = mounted.get(id), status = shortError(message);
    if (!view) return say(status, 'error');
    const row = $('.composerError', view.dock);
    row.innerHTML = `<details class="grow"><summary class="cut"><strong>${esc(status)}</strong> ${esc(message.split(/\r?\n/)[0])}</summary><pre>${esc(message)}</pre></details><button>重试</button>${btn('x', '关闭', 'dismiss-error', '', 14)}`;
    $('button', row).onclick = () => { row.replaceChildren(); retry(); };
  }
  function run(id, op) {
    return Promise.resolve().then(op).catch(error => report(id, error, () => run(id, op)));
  }
  function sendState(id) {
    const view = mounted.get(id);
    if (!view) return;
    const s = session(id), d = draft(id);
    $('.send', view.dock).disabled = !isBusy(s) && !!(!s.agent || !d.text.trim() || d.sending || d.uploading || d.switching);
    $('.picker', view.dock).disabled = !!(isBusy(s) || d.sending || d.switching);
  }
  function chips(id) {
    const view = mounted.get(id);
    if (!view) return;
    const d = draft(id);
    $('.files', view.dock).innerHTML = d.files.map((f, i) => {
      const item = d.assets.get(f);
      return `<span class="fileChip" title="${esc(f)}" ${test('attachment-chip')}>${item?.thumbnail ? `<img data-resource="${esc(item.thumbnail)}" alt="">` : ic('file', 14)}<span class="cut">${esc(item?.name || f.split('/').pop())}</span>${btn('x', '移除附件', 'remove-file', `data-index="${i}"`, 12)}</span>`;
    }).join('') + (d.uploading ? `<span class="fileChip" role="status" aria-label="上传中">${ic('clock', 14)}</span>` : '');
    sendState(id);
  }
  function controls(s, p) {
    const busy = isBusy(s);
    const button = $('.send', p);
    button.className = `send ${busy ? 'danger' : 'primary'}`;
    button.dataset.do = busy ? 'stop' : 'send';
    button.setAttribute('aria-label', busy ? '停止' : '发送');
    button.title = busy ? '停止 Esc' : '发送 ↵';
    button.innerHTML = ic(busy ? 'circleStop' : 'up');
    $('.picker', p).innerHTML = pickerLabel(s, store.choices?.[s.agent]);
    sendState(s.id);
    $('.wb-usage-slot', p)?.remove();
    if (!s.botId && !busy && s.messages.length) {
      const slot = document.createElement('span');
      slot.className = 'wb-usage-slot';
      $('.controls .send', p).before(slot);
      if (!usageReads.has(s)) usageReads.set(s, moduleApi('GET', '/api/wb/usage/session?id=' + s.id));
      ring(slot, usageReads.get(s));
    }
  }
  function update(s) {
    const view = mounted.get(s.id);
    if (!view) return;
    if (isBusy(s)) view.closePicker?.();
    queueCards($('.composerQueue', view.dock), s);
    controls(s, view.dock);
  }
  function attach(id, items, takeFocus = true) {
    if (!session(id)) return botTargets.get(id)?.(id, items, takeFocus);
    // Accept chat's existing project-view prefill as a batch, without adding a
    // second public entry point or persisting board/skill data in the draft API.
    const batch = Array.isArray(items) ? null : items;
    const d = draft(id), assets = (batch ? batch.files || [] : items).map(item =>
      typeof item === 'string' ? { path: item } : item);
    if (assets.some(a => !a?.path?.startsWith('/'))) throw Error('无本机文件');
    const paths = [...new Set([...d.files, ...assets.map(a => a.path)])];
    if (paths.length > 32) throw Error('附件过多');
    for (const item of assets) {
      if (!d.assets.has(item.path) || item.id) d.assets.set(item.path, item);
    }
    const view = mounted.get(id);
    if (batch) {
      d.board = batch.board;
      d.pickSkills = batch.pickSkills;
      d.text = batch.text || '';
      if (view) view.input.value = d.text;
    }
    d.files = paths;
    d.recall = null;
    d.changed();
    chips(id);
    if (takeFocus) focus(id, { restore: true });
    if (batch && (d.board || d.pickSkills)) view?.skills.open();
  }
  async function images(id, files, pasted) {
    const d = draft(id), pid = session(id).project;
    d.uploading++;
    chips(id);
    try {
      for (const file of files) {
        await run(id, async () => {
          const asset = await upload(file, pid, pasted ? '剪贴板截图' : file.name);
          attach(id, [asset], false);
          document.dispatchEvent(new Event('wb-assets-change'));
        });
      }
    } finally { d.uploading--; chips(id); }
  }

  // Orca v1.4.304 attachments/intake/NativeChatPaneFileDropSurface.tsx. Capture the
  // destination before async work, and leave all internal drag formats untouched.
  function intake({ id, dock, input, life }) {
    const pane = dock.closest('[data-pane]') || dock, card = $('.compose', dock);
    const opts = { signal: life.signal };
    const external = data => data?.types.includes('Files') && !data.types.some(t =>
      t === 'application/x-wb-asset' || t.startsWith('application/x-workbench-'));
    const clear = () => card.classList.remove('over');
    input.addEventListener('paste', e => {
      const data = e.clipboardData;
      if (e.defaultPrevented || !data) return;
      const files = data.files.length ? [...data.files] : [...data.items].map(i => i.getAsFile()).filter(Boolean);
      const pictures = files.filter(f => f.type.startsWith('image/'));
      if (pictures.length) {
        e.preventDefault();
        images(id, pictures, true);
      } else if (external(data) && window.webkit?.messageHandlers?.autopub) {
        e.preventDefault();
        window.webkit.messageHandlers.autopub.postMessage({ cmd: 'pasteFiles' });
      }
    }, opts);
    pane.addEventListener('dragover', e => {
      if (!external(e.dataTransfer)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      card.classList.add('over');
    }, opts);
    pane.addEventListener('dragleave', e => { if (!pane.contains(e.relatedTarget)) clear(); }, opts);
    document.addEventListener('dragend', clear, { ...opts, capture: true });
    document.addEventListener('drop', clear, { ...opts, capture: true });
    pane.addEventListener('drop', e => {
      if (!external(e.dataTransfer)) return;
      e.preventDefault();
      if (window.webkit?.messageHandlers?.autopub) return;
      const files = [...e.dataTransfer.files];
      const pictures = files.filter(f => f.type.startsWith('image/'));
      if (pictures.length !== files.length) say('仅限图片');
      if (pictures.length) { focus(id, { restore: true }); images(id, pictures, false); }
    }, opts);
  }
  function nativeFiles(paths, target) {
    const id = target?.closest('[data-pane]')?.dataset.pane || focusedId();
    if (id && paths.length) return run(id, () => attach(id, paths));
  }
  if (!store.botId) {
    window.__wbDropPaths = (paths, x, y) => {
      for (const card of document.querySelectorAll('.compose.over')) card.classList.remove('over');
      return nativeFiles(paths, document.elementFromPoint(x, y));
    };
    window.__wbPastePaths = paths => nativeFiles(paths, document.activeElement);
  }

  function cancelHandoff(view) {
    view.handoff?.cleanup?.();
    view.handoff?.host.remove();
    view.handoff = null;
    $('.compose', view.dock).inert = false;
  }
  async function switchAgent(view, s, toAgent) {
    const { id, project: projectId, agent: fromAgent } = s;
    if (!projectId || !fromAgent || !ctx.moduleCtx?.openSession) return post('agent', { id, agent: toAgent });
    const d = draft(id), host = document.createElement('div');
    const entry = view.handoff = { host };
    host.className = 'handoffSlot scroll';
    view.dock.before(host);
    $('.compose', view.dock).inert = true;
    try {
      const cleanup = await works(host, {
        ...ctx.moduleCtx, isBusy: () => session(id)?.running, onCancel: () => cancelHandoff(view),
        handoff: { projectId, fromAgent, toAgent, selectedRefs: [...d.assets.values()].map(a => a.id).filter(Boolean),
          scope: d.text.trim() || '待指定' },
        openSession: (pid, options) => ctx.moduleCtx.openSession(pid, { ...options, owner: id, board: d.board, pickSkills: d.pickSkills }),
      });
      if (view.handoff !== entry) return cleanup();
      entry.cleanup = cleanup;
      const card = $('[data-testid=handoff-card]', host);
      if (card) card.focus();
      else cancelHandoff(view);
    } catch (error) { cancelHandoff(view); throw error; }
  }
  async function choose(view, selection) {
    const { id } = view, s = session(id), d = draft(id);
    if (isBusy(s) || d.switching || mounted.get(id) !== view) return;
    d.switching = true;
    sendState(id);
    try {
      if (selection.agent) return await switchAgent(view, s, selection.agent);
      const { model = s.options?.model, effort = s.options?.effort } = selection;
      await post('options', { id, model: model || null, effort: effort || null });
    } finally {
      d.switching = false;
      sendState(id);
      const picker = $('.picker', view.dock);
      if (s.botId && selection.agent === s.agent && mounted.get(id) === view &&
          (document.activeElement === picker || document.activeElement === document.body)) picker.click();
      else if (!view.handoff && document.activeElement === document.body && focusedId() === id) focus(id, { restore: true });
    }
  }
  async function send(id) {
    const view = mounted.get(id), d = draft(id), s = session(id);
    if (!view || d.sending || d.uploading || d.switching || view.handoff || !s.agent || !d.text.trim()) return;
    const command = d.text.trim();
    if (!isBusy(s) && !d.board && !d.files.length && !d.skills && !d.pickSkills) {
      const name = Object.keys(projectViews).find(k => [projectViews[k], '打开' + projectViews[k]].includes(command));
      const resume = ['接着改上次那条', '最近作品', '/resume'].includes(command);
      if ((resume && ctx.openSection) || (name && s.project && ctx.openProjectView)) {
        d.text = view.input.value = '';
        d.changed();
        sendState(id);
        return resume ? ctx.openSection('works') : ctx.openProjectView(name, id);
      }
    }
    const board = d.board || (s.project && ['写', '生成', '重写', '制作'].some(verb =>
      command.startsWith(verb) && /^(一版|一份)?分镜/.test(command.slice(verb.length))) ? {} : undefined);
    if ((board || d.pickSkills) && !d.skills) return view.skills.open();
    view.mentions.close();
    try {
      const sending = d.send({ board, skillIds: d.skills?.selection.ids || [] });
      sendState(id);
      if (await sending) {
        const target = mounted.get(id);
        target?.skills.sent();
        d.skills = d.board = d.recall = null;
        d.pickSkills = false;
        if (target) target.input.value = '';
        chips(id);
      }
    } finally { sendState(id); }
  }
  async function click(action, el) {
    const id = el.closest('[data-pane]')?.dataset.pane, view = mounted.get(id);
    if (!view || !view.dock.contains(el)) return false;
    const d = draft(id);
    if (action === 'agents') {
      view.closePicker?.();
      view.closePicker = openPicker(el, session(id), store, selection => run(id, () => choose(view, selection)));
    } else if (action === 'attach') {
      const file = await pathInput('attachment');
      if (file) attach(id, [file]);
    } else if (action === 'remove-file') {
      d.assets.delete(d.files[+el.dataset.index]);
      d.files.splice(+el.dataset.index, 1);
      d.changed();
      chips(id);
      focus(id, { restore: true });
    } else if (action === 'send') {
      focus(id, { restore: true });
      await run(id, () => send(id));
    } else if (action === 'stop') await run(id, () => post('stop', { id }));
    else if (action === 'queue-remove' || action === 'queue-now') {
      const item = el.closest('[data-qid]'), { qid } = item.dataset;
      if (item.inert) return true;
      focus(id, { restore: true });
      await run(id, async () => {
        item.inert = true;
        try { await post(action, { id, qid }); }
        finally { item.inert = false; }
      });
    } else if (action === 'dismiss-error') $('.composerError', view.dock).replaceChildren();
    else return false;
    return true;
  }

  // Orca v1.4.304 composer/editor/use-native-chat-composer-keydown.ts. Skill menu
  // handles Escape during capture. Cmd+Shift+Enter belongs to the window, not the queue.
  function keydown(view, e) {
    if (e.isComposing || e.keyCode === 229 || e.defaultPrevented || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
    const { id, input, mentions } = view, s = session(id);
    if (e.target === input && mentions.keydown(e)) return;
    if (e.key === 'Escape' && isBusy(s) && !e.repeat && !document.querySelector('dialog[open], :popover-open')) {
      e.preventDefault();
      run(id, () => post('stop', { id }));
    } else if (e.target === input && e.key === 'Enter') {
      e.preventDefault();
      if (!e.repeat) run(id, () => send(id));
    } else if (e.target === input && ['ArrowUp', 'ArrowDown'].includes(e.key) && recall(input, draft(id), s.messages, e.key)) {
      e.preventDefault();
      sendState(id);
    }
  }
  // Clicking into the transcript can leave focus on body. Never stop a hidden
  // pane or take Escape from a dialog, a picker or another editable surface.
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || e.target !== document.body) return;
    const view = mounted.get(focusedId());
    if (view?.input.getClientRects().length && !view.handoff) keydown(view, e);
  }, opts);
  function mount(dock, id) {
    if (mounted.get(id)?.dock === dock) return update(session(id));
    unmount(id);
    const s = session(id), d = draft(id), info = project?.(s.project);
    // NativeChatComposerDraftNotSavedIcon.tsx, with WP3's 12px TriangleAlert.
    dock.innerHTML = `<ul class="composerQueue" aria-live="polite" aria-label="排队"></ul><div class="composerError row" role="alert"></div>
      <div class="composerBox"><div class="compose" ${test('composer')}>
      <span class="draftWarning" title="未保存" role="img" aria-label="未保存" ${d.failed ? '' : 'hidden'}>${ic('triangleAlert', 12)}</span>
      <div class="files"></div><div class="editor"><textarea class="prompt" rows="2" ${test('composer-input')} aria-label="消息" placeholder="消息"></textarea></div>
      <div class="controls row">${btn('clip', '添加附件', 'attach')}<button class="picker" ${test('agent-picker')} data-do="agents" aria-haspopup="menu" aria-expanded="false"></button><button class="send" ${test('send')}></button></div></div></div>
      <div class="workspace row"><span class="row cut">${ic('folder', 12)}${esc(info?.name || s.botName || 'Bot')}</span></div>`;
    const input = $('.prompt', dock), life = new AbortController(), { signal } = life;
    const view = { id, dock, input, life };
    mounted.set(id, view);
    if (s.botId) botTargets.set(id, attach);
    input.value = d.text;
    view.skills = attachSkillMenu(input, { ctx: { api: moduleApi, toast: say }, pane: id, project: info?.path,
      initial: d.skills, onApply: selection => { d.skills = { selection, skills: view.skills.getSkills() }; } });
    view.mentions = attachMentionMenu(input, { id, post, signal, onError: (error, retry) => report(id, error, retry) });
    input.addEventListener('input', () => {
      d.recall = null;
      $('.composerError', dock).replaceChildren();
      d.text = input.value;
      d.changed();
      sendState(id);
    }, { signal });
    dock.addEventListener('keydown', e => keydown(view, e), { signal });
    intake(view);
    update(s);
    chips(id);
  }
  function unmount(id) {
    const view = mounted.get(id);
    if (!view) return;
    mounted.delete(id);
    if (botTargets.get(id) === attach) botTargets.delete(id);
    view.life.abort();
    view.closePicker?.();
    view.skills.destroy();
    cancelHandoff(view);
    draft(id).flush();
    view.dock.replaceChildren();
  }
  return { mount, update, unmount, focus, attach, click };
}
