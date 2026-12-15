import { request } from './auth.js';
const $ = (s, root = document) => root.querySelector(s),
  $$ = (s, root = document) => [...root.querySelectorAll(s)];
const esc = (v) =>
  String(v).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]),
  );
const clamp = (n, a, b) => Math.max(a, Math.min(b, n)), test = (id) => `data-testid="${id}"`;
const paths = {
  play: 'M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z',
  pause:
    'M15 3h3q1 0 1 1v16q0 1-1 1h-3q-1 0-1-1V4q0-1 1-1M6 3h3q1 0 1 1v16q0 1-1 1H6q-1 0-1-1V4q0-1 1-1',
  mapPin:
    'M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0M15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  info: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 16v-4M12 8h.01',
  rotateCcw: 'M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5',
  imageOff:
    'M2 2 22 22M10.41 10.41a2 2 0 1 1-2.83-2.83M13.5 13.5 6 21M18 12 21 15M3.59 3.59A1.99 1.99 0 0 0 3 5v14a2 2 0 0 0 2 2h14c.55 0 1.052-.22 1.41-.59M21 15V5a2 2 0 0 0-2-2H9',
  externalLink: 'M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6',
  maximize: 'M15 3h6v6M21 3l-7 7M9 21H3v-6M3 21l7-7',
  minimize: 'M14 4v6h6M14 10l7-7M10 20v-6H4M10 14l-7 7',
  triangleAlert:
    'M10.3 3.8 2.2 18a2 2 0 0 0 1.7 3h16.2a2 2 0 0 0 1.7-3L13.7 3.8a2 2 0 0 0-3.4 0M12 9v4M12 17h.01',
  circleAlert: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 8v4M12 16h.01',
  minus: 'M5 12h14',
  circleStop: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M10 9h4q1 0 1 1v4q0 1-1 1h-4q-1 0-1-1v-4q0-1 1-1',
  copy: 'M9 9h12v12H9zM15 6V3H3v12h3',
  reply: 'M9 17l-6-6 6-6M3 11h11a7 7 0 0 1 7 7',
  quote: 'M3 5h7v7l-4 7H3l3-7H3zM14 5h7v7l-4 7h-3l3-7h-3z',
  shieldAsk: 'M12 2L3 6v5q0 7 9 11 9-4 9-11V6zM10 9a2 2 0 1 1 3 2l-1 1v1M12 16h.01',
  equalize: 'M3 4h18v16H3zM9 4v16M15 4v16',
  shieldCheck: 'M12 2L3 6v5q0 7 9 11 9-4 9-11V6zM8 12l3 3 5-6',
  left: 'M15 5l-7 7 7 7',
  right: 'M9 5l7 7-7 7',
  down: 'M5 9l7 7 7-7',
  up: 'M12 20V4M5 11l7-7 7 7',
  side: 'M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2M9 3v18',
  panel: 'M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2M15 3v18',
  split: 'M4 3h16q1 0 1 1v16q0 1-1 1H4q-1 0-1-1V4q0-1 1-1M12 3v18',
  below: 'M3 4h18v16H3zM3 12h18',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
  image:
    'M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2M3 17l5-5 4 4 5-6 4 5M10 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0',
  book: 'M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5Q16 3 12 6v14',
  plus: 'M5 12h14M12 5v14',
  x: 'M6 6l12 12M18 6 6 18',
  check: 'M4 12l5 5L20 6',
  more: 'M4 12h.1M12 12h.1M20 12h.1',
  ask: 'M5 18a9 9 0 1 1 4 2L3 22zM9.5 9a2.5 2.5 0 1 1 4 2L12 13M12 16h.1',
  help: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M9.5 9a2.5 2.5 0 1 1 4 2L12 13M12 16h.1',
  settings:
    'M9 4l1-2h4l1 2 2 1 2-.2 2 3.5-1 2v3.4l1 2-2 3.5-2-.2-2 1-1 2h-4l-1-2-2-1-2 .2-2-3.5 1-2v-3.4l-1-2 2-3.5L7 5zM16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  folder: 'M3 5h6l2 2h10v12H3z',
  user: 'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21a8 7 0 0 1 16 0',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2',
  term: 'M4 5l6 6-6 6m8 1h8',
  mic: 'M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0zM5 10v2a7 7 0 0 0 14 0v-2M12 19v3',
  clip: 'M20 11l-9 9a6 6 0 0 1-8-8l9-9a4 4 0 0 1 6 6l-9 9a2 2 0 0 1-3-3l9-9',
  file: 'M5 2h9l5 5v15H5zM14 2v6h5M8 12h8m-8 4h6',
  download: 'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',
  open: 'M14 4h6v6M20 4l-9 9M10 5H4v15h15v-6',
  skill: 'M10 4Q9 12 2 13q7 1 8 9 1-8 8-9-7-1-8-9M19 2v6M16 5h6',
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  water: 'M3 3h7v11H3zM14 3h7v6h-7zM3 18h7v3H3zM14 13h7v8h-7z',
  list: 'M4 5h1m4 0h12M4 12h1m4 0h12M4 19h1m4 0h12',
  bell: 'M5 9a7 7 0 1 1 14 0q0 6 2 8H3q2-2 2-8M10 21h4',
  monitor: 'M3 4h18v13H3zM12 17v4m-4 0h8',
  pulse: 'M2 12h5l3-9 4 18 3-9h5',
  calendar: 'M3 5h18v16H3zM7 3v4m10-4v4M3 10h18',
  chat: 'M3 4h18v13H9l-6 4z',
  trash: 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
};
const svg = (inner, size) =>
  `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-linecap="round">${inner}</svg>`;
const ic = (name, size = 16) =>
  svg(`<path d="${paths[name]}" stroke-width="${name === 'more' ? 4 : 1.75}"/>`, size);
const btn = (name, title, act, extra = '', size = 16) =>
  `<button class="icon" title="${title}" aria-label="${title}" data-do="${act}" ${extra}>${
    ic(name, size)
  }</button>`;
function agent(i, size = 16) {
  return svg(
    [
      `<g stroke="#da7756" stroke-width="2.5">${
        Array.from({ length: 7 }, (_, n) => `<path transform="rotate(${n * 26} 12 12)" d="M12 2v20"/>`)
          .join('')
      }</g>`,
      `<g stroke-width="1.8">${
        Array.from(
          { length: 6 },
          (_, n) => `<path transform="rotate(${n * 60} 12 12)" d="M8 14V7a5 5 0 0 1 9.5-2"/>`,
        ).join('')
      }</g>`,
      '<path fill="#5287fa" stroke="none" d="M0 12Q11 11 12 0q1 11 12 12-11 1-12 12Q11 13 0 12"/>',
      `<g transform="scale(.03)" stroke="none">
          <path fill="currentColor" fill-rule="evenodd" d="M165.29 165.29 H517.36 V400 H400 V517.36 H282.65 V634.72 H165.29 Z M282.65 282.65 V400 H400 V282.65 Z"/>
          <path fill="currentColor" d="M517.36 400 H634.72 V634.72 H517.36 Z"/>
        </g>`,
    ][i],
    size,
  );
}
const projectStates = {
  ask: {
    state: 'needs',
    label: '待处理',
    path:
      'M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3M12 17h.01',
  },
  busy: {
    state: 'working',
    label: '运行中',
    path:
      'M10.1 2.182a10 10 0 0 1 3.8 0M13.9 21.818a10 10 0 0 1-3.8 0M17.609 3.721a10 10 0 0 1 2.69 2.7M2.182 13.9a10 10 0 0 1 0-3.8M20.279 17.609a10 10 0 0 1-2.7 2.69M21.818 10.1a10 10 0 0 1 0 3.8M3.721 6.391a10 10 0 0 1 2.7-2.69M6.391 20.279a10 10 0 0 1-2.69-2.7',
  },
  unread: {
    state: 'unread',
    label: '未读',
    path: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M9 12l2 2 4-4',
  },
  done: { state: 'done' },
};
const projectTones = [['#7f22fe', '#a684ff'], ['#e60076', '#fb64b6'], ['#45556c', '#90a1b9']];
const chevron = (size) => svg('<path d="m6 9 6 6 6-6" stroke-width="2"/>', size);

export { $, $$, agent, btn, chevron, esc, ic, projectStates, projectTones, svg, test };
export const labels = { claude: 'Claude Code', codex: 'Codex', pi: 'Pi', gemini: 'Gemini CLI' };
export const logo = (key, size = 16) =>
  key ? agent({ claude: 0, codex: 1, gemini: 2, pi: 3 }[key], size) : ic('chat', size);
export async function api(path, data) {
  const r = await request(
    '/api/' + path,
    data === undefined
      ? {}
      : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) },
  );
  const v = await r.json();
  if (!r.ok) throw Error(v.error || '请求失败');
  return v;
}
export const post = (action, b) => api('workbench/' + action, b);
// Orca v1.4.304 NativeChatEmptyState.tsx, without subtitles (WP5: 40/24px).
export function blank({ icon, title, action }) {
  return `<div class="wbBlank"><span>${ic(icon, 24)}</span><strong>${esc(title)}</strong>${
    action ? `<button class="outline" data-do="${esc(action.name)}">${esc(action.label)}</button>` : ''
  }</div>`;
}
export function skeleton(rows = 4) {
  return `<div class="wbSkeleton" aria-busy="true">${'<i></i>'.repeat(rows)}</div>`;
}
// Only retry reads here. A failed mutation must never be replayed implicitly.
export function readError(host, title, error, retry) {
  const line = String(error.message || '').split(/[\r\n]/, 1)[0];
  host.innerHTML = `<div class="wbBlank"><span>${ic('triangleAlert', 24)}</span><strong>${esc(title)}</strong>${
    line && line !== title && !/token|signature|authorization|[a-f0-9]{32}/i.test(line)
      ? `<details><summary>详情</summary>${esc(line)}</details>` : ''
  }<button class="outline">重试</button></div>`;
  $('button', host).onclick = () => { host.innerHTML = skeleton(); retry(); };
}
// Orca v1.4.304 components/ui/sonner.tsx: bottom-right stack, independent lifetimes.
export function say(message, kind = 'info') {
  const stack = $('#toast'), item = document.createElement('div');
  const icon = { info: 'info', success: 'check', warning: 'triangleAlert', error: 'circleAlert' }[kind] || 'info';
  item.className = 'toastItem row';
  item.dataset.kind = kind;
  item.innerHTML = `${ic(icon, 16)}<span class="grow">${esc(message)}</span><button class="icon" aria-label="关闭">${ic('x', 14)}</button>`;
  const dismiss = () => { item.remove(); stack.hidden = !stack.childElementCount; };
  $('button', item).onclick = dismiss;
  stack.hidden = false;
  stack.append(item);
  if (stack.childElementCount > 3) stack.firstElementChild.remove();
  if (kind !== 'error') setTimeout(dismiss, 5000);
  return dismiss;
}
export function safeURL(s) {
  try {
    const u = new URL(s);
    return ['https:', 'http:'].includes(u.protocol) && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}
export function dialog(title, body) {
  const d = $('#dialog');
  d.innerHTML = `<div class="dialogBody"><h2>${esc(title)}</h2>${body}</div>`;
  if (!d.open) d.showModal();
  return d;
}
export async function pathInput(kind) {
  if (window.webkit?.messageHandlers?.autopub) {
    const { pickNative } = await import('/app.js');
    return pickNative(kind);
  }
  const d = dialog(
    kind === 'folder' ? '添加项目' : kind === 'memory' ? '添加来源' : '添加附件',
    '<label>绝对路径<input class="field" autofocus></label><div class="row end"><button value="cancel">取消</button><button class="primary" value="ok">选择</button></div>',
  );
  return new Promise((resolve) => {
    const i = $('input', d);
    i.focus();
    d.onclick = (e) => {
      if (e.target.value === 'cancel' || e.target.value === 'ok') d.close(e.target.value);
    };
    i.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.isComposing) d.close('ok');
    };
    d.returnValue = '';
    d.addEventListener('close', () => {
      d.onclick = null;
      resolve(d.returnValue === 'ok' ? i.value.trim() : null);
    }, { once: true });
  });
}
