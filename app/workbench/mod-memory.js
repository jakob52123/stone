import { blank, readError, skeleton } from './ui.js';
const base = '/api/wb/memory/';
const lock = '<svg role="img" aria-label="只读" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="10" width="16" height="11" rx="2"/><path d="M7 10V7a5 5 0 0 1 10 0v3M12 14v3"/></svg>';

function node(tag, className = '', text, testId) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  if (testId) el.dataset.testid = testId;
  return el;
}

function button(text, handler, testId, className) {
  const el = node('button', className, text, testId);
  el.type = 'button';
  el.addEventListener('click', handler);
  return el;
}

function block(el) {
  el.disabled = true;
  el.insertAdjacentHTML('afterbegin', lock);
  return el;
}

function dateLabel(iso) {
  const date = new Date(iso);
  const minutes = Math.floor((Date.now() - date.getTime()) / 60000);
  if (minutes >= 0 && minutes < 1) return '刚刚';
  if (minutes > 0 && minutes < 60) return `${minutes} 分钟前`;
  const now = new Date();
  const ymd = d => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  const days = (ymd(now) - ymd(date)) / 86400000;
  if (days === 0) return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  if (days === 1) return '昨天';
  if (days > 1 && days <= 7) return `${days} 天前`;
  return date.toLocaleDateString('zh-CN', { year: now.getFullYear() === date.getFullYear() ? undefined : 'numeric', month: '2-digit', day: '2-digit' });
}

export function mount(el, ctx) {
  const root = node('section', 'memo', undefined, 'memory-view');
  // 记忆列表参考 OpenBot FileList 的布局，独立实现。
  root.innerHTML = `<!-- 参考 OpenBot FileList：分组标题、文件列表与行尾操作 -->
    <div class="col grow"><div class="row pageTitle">记忆</div>
      <div class="memoList grow scroll" aria-label="记忆文件"></div>
    </div>`;
  const list = root.querySelector('.memoList');
  el.replaceChildren(root);
  let editor, modal, busy = false, opening = 0;
  const active = () => root.parentNode === el;
  const dirty = () => editor && !editor.data.readOnly && editor.text.value !== editor.initial;
  const request = (method, route, body) => ctx.api(method, base + route, body);
  function report(error, fallback) {
    const text = error?.message || '';
    if (/移走|改动|版本/.test(text)) return fallback === '保存失败' ? '保存冲突' : '文件已变更';
    if (/无法(确认|核对)/.test(text)) return '结果待核对';
    if (/过大|超过|太大/.test(text)) return '内容过大';
    if (/权限|只读/.test(text)) return '权限不足';
    if (/找不到/.test(text)) return '文件不存在';
    return fallback;
  }

  async function reload() {
    try {
      const { groups, warnings } = await request('GET', 'list');
      if (!active()) return;
      const content = document.createDocumentFragment();
      if (warnings.length) content.append(node('p', 'muted memoStatus', '来源异常'));
      for (const group of groups) {
        if (!group.items.length) continue;
        content.append(node('h3', '', ctx.projects?.().find(p=>p.id===group.name)?.name || group.name));
        for (const item of group.items) {
          const row = node('div', 'memoRow row', undefined, 'memory-row');
          row.dataset.readonly = item.readOnly ? '1' : '0';
          const title = node('span', 'grow cut', item.title);
          title.title = item.title;
          const file = node('small', 'cut', item.path);
          file.title = item.path;
          title.append(file);
          const time = node('time', '', dateLabel(item.updatedAt));
          time.dateTime = item.updatedAt;
          time.title = new Date(item.updatedAt).toLocaleString('zh-CN');
          const del = button('删除', event => confirmDelete(item, event.currentTarget), 'memory-delete');
          row.append(title, time, button('打开', event => openNote(item, event.currentTarget), 'memory-open'),
            item.readOnly ? block(del) : del);
          content.append(row);
        }
      }
      list.replaceChildren(content);
      if (!list.childElementCount) list.innerHTML = blank({ icon: 'book', title: '还没有记忆' });
    } catch (error) {
      if (active()) readError(list, report(error, '加载失败'), error, reload);
    }
  }

  function closeEditor() {
    const opener = editor?.opener;
    editor?.zone.remove();
    editor = undefined;
    (opener?.isConnected ? opener : list.querySelector('[data-testid=memory-open]'))?.focus();
  }

  async function openNote(item, opener) {
    if (busy || modal) return;
    if (dirty()) {
      ctx.toast('修改未保存');
      editor.text.focus();
      return;
    }
    const current = ++opening;
    try {
      const query = new URLSearchParams({ id: item.id, project: item.project });
      const data = await request('GET', `file?${query}`);
      if (current !== opening || !active() || busy || modal) return;
      if (dirty()) { ctx.toast('修改未保存'); return; }
      editor?.zone.remove();
      renderEditor(data, opener);
    } catch (error) {
      if (current === opening && active()) ctx.toast(report(error, '打开失败'));
    }
  }

  function renderEditor(data, opener) {
    // 抄 T3 Settings 右栏文本框，禁用原因参考 Orca menu-item-blocked-reason。
    const zone = node('div', 'editZone col');
    zone.innerHTML = '<!-- 抄 T3 Settings：右栏文本框与底部操作；只读原因参考 Orca menu-item-blocked-reason -->';
    const title = node('div', 'row pageTitle cut', data.title);
    title.title = data.title;
    const text = node('textarea', 'field', undefined, 'memory-editor');
    const error = node('p', 'muted');
    error.setAttribute('role', 'status');
    error.hidden = true;
    text.value = data.content;
    text.setAttribute('aria-label', 'Markdown 正文');
    text.readOnly = data.readOnly;
    text.spellcheck = false;
    const controls = node('div', 'row');
    const cancel = button('取消', closeEditor, 'memory-close', 'end');
    const save = button('保存', saveNote, 'memory-save', 'primary');
    controls.append(cancel, data.readOnly ? block(save) : save);
    zone.append(title, node('small', '', data.path), text);
    zone.append(error, controls);
    root.append(zone);
    editor = { data, zone, text, initial: text.value, opener, title, error, cancel, save };
    text.focus();
  }

  async function saveNote() {
    if (busy || !editor || editor.data.readOnly) return;
    if (!dirty()) return;
    const { data, text, error, save, cancel, title } = editor;
    // textarea 会把换行标准化；原件若统一采用 CRLF，写回时保持。
    const content = data.content.includes('\r\n') && !data.content.replaceAll('\r\n', '').includes('\n')
      ? text.value.replaceAll('\n', '\r\n') : text.value;
    const payload = { id: data.id, project: data.project, version: data.version, content };
    busy = text.readOnly = save.disabled = cancel.disabled = true;
    error.hidden = true;
    try {
      if (new TextEncoder().encode(JSON.stringify(payload)).length > 131072) throw Error('内容过大');
      const updated = await request('PUT', 'file', payload);
      if (!active()) return;
      editor.data = { ...updated, content };
      editor.initial = text.value;
      title.textContent = title.title = updated.title;
      await reload();
      if (active()) ctx.toast('已保存');
    } catch (err) {
      error.textContent = report(err, '保存失败');
      error.hidden = false;
    } finally {
      busy = text.readOnly = save.disabled = cancel.disabled = false;
    }
  }

  function confirmDelete(item, opener) {
    if (item.readOnly || busy || modal) return;
    if (editor?.data.id === item.id && dirty()) {
      ctx.toast('修改未保存');
      editor.text.focus();
      return;
    }
    const dialog = node('dialog', 'dialog', undefined, 'confirm-dialog');
    // 抄 T3 ui/Dialog 的尺寸、玻璃底和页脚操作；用原生 dialog 处理焦点与 Esc。
    dialog.innerHTML = `<!-- 抄 T3 ui/Dialog：遮罩、标题、正文与确认页脚 -->
      <div class="dialogBody"><h2>删除这条？</h2><p class="muted" role="status" hidden></p></div>
      <div class="dialogFoot row"></div>`;
    const error = dialog.querySelector('p');
    dialog.setAttribute('aria-label', dialog.querySelector('h2').textContent);
    const dismiss = () => { if (!busy) dialog.close(); };
    const cancel = button('取消', dismiss, 'confirm-cancel', 'outline');
    // The corner close icon and footer share one cancel action and tab stop.
    cancel.insertAdjacentHTML('afterbegin', '<svg class="memoClose" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.75"><path d="M6 6l12 12M18 6 6 18"/></svg>');
    const ok = button('删除', async () => {
      if (busy) return;
      ++opening;
      busy = cancel.disabled = ok.disabled = true;
      error.hidden = true;
      try {
        await request('DELETE', 'file', { id: item.id, version: item.version, confirmed: true });
        if (!active()) return;
        if (editor?.data.id === item.id) closeEditor();
        await reload();
        if (active()) { dialog.close(); ctx.toast('已移到废纸篓'); }
      } catch (err) {
        error.textContent = report(err, '删除失败');
        error.hidden = false;
        // 如果是旧版本或文件已被移走，下一次确认需从更新后的列表进入。
        await reload();
      } finally {
        busy = cancel.disabled = ok.disabled = false;
      }
    }, 'confirm-ok', 'danger');
    dialog.querySelector('.dialogFoot').append(cancel, ok);
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
    function onBackdrop(event) {
      if (event.target !== dialog) return false;
      const { left, right, top, bottom } = dialog.getBoundingClientRect();
      return event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom;
    }
    let startedOutside = false;
    dialog.addEventListener('pointerdown', event => { startedOutside = onBackdrop(event); });
    dialog.addEventListener('click', event => { if (startedOutside && onBackdrop(event)) dismiss(); });
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (modal === dialog) modal = undefined;
      (opener.isConnected ? opener : list.querySelector('[data-testid=memory-open]'))?.focus();
    });
    modal = dialog;
    root.append(dialog);
    dialog.showModal();
    cancel.focus();
  }

  if (ctx.pick) {
    const add = button('添加来源', async () => {
      try {
        const path = await ctx.pick('memory');
        if (!path || !active()) return;
        const d = node('dialog','dialog'), form = node('form','dialogBody');
        const select = node('select','field');
        select.add(new Option('个人',''));
        for (const p of ctx.projects()) select.add(new Option(p.name,p.id));
        const label = node('label','row'), check = node('input'); check.type='checkbox'; check.checked=true;
        check.setAttribute('aria-label','只读'); label.innerHTML=lock; label.append(check);
        const cancel = button('取消',()=>d.close()), save = button('添加', async () => {
          save.disabled=true;
          try { await request('POST','source',{path, project:select.value, readOnly:check.checked}); d.close(); await reload(); }
          catch(e){ctx.toast(report(e, '添加失败'));} finally{save.disabled=false;}
        },undefined,'primary');
        const foot=node('div','dialogFoot row'); foot.append(cancel,save);
        select.setAttribute('aria-label','归属'); form.append(node('h2','','添加来源'),node('p','cut',path),select,label);d.append(form,foot);root.append(d);d.addEventListener('close',()=>d.remove(),{once:true});d.showModal();
      } catch(e){ctx.toast(report(e, '选择失败'));}
    },'memory-add','end outline');
    root.querySelector('.pageTitle').append(add);
  }
  list.innerHTML = skeleton();
  void reload();
  return () => { modal?.close(); root.remove(); };
}
