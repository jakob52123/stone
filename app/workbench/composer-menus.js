import { $, esc, ic } from './ui.js';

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
