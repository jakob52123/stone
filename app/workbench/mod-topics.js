import { esc, ic, safeURL } from './ui.js';

const base = '/api/wb/topics/';
const closed = t => t.status === '已发' || t.status === '不做';
const stamp = at => new Date(Date.parse(at) + 28800000).toISOString().slice(5, 16).replace('T', ' ');
const button = (action, label, cls = '') => `<button type="button" class="${cls}" data-action="${action}">${label}</button>`;

export async function mount(el, ctx) {
  const root = document.createElement('section');
  root.className = 'wbTopics grow';
  root.innerHTML = `<div class="col grow topicMain"><header class="row pageTitle">选题</header>
    <form class="topicAdd"><input class="field" name="text" aria-label="链接或想法" placeholder="链接或想法" maxlength="16000" required></form>
    <div class="topicList grow scroll"></div></div><aside class="topicDetail scroll" hidden></aside>`;
  el.replaceChildren(root);
  const list = root.querySelector('.topicList'), detail = root.querySelector('aside'), input = root.querySelector('input');
  let topics = [], selected, busy = false;
  const active = () => root.parentNode === el;
  function projectLink(t) {
    if (!t.sessionId) return '';
    const name = ctx.projects().find(p => p.id === t.projectId)?.name || '会话';
    return `<button class="topicProject" data-do="select" data-id="${esc(t.sessionId)}">${ic('folder', 14)}<span class="cut">${esc(name)}</span></button>`;
  }
  function renderList() {
    list.innerHTML = topics.map(t => `<div class="topicRow${closed(t) ? ' finished' : ''}" data-current="${t === selected}">
      <button class="topicOpen" data-topic="${esc(t.id)}" aria-expanded="${t === selected}">
        <span class="cut" title="${esc(t.title)}">${esc(t.title)}</span><small>${esc(t.source)}</small>
        <span class="topicStatus" data-status="${esc(t.status)}">${esc(t.status)}</span>
        <time datetime="${esc(t.updatedAt)}">${stamp(t.updatedAt)}</time></button>
      ${t.status === '在做' ? projectLink(t) : ''}</div>`).join('');
  }
  function show(t, editing = false) {
    selected = t;
    renderList();
    detail.hidden = !t;
    if (!t) { detail.replaceChildren(); return; }
    const url = safeURL(t.url);
    const original = t.text !== t.title && (!url || safeURL(t.text) !== url);
    const heading = url && safeURL(t.title) === url ? '' : `<h3>${esc(t.title)}</h3>`;
    const note = (key, label) => `<dt>${label}</dt><dd>${editing ? `<textarea name="${key}" aria-label="${label}" class="field" maxlength="4000">${esc(t[key])}</textarea>` : esc(t[key] || '—')}</dd>`;
    detail.innerHTML = `<header class="row pageTitle"><span class="muted">${esc(t.source)} · ${esc(t.status)}</span>
      <button class="icon end" data-action="close" aria-label="关闭">${ic('x')}</button></header>
      <form class="topicInfo">
        ${editing ? `<input class="field" name="title" aria-label="选题" maxlength="500" required value="${esc(t.title)}">` : heading}
        ${original ? `<p>${esc(t.text)}</p>` : ''}
        ${url ? button('url', esc(t.url) + ic('externalLink', 13), 'topicURL') : ''}
        <dl>${note('why', '为什么值得拍')}<dt>可复用素材</dt><dd>${t.assets.map(a => esc(a.title)).join('<br>') || '—'}</dd>
          ${note('gaps', '还缺什么')}${t.reason ? `<dt>不做原因</dt><dd>${esc(t.reason)}</dd>` : ''}</dl>
        ${projectLink(t)}
        <footer class="row approvalButtons">${editing ? button('cancel', '取消') + '<button class="mainAction">保存</button>' :
          button('edit', '编辑') + (closed(t) ? '' : button('drop', '不做')) + (t.status === '待定' ? button('start', '开做', 'mainAction') : '')}</footer>
      </form><div class="topicChoice wbBots"></div>`;
    detail.scrollTop = 0;
    if (editing) detail.querySelector('input').focus();
  }
  async function load(id) {
    const data = await ctx.api('GET', base + 'list');
    if (!active()) return;
    topics = data.topics;
    show(topics.find(t => t.id === id));
  }
  async function submit(action, fields) {
    if (busy) return;
    busy = true;
    input.readOnly = true;
    try {
      const row = await ctx.api('POST', base + action, fields);
      if (!active()) return;
      if (action === 'add') input.value = '';
      await load(action === 'add' ? null : row.id);
      if (!active()) return;
      if (action === 'start') window.__wbCommand('openSession', row.sessionId);
      if (action === 'add') {
        list.querySelector(`[data-topic="${CSS.escape(row.id)}"]`)?.scrollIntoView({ block: 'nearest' });
        input.focus();
      }
    } catch (e) { if (active()) ctx.toast(e.message); }
    finally { busy = false; input.readOnly = false; }
  }
  root.onsubmit = e => {
    e.preventDefault();
    const fields = Object.fromEntries(new FormData(e.target));
    if ('text' in fields) return submit('add', fields);
    return submit('reason' in fields ? 'drop' : 'update', { id: selected.id, ...fields });
  };
  root.onclick = e => {
    const target = e.target.closest('button');
    if (!target || busy) return;
    const { topic, action, project } = target.dataset;
    if (topic) return show(topics.find(t => t.id === topic));
    if (action === 'close') return show(null);
    if (action === 'url') return ctx.openExternal(safeURL(selected.url));
    if (action === 'edit' || action === 'cancel') return show(selected, action === 'edit');
    if (project) return submit('start', { id: selected.id, projectId: project });
    if (action !== 'start' && action !== 'drop') return;
    const box = detail.querySelector('.topicChoice');
    if (box.dataset.action === action) { box.replaceChildren(); delete box.dataset.action; return; }
    box.dataset.action = action;
    box.innerHTML = action === 'drop' ? '<form><input class="field" name="reason" placeholder="不做原因" aria-label="不做原因" maxlength="1000" required></form>' :
      `<div class="projectPicker" data-testid="project-picker">${ctx.projects().map(p => `<button class="option" data-project="${esc(p.id)}">${ic('folder', 14)}${esc(p.name)}</button>`).join('') || '无可用项目'}</div>`;
    box.scrollIntoView({ block: 'nearest' });
    box.querySelector('input,button')?.focus({ preventScroll: true });
  };
  root.onkeydown = e => {
    if (e.key !== 'Escape' || e.isComposing || busy || !selected) return;
    if (detail.querySelector('.topicChoice:not(:empty), [name=title]')) show(selected);
    else show(null);
  };
  await load();
  return () => root.remove();
}
