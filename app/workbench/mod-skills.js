const base = '/api/wb/skills/';
const paths = {
  skill: 'M10 4Q9 12 2 13q7 1 8 9 1-8 8-9-7-1-8-9M19 2v6M16 5h6',
  check: 'M4 12l5 5L20 6', search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0M15 15l6 6',
  user: 'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21a8 7 0 0 1 16 0',
  folder: 'M3 5h6l2 2h10v12H3z', x: 'M6 6l12 12M18 6 6 18', up: 'M12 20V4M5 11l7-7 7 7'
};
const icon = (name, size = 16) => `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`;
const blank = () => ({ ids: [], bodies: {}, tokens: 0 });
function count(text) { let chars = 0; for (const _ of text) chars++; return Math.ceil(chars / 4); }
const valueOf = v => typeof v === 'function' ? v() : v;

// Each pane owns its draft. An in-flight list/assemble response cannot revive a
// dismissed menu, attach to another pane or overwrite the next draft.
export function attachSkillMenu(inputEl, { ctx, pane, project, initial, onApply = () => {} }) {
  const doc = inputEl.ownerDocument, life = new AbortController(), opts = { signal: life.signal };
  const compose = inputEl.closest('[data-testid="composer"], .compose') || inputEl;
  let menu, picking, installed = [], payload = blank(), saving = Promise.resolve();
  if (initial) { installed=initial.skills; payload=initial.selection; }
  const chips = [];
  const panePath = () => `${base}last?pane=${encodeURIComponent(pane)}`;
  function remember(ids) {
    saving = saving.then(() => ctx.api('POST', panePath(), { ids })).catch(() => ctx.toast?.('选择未保存'));
  }
  function dismiss(focus = false) {
    menu?.remove(); menu = null;
    if (focus) inputEl.focus({ preventScroll: true });
  }
  function publish() { onApply(structuredClone(payload)); }
  function drawChips() {
    while (chips.length) chips.pop().remove();
    for (const { id, name } of installed) {
      const chip = doc.createElement('span'); chip.className = 'wb-skills skillChip'; chip.dataset.testid = 'skill-chip'; chip.dataset.skillId = id;
      chip.innerHTML = `<!-- 抄 T3 ContextChip kind=skill -->${icon('skill',14)}<span class="cut"></span><button type="button" aria-label="移除 Skill">${icon('x',12)}</button>`;
      chip.querySelector('.cut').textContent = name; chip.title = name;
      chip.querySelector('button').onclick = () => removeSkill(id);
      inputEl.before(chip); chips.push(chip);
    }
  }
  function removeSkill(id) {
    installed = installed.filter(s => s.id !== id);
    const bodies = { ...payload.bodies }; delete bodies[id];
    payload = { ids: installed.map(s => s.id), bodies, tokens: Object.values(bodies).reduce((sum,b) => sum + count(b), 0) };
    drawChips(); publish(); remember(payload.ids); inputEl.focus();
  }
  function sent() { dismiss(); installed = []; payload = blank(); drawChips(); publish(); }
  async function openMenu() {
    if (life.signal.aborted) return;
    dismiss();
    const box = doc.createElement('section'); menu = box;
    box.className = 'wb-skills banner empty'; box.dataset.testid = 'skill-menu'; box.dataset.trigger = 'dollar';
    box.innerHTML = `<!-- 抄 T3 ComposerBanner.Surface attached、ComposerCommandMenu、ui/checkbox -->
      <div data-testid="skill-task" hidden></div>
      <label class="row bannerSearch">${icon('search',14)}<input aria-label="搜索 Skill" placeholder="搜索"></label>
      <div class="skillList" role="menu" aria-label="Skill"></div>
      <div class="skillFooter row" data-testid="skill-footer"><button type="button" data-testid="skill-add" disabled>添加</button><span aria-live="polite"></span><button type="button" data-testid="skill-reuse" disabled>沿用上次</button><button type="button" class="without">不用</button><button type="button" class="primary" data-testid="skill-apply" disabled>应用</button></div>`;
    const $ = s => box.querySelector(s), search = $('input'), list = $('.skillList'), apply = $('.primary'), reuse = $('[data-testid="skill-reuse"]');
    const add = $('[data-testid="skill-add"]');
    const picked = new Set(); let catalog = [], last = [], navigated = false, busy = false;
    const currentProject = valueOf(project) || '';
    // Measure before inserting the banner; leave the draft stationary.
    // In the workbench the composer sits at the top of its own dock.
    const paneTop = compose.closest('[data-testid="pane"]')?.getBoundingClientRect().top || 0;
    const top = compose.getBoundingClientRect().top;
    compose.before(box);
    box.style.maxHeight = `${Math.max(88, top - paneTop + 12)}px`;
    function total() {
      const cost = catalog.reduce((n,s) => n + (picked.has(s.id) ? s.tokens : 0), 0);
      $('.skillFooter span').textContent = `已选 ${picked.size} · ≈${cost.toLocaleString('en-US')} tokens`;
      for (const row of list.querySelectorAll('button')) row.setAttribute('aria-checked', String(picked.has(row.dataset.skillId)));
    }
    function highlight(row, scroll = false) {
      list.querySelector('.active')?.classList.remove('active'); row.classList.add('active');
      if (scroll) row.scrollIntoView({ block: 'nearest' });
    }
    function fill() {
      box.classList.toggle('empty', !catalog.length);
      list.replaceChildren(); navigated = false;
      const query = search.value.toLocaleLowerCase().trim();
      for (const s of catalog.filter(s => `${s.name} ${s.description}`.toLocaleLowerCase().includes(query))) {
        const row = doc.createElement('button'); row.type = 'button'; row.className = 'skillRow';
        row.dataset.testid = 'skill-row'; row.dataset.skillId = s.id; row.setAttribute('role','menuitemcheckbox');
        const personal = s.source === 'personal', cost = s.tokens < 100 ? `${s.tokens}` : `${(s.tokens / 1000).toFixed(1)}k`;
        row.innerHTML = `<span class="tick">${icon('check',12)}</span>${icon('skill')}<span class="skillName cut"></span><small class="version"></small><small class="cost"></small><span class="badge row">${icon(personal ? 'user' : 'folder',12)}${personal ? '个人' : '项目'}</span>`;
        row.querySelector('.skillName').textContent = s.name;
        const version = row.querySelector('.version'); if (s.version) version.textContent = s.version; else version.remove();
        row.querySelector('.cost').textContent = `≈${cost}`;
        row.title = [s.name, s.version, `≈${s.tokens} tokens`].filter(Boolean).join(' · ');
        row.onmousemove = () => highlight(row);
        row.onclick = () => { if (busy) return; picked.has(s.id) ? picked.delete(s.id) : picked.add(s.id); highlight(row); total(); search.focus(); };
        list.append(row);
      }
      if (list.firstChild) highlight(list.firstChild);
      total();
    }
    total(); search.oninput = fill;
    add.onclick = async () => {
      if (busy) return;
      busy = true; add.disabled = true; picking = box;
      try {
        const pick = ctx.pick || (await import('./ui.js')).pathInput;
        const file = await pick('attachment');
        if (!file || menu !== box) return;
        const { skill } = await ctx.api('POST', base + 'register', { path: file.path || file, project: currentProject });
        if (menu !== box) return;
        catalog = catalog.filter(s => s.id !== skill.id);
        catalog.push(skill); search.value = ''; fill();
      } catch { if (menu === box) ctx.toast?.('添加失败'); }
      finally {
        if (picking === box) picking = null;
        busy = false; add.disabled = false;
        if (menu === box) (catalog.length ? search : add).focus({ preventScroll: true });
      }
    };
    search.onkeydown = e => {
      if (e.isComposing || busy) return;
      const rows = Array.from(list.querySelectorAll('button')), active = list.querySelector('.active');
      if (['ArrowDown','ArrowUp'].includes(e.key) && rows.length) {
        e.preventDefault(); navigated = true; highlight(rows[(rows.indexOf(active) + rows.length + (e.key === 'ArrowDown' ? 1 : -1)) % rows.length], true);
      } else if (e.key === 'Enter' || (e.key === ' ' && navigated)) {
        e.preventDefault(); if (e.metaKey || e.ctrlKey) apply.click(); else active?.click();
      }
    };
    reuse.onclick = () => { if (busy) return; picked.clear(); last.forEach(id => picked.add(id)); search.value = ''; fill(); search.focus(); };
    async function confirm(ids) {
      if (busy) return; busy = true; apply.disabled = true;
      try {
        const result = ids.length ? await ctx.api('POST', base + 'assemble', { ids, project: currentProject }) : { skills: [], bodies: {}, tokens: 0 };
        if (menu !== box) return;
        installed = result.skills; payload = { ids: installed.map(s => s.id), bodies: result.bodies, tokens: result.tokens };
        dismiss(true); drawChips(); remember(payload.ids); publish();
      } catch { if (menu === box) { busy = false; apply.disabled = false; ctx.toast?.('应用失败'); } }
    }
    apply.onclick = () => confirm([...picked]); $('.without').onclick = () => confirm([]);
    try {
      const [data, previous] = await Promise.all([ctx.api('GET', `${base}list?project=${encodeURIComponent(currentProject)}`), saving.then(() => ctx.api('GET', panePath()))]);
      if (menu !== box) return;
      catalog = data.skills; const available = new Set(catalog.map(s => s.id)); last = previous.ids.filter(id => available.has(id));
      reuse.disabled = !last.length; apply.disabled = false; add.disabled = false; fill();
      (catalog.length ? search : add).focus({ preventScroll: true });
    } catch { if (menu === box) { dismiss(true); ctx.toast?.('加载失败'); } }
  }
  inputEl.addEventListener('input', e => {
    const pos = inputEl.selectionStart;
    if (!e.isComposing && pos > 0 && inputEl.value[pos-1] === '$' && (!e.inputType || e.inputType.startsWith('insert'))) {
      inputEl.setRangeText('',pos-1,pos,'end'); openMenu();
    }
  }, { ...opts, capture: true });
  inputEl.addEventListener('keydown', e => {
    if (!e.isComposing && e.key === 'Backspace' && inputEl.selectionStart === 0 && inputEl.selectionEnd === 0 && installed.length) {
      e.preventDefault(); removeSkill(installed.at(-1).id);
    }
  }, opts);
  doc.addEventListener('pointerdown', e => { if (menu && picking !== menu && !menu.contains(e.target)) dismiss(); }, { ...opts, capture: true });
  doc.addEventListener('keydown', e => { if (menu && picking !== menu && e.key === 'Escape' && !e.isComposing) { e.stopPropagation(); e.preventDefault(); dismiss(true); } }, { ...opts, capture: true });
  inputEl.addEventListener('wb:sent', sent, opts);
  drawChips();
  return { open: openMenu, sent, getSelection: () => structuredClone(payload), getSkills: () => structuredClone(installed), destroy() { life.abort(); dismiss(); installed = []; payload = blank(); drawChips(); } };
}

export function mount(el, ctx) {
  const existing = el.matches('input,textarea') ? el : el.querySelector('[data-testid="composer-input"],textarea');
  const owner = el.closest('[data-pane]');
  const options = { ...ctx, ctx, pane: ctx.pane ?? owner?.dataset.pane ?? 'default',
    project: ctx.project ?? el.dataset.project };
  if (existing) return attachSkillMenu(existing, options);
  el.innerHTML = `<!-- 抄 T3 ComposerBanner.Surface、聊天输入框；Orca 活动行 -->
    <div class="wb-skill-lane" aria-live="polite"></div><div class="wb-skill-dock"><div class="compose" data-testid="composer"><div class="editor"><textarea rows="2" class="prompt" data-testid="composer-input"></textarea></div><div class="controls"><button type="button" class="send" data-testid="send" aria-label="发送" disabled>${icon('up')}</button></div></div></div>`;
  const input = el.querySelector('textarea'), send = el.querySelector('.send'); input.placeholder = '消息';
  let pending = false;
  const update = () => { send.disabled = pending || !ctx.onSend || !(input.value.trim() || controller.getSkills().length); };
  const controller = attachSkillMenu(input, { ...options, onApply(p) { update(); ctx.onApply?.(p); } });
  input.oninput = update;
  send.onclick = async () => {
    if (send.disabled) return;
    const text = input.value, skills = controller.getSkills(); pending = true; update(); input.readOnly = true;
    try {
      await ctx.onSend({ text, ...controller.getSelection(), skills });
      input.value = ''; controller.sent();
    } catch { ctx.toast?.('发送失败'); }
    finally { input.readOnly = false; pending = false; update(); input.focus(); }
  };
  input.onkeydown = e => { if (!e.isComposing && e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send.click(); } };
  return controller;
}
