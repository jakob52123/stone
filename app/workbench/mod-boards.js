import { esc, ic } from './ui.js';

const root = '/api/wb/boards/';
const mounted = new WeakMap();
const label = b => `v${b.version}${b.final ? ' · 定稿' : ''}`;
const usable = b => b.structured || !b.shotNo;
const credit = a => [a.title, ...a.authors].join(' · ');
const refs = (b, n) => b.assets.filter(a => a.shots.includes(n));
const pick = b => `<button class="outline" data-testid="compare-pick" data-action="final" data-version="${b.version}" ${b.final || !usable(b) ? 'disabled' : ''}>${b.final ? '当前定稿' : `用 v${b.version} 作定稿`}</button>`;
const raw = b => `<p class="muted">未结构化${b.shotNo ? ` · 第 ${b.shotNo} 镜` : ''}</p><p class="raw">${esc(b.raw)}</p>`;
function diffCard(b) {
  if (!b.diff) return '';
  const { n } = b.before, after = b.shots.find(s => s.n === n);
  const line = s => esc([s.picture, s.line, s.duration, s.refs.join('、')].filter(Boolean).join(' · '));
  return `<!-- Orca NativeChatDiffCard / NativeChatDiffView -->
    <details open class="shotDiff" data-testid="diff-card"><summary>${ic('file',14)}<span class="muted">v${b.baseVersion} → v${b.version}</span>只改了第 ${n} 镜${ic('right',14)}</summary>
    <div class="diffLines"><div class="before">− ${line(b.before)}</div><div class="after">+ ${line(after)}</div></div></details>`;
}
function download(format, data, version) {
  const md = format === 'md', link = document.createElement('a');
  link.download = `分镜-v${version}.${format}`;
  link.href = URL.createObjectURL(new Blob([md ? data.markdown : JSON.stringify(data.json, null, 2)],
    { type: md ? 'text/markdown;charset=utf-8' : 'application/json;charset=utf-8' }));
  try { link.click(); } finally { setTimeout(() => URL.revokeObjectURL(link.href), 1000); }
  return link.download;
}

export async function mount(el, ctx) {
  mounted.get(el)?.();
  const projectId = ctx.projectId || el.dataset.projectId;
  if (!projectId) throw Error('未选项目');
  const host = document.createElement('section'), ctrl = new AbortController();
  host.className = 'wbBoards col grow';
  host.dataset.testid = 'doc-view';
  el.replaceChildren(host);
  const $ = selector => host.querySelector(selector);
  const get = (path, query) => ctx.api('GET', root + path + '?' + new URLSearchParams({ projectId, ...query }));
  const post = (path, body) => ctx.api('POST', root + path, { projectId, ...body });
  const notify = msg => ctx.toast?.(msg);
  const image = a => a.thumbnail ? `<img ${ctx.privateMedia ? 'data-resource' : 'src'}="${esc(a.thumbnail)}" alt="${esc(a.title)}" loading="lazy">` : '';
  const fade = node => {
    const size = x => Math.min(24, Math.max(0, x)) + 'px';
    node.style.setProperty('--left', size(node.scrollLeft));
    node.style.setProperty('--right', size(node.scrollWidth - node.clientWidth - node.scrollLeft));
  };
  const observer = new ResizeObserver(entries => entries.forEach(e => fade(e.target)));
  let list, board, busy = false;
  function dispose() {
    ctrl.abort(); observer.disconnect(); host.remove(); mounted.delete(el);
  }
  mounted.set(el, dispose);
  const options = v => list.versions.map(i => `<option value="${i}" ${i === v ? 'selected' : ''}>v${i}${i === list.finalVersion ? ' · 定稿' : ''}</option>`).join('');
  const table = b => `<!-- Orca markdown-preview.css / T3 MarkdownTable -->
    <div class="tableScroll"><table><thead><tr><th>镜号</th><th>画面</th><th>台词</th><th>时长</th><th>引用素材</th></tr></thead><tbody>
    ${b.shots.map(s => `<tr tabindex="0" data-shot="${s.n}" data-testid="shot-row" title="修改第 ${s.n} 镜"><td>${s.n}</td><td>${esc(s.picture)}</td><td>${esc(s.line)}</td><td>${esc(s.duration)}</td><td>
      ${refs(b,s.n).map(a => `<div class="row shotRef" title="${esc(a.status)}">${image(a)}${esc(credit(a))}</div>`).join('') || '<span class="muted">还没有图</span>'}</td></tr>`).join('')}
    </tbody></table></div>`;
  async function load(version) {
    const next = await get('list');
    const v = version ?? next.finalVersion ?? next.versions.at(-1);
    const data = v ? await get('get', { version: v }) : null;
    if (ctrl.signal.aborted) return;
    observer.disconnect();
    list = next; board = data;
    if (!board) {
      host.innerHTML = '<div class="docScroll"><button class="outline" data-action="rewrite">写分镜</button></div>';
      return;
    }
    const title = ctx.title || el.dataset.title;
    host.innerHTML = `<!-- Orca EditorPanelHeader / EditorPanelActionsMenu -->
      <header class="row docHead">${title ? `<span class="muted small cut">${esc(title)}</span>` : ''}<span>分镜.md</span>
        <select aria-label="分镜版本" class="muted small version">${options(v)}</select><span class="grow"></span>
        ${list.versions.length > 1 ? '<button class="outline compareOpen" data-testid="compare-open" data-action="compare">并排比较</button>' : ''}
        ${!board.final && usable(board) ? `<button class="compareOpen outline" data-action="final" data-version="${v}">${board.diff ? '用新版' : '设为定稿'}</button>` : ''}
        <button class="icon" aria-label="更多" title="更多" data-testid="doc-menu" data-action="menu" aria-expanded="false">${ic('more',12)}</button>
        <div class="pop" hidden>
          <button class="option" data-action="source">${ic('info',14)}查看来源</button>
          <button class="option" data-action="rewrite">${ic('rotateCcw',14)}重写整版</button>
          <button class="option" data-action="copy">${ic('copy',14)}复制路径</button>
          <button class="option" data-action="md" data-testid="doc-export">${ic('download',14)}导出 Markdown</button>
          <button class="option" data-action="json">${ic('download',14)}导出 JSON</button>
        </div></header><div class="docScroll grow scroll">${board.structured ? diffCard(board) + table(board) : raw(board)}</div>`;
    const scroll = $('.tableScroll');
    if (scroll) { observer.observe(scroll); scroll.onscroll = () => fade(scroll); }
  }
  function dialog(title, inner, footer = '<button class="outline" data-action="close">关闭</button>') {
    const d = document.createElement('dialog');
    d.className = 'dialog';
    d.setAttribute('aria-label', title);
    d.innerHTML = `<!-- T3 Dialog / DialogFooter --><div class="dialogBody"><h2>${esc(title)}</h2>${inner}<p role="alert" hidden></p></div><footer class="dialogFoot row">${footer}</footer>`;
    d.onclose = () => d.remove();
    host.append(d); d.showModal();
    return d;
  }
  function showSource() {
    const s = board.source;
    const info = s.manual ? '手动修改' : `${s.agent} · 会话 ${s.sessionId} · 本轮装配：${s.skills.map(k => [k.name || k.id, k.version].filter(Boolean).join(' ')).join('、') || '空选'}`;
    dialog(`分镜 · ${label(board)}`, `<p class="raw">${esc(info)}</p>${board.baseVersion ? `<p>基于 v${board.baseVersion}</p>` : ''}${board.raw ? `<p class="raw">${esc(board.raw)}</p>` : ''}`);
  }
  function cell(b, shot, n) {
    const items = refs(b, n), images = items.map(image).join('');
    return `<div class="comparison"><strong class="muted">${label(b)} · 第 ${n} 镜</strong>
      ${shot ? `${images ? `<div class="pic">${images}</div>` : '<div class="noPic muted">还没有图</div>'}
      <p>${esc(shot.picture)}</p>${shot.line ? `<p>${esc(shot.line)}</p>` : ''}<p>${esc([shot.duration, ...items.map(credit)].filter(Boolean).join(' · '))}</p>` : '<p class="muted">没有这一镜</p>'}</div>`;
  }
  async function compare(l, r) {
    const { left, right, changed } = await get('compare', { left: l, right: r });
    if (ctrl.signal.aborted) return;
    const versions = [left, right], structured = versions.every(b => b.structured);
    const columns = versions.map(b => new Map(b.shots.map(s => [s.n, s])));
    const nums = [...new Set(versions.flatMap(b => b.shots.map(s => s.n)))].sort((a,b) => a-b);
    const cells = structured ? nums.map(n => versions.map((b,i) => cell(b, columns[i].get(n), n)).join('')).join('')
      : versions.map(b => `<div class="comparison"><strong>${label(b)}</strong>${b.structured ? b.shots.map(s => cell(b,s,s.n)).join('') : raw(b)}</div>`).join('');
    const select = (v, side) => list.versions.length === 2 ? `v${v}` : `<select class="version" aria-label="${side}侧版本">${options(v)}</select>`;
    const summary = !structured ? '' : changed.length ? `；差在第 ${changed.join('、')} 镜` : '；镜头内容相同';
    const d = $('dialog.compare') || document.createElement('dialog');
    d.className = 'dialog compare'; d.dataset.testid = 'compare-dialog'; d.setAttribute('aria-label','两版分镜');
    const title = ctx.title || el.dataset.title;
    d.innerHTML = `<!-- Orca ExternalFileChangeCompareDialog / ImageDiffViewer -->
      <header><h2>${title ? esc(title) + ' · ' : ''}两版分镜</h2><p class="muted">左 ${select(l,'左')}，右 ${select(r,'右')}${summary}</p><p role="alert" hidden></p></header>
      <div class="grow scroll compareGrid" tabindex="0" aria-label="两版逐镜对比">${cells}</div>
      <footer class="row"><button data-action="close">再看看</button><span class="grow"></span>${versions.map(pick).join('')}</footer>`;
    if (!d.open) { d.onclose = () => d.remove(); host.append(d); d.showModal(); }
    for (const [i, select] of [...d.querySelectorAll('select')].entries()) select.onchange = () => {
      const pair = [l, r]; pair[i] = +select.value;
      if (pair[0] === pair[1]) pair[1-i] = [l,r][i];
      run(() => compare(...pair));
    };
  }
  function edit(n) {
    const s = board.shots.find(r => r.n === n);
    dialog(`第 ${n} 镜 · v${board.version}`, `
      <form id="board-edit-${n}" data-shot="${n}">
        <label>画面<textarea class="field" required name="picture">${esc(s.picture)}</textarea></label>
        <label>台词<textarea class="field" name="line">${esc(s.line)}</textarea></label>
        <label>时长<input class="field" name="duration" value="${esc(s.duration)}"></label>
        <label>引用素材<input class="field" name="refs" value="${esc(s.refs.join('、'))}"></label>
      </form>`, `<button class="outline" data-action="redo" data-n="${n}">重做此镜</button><span class="grow"></span><button data-action="close">取消</button><button class="primary" data-action="save">另存新版</button>`);
  }
  async function rewrite(shotNo) {
    const detail = await post('rewrite', { baseVersion: board?.version, shotNo });
    if (!detail.needsSkillPick || ctrl.signal.aborted) return;
    $('dialog[open]')?.close();
    if (ctx.onSkillPick) await ctx.onSkillPick(detail);
    else if (host.dispatchEvent(new CustomEvent('wb:boards-skill-pick', { detail, bubbles: true, cancelable: true }))) notify('待选 Skill');
  }
  async function finalize(version, confirmed) {
    const expectedFinal = list.finalVersion;
    if (expectedFinal && !confirmed) {
      dialog('换定稿？', `<p>v${expectedFinal} → v${version}</p>`,
        `<button data-action="close">再看看</button><button class="primary" data-action="confirm" data-version="${version}">用 v${version} 作定稿</button>`);
      return;
    }
    const { progressSynced } = await post('finalize', { version, expectedFinal });
    await load(version);
    notify(`定稿：分镜 v${version}${progressSynced ? '' : ' · 未同步作品进度'}`);
  }
  function menu(open) {
    if (!$('.pop')) return;
    $('.pop').hidden = !open;
    $('[data-action=menu]').setAttribute('aria-expanded', String(open));
    if (open) $('.option').focus();
  }
  async function run(fn) {
    if (busy || ctrl.signal.aborted) return;
    busy = true;
    try { await fn(); }
    catch (e) {
      if (e.status === 409 && e.diff) {
        const { line, current, proposed } = e.diff;
        dialog('定稿冲突', `<div class="shotDiff"><span>第 ${line} 行</span><div class="diffLines"><div class="before">原稿 · ${esc(current.join('\n'))}</div><div class="after">新版 · ${esc(proposed.join('\n'))}</div></div></div>`);
        return;
      }
      const alert = [...host.querySelectorAll('dialog[open] [role=alert]')].at(-1);
      const message = ctx.shortError?.(e.message) || '操作失败';
      if (alert) { alert.hidden = false; alert.textContent = message; }
      else notify(message);
    } finally { busy = false; }
  }
  async function action(btn) {
    const { action, version, n } = btn.dataset;
    if (action !== 'menu') menu(false);
    switch (action) {
      case 'menu': return menu($('.pop').hidden);
      case 'source': return showSource();
      case 'copy': await navigator.clipboard.writeText(board.file); return notify('已复制路径');
      case 'close': return btn.closest('dialog').close();
      case 'compare': {
        const other = board.baseVersion || list.versions.findLast(v => v !== board.version);
        return compare(Math.min(other,board.version), Math.max(other,board.version));
      }
      case 'final': case 'confirm': return finalize(+version, action === 'confirm');
      case 'rewrite': return rewrite();
      case 'redo': return rewrite(+n);
      case 'save': {
        const form = $('dialog form');
        if (!form.reportValidity()) return;
        const saved = await post('edit', { baseVersion: board.version, shotNo: +form.dataset.shot, patch: Object.fromEntries(new FormData(form)) });
        return load(saved.version);
      }
      case 'md': case 'json': {
        notify('正在导出…');
        const data = await get('export', { version: board.version });
        const name = download(action, data, board.version);
        notify(`已导出 ${name} · 引用素材 ${data.json.assets.length} 项`);
      }
    }
  }
  host.onclick = e => {
    const btn = e.target.closest('button[data-action]'), row = e.target.closest('tr[data-shot]');
    if (btn) run(() => action(btn));
    else if (row && getSelection().isCollapsed) run(() => edit(+row.dataset.shot));
  };
  host.onchange = e => { if (e.target.matches('.docHead select')) run(() => load(+e.target.value)); };
  host.onkeydown = e => {
    if (e.key === 'Escape' && !$('.pop')?.hidden) menu(false);
    if (e.key === 'Enter' && e.target.matches('tr[data-shot]')) run(() => edit(+e.target.dataset.shot));
  };
  host.onsubmit = e => e.preventDefault();
  document.addEventListener('pointerdown', e => { if (!host.contains(e.target) || !e.target.closest('.pop,[data-action=menu]')) menu(false); }, { signal: ctrl.signal });
  try { await load(ctx.version); } catch (e) { dispose(); throw e; }
  return dispose;
}
