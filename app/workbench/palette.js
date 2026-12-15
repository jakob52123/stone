import { $, esc, ic, logo, projectTones, say } from './ui.js';
import { assetIcon, credit } from './mod-assets.js';

// Orca v1.4.304 worktree-jump/worktree-jump-palette-surface.tsx,
// WorktreeJumpPalette.tsx + worktree-jump-palette-model.ts (unmount after close).
const RESULT_KEYS = new Set(['Enter', 'ArrowDown', 'ArrowUp', 'Home', 'End', 'PageDown', 'PageUp']);
const PALETTE_CLOSE_LINGER_MS = 300;
const icons = { reports: 'book', works: 'play', inbox: 'folder', acp: 'settings', settings: 'settings',
  boards: 'grid', review: 'play', copy: 'copy', assets: 'image', memory: 'book' };

function avatar(id, name) {
  const node = $(id === 'bot' ? '#patrolBot .avatar' : `#plannedBots [data-id="${id}"] .avatar`)?.cloneNode(true);
  if (!node) return `<span class="botLetter">${esc(name[0])}</span>`;
  $('.botMark', node)?.remove();
  node.querySelectorAll('img').forEach(img => img.removeAttribute('src'));
  return node.outerHTML;
}

export function palette({ commands, store, api, projectName, choose }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'dialog command';
  dialog.setAttribute('aria-label', '搜索');
  dialog.innerHTML = `<label class="cmdInput">${ic('search', 18)}<input autofocus autocomplete="off" placeholder="搜索" aria-label="搜索" role="combobox" aria-expanded="true" aria-controls="cmdResults"></label>
    <div class="cmdList scroll" id="cmdResults" role="listbox" aria-label="结果"></div>
    <div class="cmdHelp row"><span><kbd>↵</kbd> 打开</span><span><kbd>Esc</kbd> 关闭</span><span><kbd>↑↓</kbd> 移动</span></div>`;
  const input = $('input', dialog), list = $('.cmdList', dialog);
  const base = Object.entries(commands).map(([action, name]) => ({
    name, action, icon: ['topic', 'retro', 'bot'].includes(action) ? avatar(action, name) : ic(icons[action] || 'chat'),
    sub: ['boards', 'review', 'copy', 'inbox'].includes(action) ? projectName : '',
  }));
  const projects = new Map(store.projects.map((p, i) => [p.id, { name: p.name, tone: projectTones[i % projectTones.length] }]));
  for (const s of store.sessions) {
    const p = projects.get(s.project);
    base.push({ id: s.id, name: s.title, action: 'select', icon: logo(s.agent), sub: p?.name, tone: p?.tone });
  }
  let active = 0, rows = [], materials = [];
  function highlight(index, scroll = true) {
    const prev = list.children[active];
    prev?.classList.remove('active');
    prev?.setAttribute('aria-selected', 'false');
    active = index;
    const node = list.children[index];
    node.classList.add('active');
    node.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', node.id);
    list.setAttribute('aria-activedescendant', node.id);
    if (scroll) node.scrollIntoView({ block: 'nearest' });
  }
  function filter(keep) {
    const q = input.value.trim().toLowerCase();
    const selected = keep && rows[active];
    rows = base.concat(materials).filter(x => `${x.name} ${x.sub || ''}`.toLowerCase().includes(q));
    list.innerHTML = rows.map((r, i) => `<button class="option" role="option" tabindex="-1" id="cmd-${i}" data-index="${i}" aria-selected="false">
      ${r.icon}<span class="cut">${esc(r.name)}</span><small class="row end">${r.tone ? `<span data-part="monogram">${esc(Array.from(r.sub)[0])}</span>` : ''}<span class="cut">${esc(r.sub || '')}</span></small></button>`).join('') || '<p class="muted">无结果</p>';
    for (const mono of list.querySelectorAll('[data-part=monogram]')) {
      const [light, dark] = rows[mono.closest('button').dataset.index].tone;
      mono.style.setProperty('--tone', light);
      mono.style.setProperty('--tone-dark', dark);
    }
    if (rows.length) highlight(Math.max(0, rows.indexOf(selected)));
    else {
      input.removeAttribute('aria-activedescendant');
      list.removeAttribute('aria-activedescendant');
    }
  }
  function open(row) {
    if (!row) return;
    dialog.close();
    choose(row.action, row.id);
  }
  input.oninput = () => filter(false);
  dialog.onkeydown = e => {
    if (e.isComposing || e.keyCode === 229 || !RESULT_KEYS.has(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    const n = rows.length;
    if (!n) return;
    if (e.key === 'Enter') return open(rows[active]);
    const page = Math.max(1, Math.floor(list.clientHeight / list.firstElementChild.offsetHeight));
    highlight({ ArrowDown: (active + 1) % n, ArrowUp: (active + n - 1) % n, Home: 0, End: n - 1,
      PageUp: Math.max(0, active - page), PageDown: Math.min(n - 1, active + page) }[e.key]);
  };
  list.onpointermove = e => {
    const item = e.target.closest('[role=option]');
    if (item && (e.movementX || e.movementY)) highlight(+item.dataset.index, false);
  };
  list.onmousedown = e => { if (e.target.closest('button')) e.preventDefault(); };
  dialog.onclick = e => {
    if (e.target === dialog) dialog.close();
    const item = e.target.closest('[role=option]');
    if (item) open(rows[item.dataset.index]);
  };
  dialog.onclose = () => {
    dialog.querySelectorAll('[id]').forEach(n => n.removeAttribute('id'));
    setTimeout(() => dialog.remove(), PALETTE_CLOSE_LINGER_MS);
  };
  document.body.append(dialog);
  dialog.showModal();
  filter(false);
  api('GET', '/api/wb/assets/list').then(({ assets }) => {
    if (!dialog.open) return;
    materials = assets.map(a => ({ id: a.id, action: 'asset-result', name: a.name, sub: credit(a), icon: assetIcon(a.type) }));
    filter(true);
  }).catch(() => { if (dialog.open) say('素材加载失败', 'error'); });
}
