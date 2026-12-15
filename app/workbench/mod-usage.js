// Interaction and readout: stablyai/orca v1.4.304, NativeChatContextUsageRing.tsx
// and shared/native-chat/native-chat-context-usage-summary.ts. Vanilla DOM, no React portal.
const circumference = 14 * Math.PI;
const mounted = new WeakMap();

function tokens(n) {
  if (Math.round(n / 100) >= 10000) return `${Number((n / 1e6).toFixed(1))}M`;
  return n >= 1000 ? `${Number((n / 1000).toFixed(1))}k` : String(n);
}

function percent(n) {
  if (n > 0 && n < 0.1) return '<0.1%';
  return `${n < 90 && n > 89.9 ? 89.9 : Number(n.toFixed(1))}%`;
}

export function readout(source) {
  if (!source?.known || !Number.isFinite(source.percentage) || source.percentage < 0) return null;
  const { percentage, usedTokens, windowTokens, estimated } = source;
  const full = Number.isSafeInteger(usedTokens) && usedTokens >= 0 &&
    Number.isSafeInteger(windowTokens) && windowTokens > 0;
  const value = full ? `${tokens(usedTokens)}/${tokens(windowTokens)} · ${percent(percentage)}` : percent(percentage);
  const rows = full && Array.isArray(source.rows) ? source.rows : [];
  return {
    value, label: `上下文 ${value}${estimated ? '（估算）' : ''}`, estimated,
    level: percentage >= 90 ? 'high' : 'normal', filled: Math.min(100, percentage),
    counted: rows.filter(row => !row.deferred && Number.isFinite(row.percentage)),
    deferred: rows.filter(row => row.deferred && Number.isSafeInteger(row.tokens)),
  };
}

function cardFor(data) {
  const card = document.createElement('div');
  card.className = 'pop context wb-usage';
  card.dataset.testid = 'context-card';
  card.setAttribute('role', 'tooltip');
  card.innerHTML = `<div class="row"><b>上下文</b><span class="end muted"></span></div>
    <div class="track" aria-hidden="true"><i></i></div>`;
  card.querySelector('.end').textContent = (data.estimated ? '≈' : '') + data.value;
  card.querySelector('i').style.width = data.filled + '%';
  function rows(parent, items) {
    const list = document.createElement('div');
    list.className = 'breakdown small';
    for (const item of items) {
      const row = document.createElement('div');
      row.className = 'row';
      row.innerHTML = '<span class="cut"></span><span class="end muted"></span>';
      row.firstChild.textContent = item.name;
      row.lastChild.textContent = item.deferred ? tokens(item.tokens) : percent(item.percentage);
      list.append(row);
    }
    parent.append(list);
  }
  if (data.counted.length) rows(card, data.counted);
  if (data.deferred.length) {
    const deferred = document.createElement('div');
    deferred.className = 'deferred muted';
    rows(deferred, data.deferred);
    card.append(deferred);
  }
  return card;
}

/** Own only the supplied slot. A replacement immediately drops any pending hover or request. */
export function ring(el, source) {
  mounted.get(el)?.destroy();
  el.replaceChildren();
  let button, card, timer, listeners, observer;
  const handle = { destroy() {
    close();
    button?.remove();
    if (mounted.get(el) === handle) mounted.delete(el);
  } };
  mounted.set(el, handle);
  if (typeof source?.then === 'function') {
    source.then(render, () => render(null));
  } else render(source);
  return handle;

  function close() {
    clearTimeout(timer);
    listeners?.abort();
    listeners = null;
    observer?.disconnect();
    card?.remove();
    card = null;
    button?.setAttribute('aria-expanded', 'false');
  }
  function watch() {
    if (listeners) return;
    listeners = new AbortController();
    const options = { signal: listeners.signal, capture: true };
    document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); }, options);
    document.addEventListener('pointerdown', e => {
      if (!button.contains(e.target) && !card?.contains(e.target)) close();
    }, options);
    window.addEventListener('resize', close, options);
    window.addEventListener('scroll', e => { if (!card?.contains(e.target)) close(); }, options);
    // controls() and pane redraws can replace the slot while the card is in document.body.
    observer = new MutationObserver(() => { if (!button.isConnected) close(); });
    observer.observe(document.body, { childList: true, subtree: true });
  }
  function leave(e) {
    if (e.pointerType !== 'mouse') return;
    clearTimeout(timer);
    if (card) timer = setTimeout(close, 100);
    else close();
  }
  function render(value) {
    if (mounted.get(el) !== handle) return;
    const data = readout(value);
    if (!data) return;
    button = document.createElement('button');
    button.type = 'button';
    button.className = 'icon ring wb-usage';
    button.dataset.testid = 'context-ring';
    button.dataset.level = data.level;
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-label', data.label);
    button.innerHTML = `<svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2">
      <circle cx="8" cy="8" r="7" opacity=".25"/>
      <circle cx="8" cy="8" r="7" stroke-linecap="round" stroke-dasharray="${circumference}" stroke-dashoffset="${circumference * (1 - data.filled / 100)}"/></svg>`;
    function show() {
      clearTimeout(timer);
      if (card) return;
      if (!button.isConnected || !button.offsetWidth) return close();
      watch();
      card = cardFor(data);
      card.onpointerenter = e => { if (e.pointerType === 'mouse') clearTimeout(timer); };
      card.onpointerleave = leave;
      card.onmousedown = e => e.preventDefault();
      document.body.append(card);
      const r = button.getBoundingClientRect();
      card.style.left = Math.max(8, Math.min(r.right, innerWidth - 8) - card.offsetWidth) + 'px';
      card.style.top = Math.max(8, r.top - card.offsetHeight - 8) + 'px';
      button.setAttribute('aria-expanded', 'true');
    }
    button.onpointerenter = e => {
      if (e.pointerType !== 'mouse') return;
      clearTimeout(timer);
      watch();
      if (!card) timer = setTimeout(show, 150);
    };
    button.onpointerleave = leave;
    button.oncontextmenu = close;
    button.onmousedown = e => e.preventDefault();
    button.onclick = e => { e.preventDefault(); show(); };
    el.append(button);
  }
}

/** Preview only. Production panes use ring(slot, reading) directly. */
export function mount(el, ctx) {
  const grid = document.createElement('div');
  grid.className = 'wb-usage-demo';
  const handles = ['Claude Code', 'Codex', 'Pi', 'Gemini CLI'].map((name, index) => {
    const id = `00000000-0000-4000-8000-00000000000${index}`;
    const pane = document.createElement('section');
    pane.className = 'pane';
    pane.innerHTML = `<!-- T3 Composer + Orca NativeChatContextUsageRing -->
      <div class="compose" data-testid="composer"><div class="editor">
        <textarea rows="2" class="prompt" data-testid="composer-input" placeholder="消息"></textarea>
      </div><div class="controls row"><span class="picker"></span><span class="wb-usage-slot"></span></div></div>`;
    pane.querySelector('.picker').textContent = name;
    pane.querySelector('textarea').setAttribute('aria-label', name);
    grid.append(pane);
    return ring(pane.querySelector('.wb-usage-slot'), ctx.api('GET', '/api/wb/usage/session?id=' + encodeURIComponent(id)));
  });
  el.replaceChildren(grid);
  return { destroy() { handles.forEach(h => h.destroy()); grid.remove(); } };
}
