import { $, $$, esc, ic, labels, logo, test } from './ui.js';
import { moduleApi } from './auth.js';

// Orca v1.4.304: composer/pickers/use-native-chat-mention-files.ts (20 results),
// composer/editor/use-native-chat-composer-keydown.ts (wrap, never submit while loading).
function mentionAt(input) {
  const end = input.selectionStart;
  if (end !== input.selectionEnd) return;
  const match = /(?:^|\s)@([^\s@]*)$/u.exec(input.value.slice(0, end));
  if (match) return { q: match[1], start: end - match[1].length - 1, end };
}

export function attachMentionMenu(input, { id, post, signal, onError }) {
  const list = document.createElement('div');
  list.className = 'banner mentionList';
  list.dataset.testid = 'mention-menu';
  list.id = `mentions-${id}`;
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', '项目文件');
  let token, timer, index, paths;

  function close() {
    clearTimeout(timer);
    token = null;
    list.remove();
    input.removeAttribute('aria-controls');
    input.removeAttribute('aria-activedescendant');
  }
  function highlight(next) {
    list.children[index]?.setAttribute('aria-selected', 'false');
    index = (next + paths.length) % paths.length;
    const row = list.children[index];
    row.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', row.id);
    row.scrollIntoView({ block: 'nearest' });
  }
  function current() {
    const at = mentionAt(input);
    return token && at?.start === token.start && at.q === token.q;
  }
  function pick(i) {
    if (!current()) return close();
    input.setRangeText(`@${paths[i]} `, token.start, token.end, 'end');
    close();
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus({ preventScroll: true });
  }
  function refresh() {
    close();
    const at = mentionAt(input);
    if (!at) return;
    token = at;
    paths = [];
    timer = setTimeout(async () => {
      try {
        const { files } = await post('files', { id, q: at.q });
        if (at !== token) return;
        if (!current() || !files.length) return close();
        paths = files.slice(0, 20);
        list.innerHTML = paths.map((path, i) => `<button type="button" id="${esc(list.id)}-${i}" role="option" aria-selected="false" tabindex="-1" class="option" title="${esc(path)}">${ic('file', 14)}<span class="cut">${esc(path)}</span></button>`).join('');
        const card = input.closest('.compose');
        card.before(list);
        const top = card.closest('.pane')?.getBoundingClientRect().top || 0;
        list.style.maxHeight = `${Math.min(288, Math.max(48, card.getBoundingClientRect().top - top + 12))}px`;
        highlight(0);
      } catch (error) {
        if (at !== token) return;
        close();
        onError(error, refresh);
      }
    }, 120);
  }
  list.onmousedown = e => e.preventDefault();
  list.onclick = e => {
    const row = e.target.closest('[role=option]');
    if (row) pick([...list.children].indexOf(row));
  };
  list.onmousemove = e => {
    const row = e.target.closest('[role=option]');
    if (row && row !== list.children[index]) highlight([...list.children].indexOf(row));
  };
  input.addEventListener('input', e => e.isComposing ? close() : refresh(), { signal });
  input.addEventListener('compositionend', refresh, { signal });
  input.addEventListener('blur', close, { signal });
  input.addEventListener('selectionchange', () => { if (token && !current()) close(); }, { signal });
  signal.addEventListener('abort', close, { once: true });
  return { close, keydown(e) {
    if (!token) return false;
    if (!current()) { close(); return false; }
    if (e.key === 'Escape') close();
    else if (!e.shiftKey && (e.key === 'Enter' || e.key === 'Tab')) {
      if (paths.length) pick(index);
    } else if (paths.length && ['ArrowDown', 'ArrowUp'].includes(e.key)) {
      highlight(index + (e.key === 'ArrowDown' ? 1 : -1));
    } else return false;
    e.preventDefault();
    return true;
  } };
}

// Orca v1.4.304: session/options/controls/{NativeChatModelCombobox,NativeChatEffortSlider}.tsx.
// Keep CLI order. WP3 uses discrete buttons instead of a continuous thumb.
const level = value => ({ off: '关闭', minimal: '极低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高' })[value] || value;
export function pickerLabel(s, choices) {
  const { model, effort } = s.options || {};
  const name = choices?.models.find(row => row.id === model)?.label || model || labels[s.agent] || '未安装';
  return `${logo(s.agent)}<span class="cut">${esc(name)}</span>${effort ? `<small>${esc(level(effort))}</small>` : ''}${ic('down', 12)}`;
}

export function openPicker(trigger, s, store, choose) {
  const { models = [], efforts = [] } = store.choices?.[s.agent] || {};
  const { model, effort } = s.options || {};
  const row = (key, value, title, checked, disabled = false) =>
    `<button type="button" class="option" role="menuitemradio" aria-checked="${checked}" data-${key}="${esc(value)}" tabindex="-1" ${disabled ? 'disabled' : ''}>${key === 'agent' ? logo(value) : ''}<span class="cut">${esc(title)}</span>${checked ? ic('check', 14) : ''}</button>`;
  const menu = document.createElement('div');
  menu.className = 'pop wbAgents composerPicker';
  menu.popover = 'auto';
  menu.innerHTML = `<div role="menu" tabindex="-1" aria-label="选择 Agent" ${test('agent-menu')}>
    <div role="group" aria-label="Agent">${Object.keys(labels).map(a => row('agent', a, labels[a], a === s.agent, !store.agents.includes(a) || a === 'gemini')).join('')}</div>
    ${models.length ? `<div class="composerModels" role="group" aria-label="模型">${row('model', '', '默认', !model)}${models.map(m => row('model', m.id, m.label, m.id === model)).join('')}</div>` : ''}
    ${efforts.length ? `<div class="composerEffort" role="group" aria-label="推理档">${['', ...efforts].map(v => row('effort', v, level(v) || '默认', v === (effort || ''))).join('')}</div>` : ''}
  </div>`;
  ($('#floating') || document.body).append(menu);
  const close = () => {
    trigger.setAttribute('aria-expanded', 'false');
    menu.remove();
  };
  menu.ontoggle = e => { if (e.newState === 'closed' && menu.isConnected) close(); };
  menu.showPopover();
  trigger.setAttribute('aria-expanded', 'true');
  const r = trigger.getBoundingClientRect();
  menu.style.left = Math.max(8, Math.min(innerWidth - menu.offsetWidth - 8, r.right - menu.offsetWidth)) + 'px';
  menu.style.top = Math.max(8, r.top - menu.offsetHeight - 4) + 'px';
  const selected = $('[data-agent][aria-checked=true]:enabled', menu) || $('button:enabled', menu);
  (selected || menu.firstChild).focus({ preventScroll: true });
  if (store.agents.includes('gemini')) {
    moduleApi('GET', '/api/wb/acp/agents').then(({ agents }) => {
      $('[data-agent=gemini]', menu).disabled = !agents.find(a => a.id === 'gemini')?.available;
    }).catch(() => {}); // Remain disabled when the availability probe fails.
  }
  menu.onkeydown = e => {
    if (e.isComposing || e.keyCode === 229 || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
    const buttons = $$('button:enabled', menu);
    const i = buttons.indexOf(document.activeElement);
    const step = { ArrowDown: 1, ArrowUp: -1, ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (step && buttons.length) buttons[(i + step + buttons.length) % buttons.length].focus();
    else if (e.key === 'Home') buttons[0]?.focus();
    else if (e.key === 'End') buttons.at(-1)?.focus();
    else if (e.key === 'Enter') buttons[i]?.click();
    else if (e.key === 'Escape') { close(); trigger.focus({ preventScroll: true }); }
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  menu.onclick = e => {
    const button = e.target.closest('button:enabled');
    if (!button) return;
    close();
    trigger.focus({ preventScroll: true });
    if (button.getAttribute('aria-checked') !== 'true') choose(button.dataset);
  };
  return close;
}
