// Orca v1.4.304: native-chat/session/options/controls/NativeChatSessionOptionPickers.tsx,
// NativeChatHarnessSwitcherPopover.tsx and agent/AgentLaunchPickerDropdown.tsx.
// One dropdown, two layouts. Rail picks in a chat target the next message; launch
// picks only browse a draft until Enter or the Chat segment confirms it.
import { $, $$, esc, ic, labels, post, svg, test } from './ui.js';
import { moduleApi } from './auth.js';
import * as icons from './agent-icons/glyphs.js';

// zh.json composer.optionValue / optionValueShort (the locale keeps High, Med, XHigh).
const levels = { off: '关闭', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' };
const fullLevel = value => levels[value] || value || '默认';
const shortLevel = value => ({ minimal: 'Min', medium: 'Med', xhigh: 'XHigh' })[value] || fullLevel(value);
const pendingText = agent => `下条消息切换至 ${labels[agent]}`;
const icon = (agent, size) => `<span data-agent-icon="${esc(agent)}" aria-hidden="true">${icons[agent]?.(size) || ic('chat', size)}</span>`;
const check = yes => `<span class="pkCheck">${yes ? ic('check', 14) : ''}</span>`;
const emptyOptions = () => ({ model: null, effort: null });
const focus = node => node?.focus({ preventScroll: true });
const clamp = (v, max) => Math.max(0, Math.min(v, max));

// NativeChatSessionOptionPickerTrigger + sessionOptionTriggerCopy. Never claim a
// specific CLI model or reasoning level for an unreported default.
export function updateTrigger(button, session, choices, target) {
  const { agent, options } = target || session;
  const { model, effort } = options || {};
  const name = labels[agent] || '未安装';
  const reported = model || (!target && session.model);
  const label = choices?.[agent]?.models.find(row => row.id === reported)?.label || reported || name;
  const detail = effort ? shortLevel(effort) : '';
  const hint = target ? pendingText(agent) : '';
  const agentPart = label !== name ? name : '';
  button.title = [[label, agentPart, effort && fullLevel(effort)].filter(Boolean).join(' · '), hint].filter(Boolean).join('\n');
  button.setAttribute('aria-label', [[label, detail].filter(Boolean).join(' '), agentPart].filter(Boolean).join(', '));
  button.setAttribute('aria-description', [effort && fullLevel(effort), hint].filter(Boolean).join('. '));
  button.innerHTML = `<span data-composer-label>${icon(agent, 12)}<span class="cut">${esc(label)}</span>${detail ? `<span class="pkLevel">${esc(detail)}</span>` : ''}${ic('down', 12)}</span>
    <span data-composer-compact-icon>${svg('<path d="M3 6h4m4 0h10M3 12h10m4 0h4M3 18h4m4 0h10M7 4v4m10 2v4M7 16v4"/>', 14)}</span>`;
}

// shared/agent-launch/picker/agent-launch-picker-search.ts: named agents first,
// then their catalogs in host order; rank other model + optional level matches.
const tokens = s => s.toLowerCase().replace(/extra[\s-]*high/g, 'xhigh').split(/[\s_\-/·]+/).filter(Boolean);
const score = (word, parts) => parts.includes(word) ? 2 : Number(word.length >= 2 && parts.some(p => p.startsWith(word)));
export function searchSetups(agents, choices, query) {
  const words = tokens(query), named = [], plain = [], matches = [];
  for (const agent of agents) {
    const text = `${agent} ${labels[agent]}`.toLowerCase();
    const { models = [], efforts = [] } = choices[agent] || {};
    if (query.trim().toLowerCase().split(/\s+/).every(w => text.includes(w))) {
      named.push({ agent });
      plain.push(...models.map(model => ({ agent, model })));
      continue;
    }
    const agentScores = words.map(w => score(w, tokens(text)));
    for (const model of models) {
      const parts = tokens(`${model.id} ${model.label}`);
      const shown = words.map((w, i) => Math.max(agentScores[i], score(w, parts)));
      if (!shown.some((n, i) => n > agentScores[i])) continue;
      const withLevel = efforts.filter(v => words.some((w, i) => score(w, [v]) > shown[i]));
      for (const effort of withLevel.length ? withLevel : [undefined]) {
        const values = shown.map((n, i) => effort ? Math.max(n, score(words[i], [effort])) : n);
        if (!values.includes(0)) matches.push({ agent, model, effort, rank: values.reduce((a, b) => a + b, 0) });
      }
    }
  }
  return [...named, ...plain, ...matches.sort((a, b) => b.rank - a.rank)].slice(0, 60);
}

function highlighted(text, query) {
  const words = tokens(query).sort((a, b) => b.length - a.length).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!words.length) return esc(text);
  return text.split(new RegExp(`(${words.join('|')})`, 'ig')).map((s, i) => i % 2 ? `<b>${esc(s)}</b>` : esc(s)).join('');
}

// NativeChatEffortSlider.tsx: the first and last stop are inset half a thumb.
const fraction = (index, count) => count < 2 ? 0 : Math.max(0, index) / (count - 1);
function sliderMarkup(stops) {
  return `<div class="pkFooter" data-option-id="effort"><span class="pkValue" aria-hidden="true"></span>
    <div role="slider" aria-label="推理强度" aria-orientation="horizontal" ${stops.length ? `tabindex="0" aria-valuemin="0" aria-valuemax="${stops.length - 1}"` : 'aria-disabled="true" title="无推理强度"'}>
      <span class="pkTrack"><span class="pkGlide"><span class="pkFill"></span></span></span>
      ${stops.map(v => `<span data-effort-stop="${esc(v)}"></span>`).join('')}
      <span class="pkGlide"><span data-effort-thumb></span></span>
    </div></div>`;
}

function attachSlider(root, stops, value, busy, commit) {
  const track = $('[role=slider]', root), label = $('.pkValue', root);
  const dots = $$('[data-effort-stop]', track), glides = $$('.pkGlide', track);
  const end = stops.length - 1;
  dots.forEach((dot, i) => { dot.style.left = `calc(11px + ${fraction(i, stops.length)} * (100% - 22px))`; });
  let rest = stops.indexOf(value), drag;
  function show(index, f = fraction(index, stops.length)) {
    label.textContent = stops.length ? shortLevel(stops[index]) : '—';
    track.setAttribute('aria-valuetext', stops.length ? fullLevel(stops[index]) : '无推理强度');
    if (stops.length) track.setAttribute('aria-valuenow', Math.max(0, index));
    track.toggleAttribute('data-dragging', !!drag?.moved);
    track.toggleAttribute('data-unplaced', index < 0 && !!stops.length);
    for (const glide of glides) glide.style.transform = `translateX(${f * 100}%)`;
    dots.forEach((dot, i) => dot.toggleAttribute('data-on', index >= 0 && fraction(i, stops.length) <= f + .001));
  }
  show(rest);
  if (!stops.length) return;
  async function choose(index) {
    if (busy()) return;
    show(index);
    if (index === rest) return;
    if (await commit(stops[index])) rest = index;
    else show(rest);
  }
  function preview(x) {
    const r = track.getBoundingClientRect();
    const f = r.width > 22 ? clamp((x - r.left - 11) / (r.width - 22), 1) : 0;
    drag.index = Math.round(f * end);
    show(drag.index, drag.moved ? f : undefined);
  }
  track.onpointerdown = e => {
    if (busy() || drag || e.button !== 0) return;
    e.preventDefault();
    focus(track);
    try { track.setPointerCapture(e.pointerId); } catch { return; }
    drag = { id: e.pointerId, x: e.clientX };
    preview(e.clientX);
  };
  track.onpointermove = e => {
    if (drag?.id !== e.pointerId || (!drag.moved && Math.abs(e.clientX - drag.x) < 3)) return;
    drag.moved = true;
    preview(e.clientX);
  };
  track.onpointerup = e => {
    if (drag?.id !== e.pointerId) return;
    const { index } = drag;
    drag = null;
    choose(index);
  };
  track.onpointercancel = track.onlostpointercapture = e => {
    if (drag?.id !== e.pointerId) return;
    drag = null;
    show(rest);
  };
  track.onkeydown = e => {
    const step = { ArrowRight: 1, ArrowUp: 1, PageUp: 1, ArrowLeft: -1, ArrowDown: -1, PageDown: -1 }[e.key];
    const next = step ? clamp(rest + step, end) : e.key === 'Home' ? 0 : e.key === 'End' ? end : null;
    if (next === null) return;
    e.preventDefault();
    if (!busy()) choose(next);
  };
}

// AgentLaunchEffortColumn and AgentLaunchOpenIn. Only a launch has a Default
// stop; the switcher never pretends a running CLI reported its default level.
function launchColumn(stops, effort) {
  return `<div class="pkEffort scroll"><div>推理强度</div>${stops.length ? `<div role="radiogroup" aria-label="推理强度">${[null, ...stops].map(value => {
    const selected = effort === value;
    return `<button type="button" role="radio" data-level="${esc(value || '')}" aria-checked="${selected}" tabindex="${selected ? 0 : -1}">${esc(fullLevel(value))}${check(selected)}</button>`;
  }).join('')}</div>` : '<div>无推理强度</div>'}</div>`;
}
const openIn = `<div class="pkOpen">打开方式<div role="group" aria-label="打开方式"><button type="button" data-launch aria-pressed="true">${ic('chat', 14)}聊天</button>
  <button type="button" disabled>${svg('<rect x="3" y="3" width="18" height="18" rx="2"/><path d="m7 8 4 4-4 4m6 0h4"/>', 14)}终端</button></div></div>`;

let serial = 0;
function dropdown(trigger, store, { launch = false, session, target, save, start, restore, initial = '' }) {
  const choices = store.choices || {}, active = session?.agent;
  const entries = Object.keys(labels).filter(a => a !== 'gemini' || !store.botId);
  const ready = new Set(entries.filter(a => store.agents.includes(a) && a !== 'gemini'));
  let acpStatus = store.agents.includes('gemini') ? '检测中' : '未安装';
  const drafts = new Map();
  if (!launch && active) drafts.set(active, { ...emptyOptions(), ...session.options });
  if (target) drafts.set(target.agent, target.options);
  let pane = target?.agent || active || [...ready][0] || entries[0];
  const options = () => drafts.get(pane) || emptyOptions();
  let writing = false, changed = false, closed = false, rows, index;
  const menu = document.createElement('div'), listId = `pk-models-${++serial}`;
  menu.popover = 'auto';
  menu.className = `pop pkMenu ${launch ? 'pkLaunch' : 'pkSwitch'}`;
  const searchLabel = launch ? '搜智能体和模型…' : '搜模型和智能体…';
  menu.innerHTML = `<div role="dialog" aria-label="${launch ? '选择智能体' : '模型和推理强度'}" data-agent-launch-picker ${test(launch ? 'agent-launch-menu' : 'agent-menu')}>
    <div class="pkSearch">${ic('search', 14)}<input role="combobox" aria-label="${searchLabel}" placeholder="${searchLabel}" autocomplete="off" aria-expanded="true" aria-controls="${listId}" aria-autocomplete="list">
    <button type="button" data-clear hidden tabindex="-1" aria-label="清除搜索">${ic('x', 12)}</button></div>
    <div class="pkBody"></div></div>`;
  ($('#floating') || document.body).append(menu);
  const input = $('input', menu), body = $('.pkBody', menu);
  input.value = initial;
  const life = new AbortController();
  function place() {
    const r = trigger.getBoundingClientRect(), w = menu.offsetWidth, h = menu.offsetHeight;
    const x = launch ? r.right + 4 : r.right - w;
    const y = launch ? r.top : r.top < h + 12 && innerHeight - r.bottom > r.top ? r.bottom + 4 : r.top - h - 4;
    menu.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, r.width ? x : (innerWidth - w) / 2))}px`;
    menu.style.top = `${Math.max(8, Math.min(innerHeight - h - 8, r.height ? y : (innerHeight - h) / 2))}px`;
  }
  function close(returnFocus = false) {
    if (closed) return;
    closed = true;
    life.abort();
    menu.remove();
    trigger.setAttribute('aria-expanded', 'false');
    if (returnFocus) {
      if (changed && restore) restore();
      else focus(trigger);
    }
  }
  function highlight(next, reveal = true) {
    $('[aria-selected=true][role=option]', body)?.setAttribute('aria-selected', 'false');
    index = next;
    const row = $(`[data-row="${index}"]`, body);
    if (!row) return input.removeAttribute('aria-activedescendant');
    row.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', row.id);
    if (reveal) row.scrollIntoView({ block: 'nearest' });
  }
  function list() {
    const query = input.value.trim(), searching = !!query;
    menu.classList.toggle('pkSearching', searching);
    $('[data-clear]', menu).hidden = launch || !input.value;
    rows = searching ? searchSetups(entries.filter(a => ready.has(a)), choices, query) :
      [{ agent: pane, model: { id: '', label: '默认' } }, ...(choices[pane]?.models || []).map(model => ({ agent: pane, model }))];
    const matches = new Set(searching ? rows.map(row => row.agent) : []);
    for (const button of $$('[role=tab]', body)) {
      const hit = matches.has(button.dataset.agent);
      button.toggleAttribute('data-match', hit);
      button.toggleAttribute('data-dim', matches.size > 0 && !hit);
    }
    let current = -1;
    $('[role=listbox]', body).innerHTML = rows.map(({ agent, model, effort }, i) => {
      const selected = agent === pane && model?.id === (options().model || '') && !effort;
      if (selected) current = i;
      const label = [model?.label || labels[agent], effort && fullLevel(effort)].filter(Boolean).join(' · ');
      const description = !searching && model?.description;
      return `<button type="button" tabindex="-1" role="option" id="${listId}-${i}" data-row="${i}" data-current="${selected}" aria-current="${selected}" aria-selected="false" ${model ? `data-model="${esc(model.id)}"` : ''} ${ready.has(agent) ? '' : 'disabled'}>
        ${searching ? icon(agent, 14) : ''}<span class="cut">${highlighted(label, query)}${description ? `<small class="cut">${esc(description)}</small>` : ''}</span>${check(selected)}</button>`;
    }).join('') || '<div class="pkEmpty">没有匹配项</div>';
    highlight(rows.length ? Math.max(0, rows[0].model ? current : 0) : -1);
  }
  function tabTitle(agent) {
    return ready.has(agent) ? labels[agent] : `${labels[agent]} ${agent === 'gemini' ? acpStatus : '未安装'}`;
  }
  function draw() {
    if (closed) return;
    const stops = ready.has(pane) ? choices[pane]?.efforts || [] : [];
    const pending = !launch && active && pane !== active;
    const rail = entries.map(a => {
      const selected = a === pane, enabled = ready.has(a);
      const title = tabTitle(a);
      return `<button type="button" role="tab" aria-label="${esc(title)}" title="${esc(title)}" aria-selected="${selected}" tabindex="${selected ? 0 : -1}" data-agent="${a}" ${enabled ? '' : 'disabled'}>${icon(a, 18)}</button>`;
    }).join('');
    body.innerHTML = `<div class="pkColumns"><div role="tablist" aria-label="智能体" aria-orientation="vertical">${rail}</div>
      <div role="listbox" class="scroll" id="${listId}" aria-label="模型"></div>${launch ? launchColumn(stops, options().effort) : ''}</div>
      ${launch ? openIn : sliderMarkup(stops)}
      ${pending ? `<div class="pkNotice" role="status">${esc(pendingText(pane))}<button type="button" data-cancel>取消</button></div>` : ''}`;
    if (launch) $('[data-launch]', body).disabled = !ready.has(pane);
    else attachSlider(body, stops, options().effort, () => writing, effort => pick(pane, { effort }, false, null));
    list();
    place();
  }
  async function pick(agent, patch = {}, finish = false, refocus = 'input') {
    if (writing || closed || !ready.has(agent)) return;
    const previous = pane, before = drafts.get(agent);
    const next = { ...emptyOptions(), ...before, ...patch };
    pane = agent;
    drafts.set(agent, next);
    // Keep both pointer capture and the search intact on a slider-only edit.
    if (refocus) input.value = '';
    if (launch && finish) {
      close();
      return start(agent, next);
    }
    if (!launch) {
      writing = true;
      menu.setAttribute('aria-busy', 'true');
      try {
        await save({ agent, options: next });
        changed = true;
      } catch {
        pane = previous;
        drafts.set(agent, before);
        if (!refocus) return false;
        finish = false;
      } finally {
        writing = false;
        menu.removeAttribute('aria-busy');
      }
    }
    if (!refocus) return true;
    if (closed) return;
    if (finish) return close(true);
    const keepFocus = menu.contains(document.activeElement);
    draw();
    if (keepFocus) focus($(refocus, menu));
  }
  function select(row, finish) {
    if (!row) return;
    const patch = row.model ? { model: row.model.id || null } : {};
    if (row.effort) patch.effort = row.effort;
    return pick(row.agent, patch, finish);
  }
  input.oninput = list;
  menu.onmousedown = e => { if (e.target.closest('button')) e.preventDefault(); };
  menu.onmousemove = e => {
    const row = e.target.closest('[data-row]');
    if (row && +row.dataset.row !== index) highlight(+row.dataset.row, false);
  };
  menu.onclick = e => {
    const button = e.target.closest('button:enabled');
    if (!button) return;
    const data = button.dataset;
    if ('clear' in data) { input.value = ''; list(); return focus(input); }
    if ('cancel' in data) return pick(active);
    if (data.agent) return pick(data.agent, {}, false, document.activeElement === button ? '[role=tab][aria-selected=true]' : 'input');
    if ('row' in data) return select(rows[+data.row], false);
    if ('level' in data) return pick(pane, { effort: data.level || null }, false, '[aria-checked=true]');
    if ('launch' in data) return pick(pane, {}, true);
  };
  menu.onkeydown = e => {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.ctrlKey || e.metaKey || e.altKey) return;
    const key = e.key, el = e.target, step = key === 'ArrowDown' ? 1 : key === 'ArrowUp' ? -1 : 0;
    if (key === 'Escape') close(true);
    else if (el === input && step) highlight(clamp(index + step, rows.length - 1));
    else if (el === input && key === 'Enter') select(rows[index], true);
    else if (el === input && key === 'Tab' && e.shiftKey && !(launch && input.value.trim())) focus($('[role=tab][aria-selected=true]', body));
    else if (el === input && key === 'Tab' && !e.shiftKey) {
      const next = $(launch ? '[aria-checked=true]' : '[role=slider]:not([aria-disabled])', body) || $('[data-launch]:enabled,[data-cancel]', body);
      if (next && next.getClientRects().length) focus(next);
      else return;
    } else if (key === 'Tab' && e.shiftKey && el.matches('[role=slider],[role=radio]')) focus(input);
    else if (el.matches('[role=tab]') && (key === 'ArrowRight' || (key === 'Tab' && !e.shiftKey))) focus(input);
    else if (el.matches('[role=tab],[role=radio]') && (step || key === 'Home' || key === 'End')) {
      const items = $$('button:enabled', el.parentElement);
      const i = key === 'Home' ? 0 : key === 'End' ? items.length - 1 : (items.indexOf(el) + step + items.length) % items.length;
      if (el.matches('[role=radio]')) items[i].click();
      else focus(items[i]);
    } else if (el !== input && key.length === 1 && key !== ' ') {
      focus(input); input.value += key; list();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };
  menu.ontoggle = e => {
    if (e.newState === 'closed') close(changed && document.activeElement === document.body);
  };
  // A second press dismisses the popover instead of bubbling back to the
  // shell's delegated handler and opening another one on the same click.
  trigger.addEventListener('click', e => {
    e.stopPropagation();
    close(true);
  }, { signal: life.signal });
  menu.showPopover();
  trigger.setAttribute('aria-expanded', 'true');
  draw();
  focus(input);
  window.addEventListener('resize', place, { signal: life.signal });
  if (!store.botId && store.agents.includes('gemini')) {
    moduleApi('GET', '/api/wb/acp/agents').catch(() => ({ agents: [] })).then(({ agents }) => {
      if (closed) return;
      const gemini = agents.find(a => a.id === 'gemini');
      if (gemini?.available) ready.add('gemini');
      else acpStatus = gemini?.reason === 'not_installed' ? '未安装' : '不可用';
      if (gemini?.available && (pane === 'gemini' || !ready.has(pane))) { pane = 'gemini'; draw(); }
      else {
        const tab = $('[data-agent=gemini]', body);
        tab.disabled = !gemini?.available;
        tab.title = tabTitle('gemini');
        tab.setAttribute('aria-label', tab.title);
        if (input.value) list();
      }
    });
  }
  return close;
}

export function openSessionPicker(trigger, store, options) {
  return dropdown(trigger, store, options);
}

export function openAgentLaunch(trigger, store, create, onError, initial = '') {
  return dropdown(trigger, store, { launch: true, initial, async start(agent, options) {
    try {
      const created = await create({ agent });
      if (created?.id && (options.model || options.effort)) await post('options', { id: created.id, ...options });
    } catch (error) { onError(error); }
  } });
}
