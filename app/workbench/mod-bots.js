import { esc, ic, safeURL } from './ui.js';
import { createTranscript, turnHTML } from './transcript.js';
import { createComposer } from './composer.js';

const base = '/api/wb/bots/';
const day = n => '周' + '一二三四五六日'[n - 1];
const freq = p => (p.frequency === 'daily' ? '每天' : `每${day(p.weekday)}`) + ' ' + p.time;
const status = { missed: '漏跑', rejected: '已退回', adopted: '已采纳', delivered: '完成' };
export const stamp = value => {
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? new Date(ms + 28800000).toISOString().slice(5, 16).replace('T', ' ') : '';
};
const planTitle = b => b.name.replace(' Bot', '计划');
const action = (key, label, cls = '') => `<button type="button" class="${cls}" data-action="${key}">${label}</button>`;
const refreshList = () => document.querySelector('#plannedBots')?.dispatchEvent(new Event('refresh'));

// Only the fixed geometry vocabulary of local bloub avatars. Never inject a file as HTML.
let serial = 0;
function makeAvatar(files) {
  const shapes = {};
  for (const [id, xml] of Object.entries(files)) {
    if (/<!|<\?/.test(xml)) continue;
    const svg = new DOMParser().parseFromString(xml, 'image/svg+xml').documentElement;
    const nodes = [svg, ...svg.querySelectorAll('*')];
    if (svg.tagName !== 'svg' || nodes.some(n => !['svg','defs','g','path','mask','rect'].includes(n.tagName) ||
        n.namespaceURI !== 'http://www.w3.org/2000/svg' || [...n.attributes].some(({ name, value }) =>
          !/^(xmlns|viewBox|data-bot-shape|data-part|x|y|width|height|d|maskUnits|transform|opacity|stroke-width|stroke-linecap|class|id|mask|fill|stroke)$/.test(name) ||
          (name === 'id' && !/^bzm-\w+$/.test(value)) || (name === 'mask' && !/^url\(#bzm-\w+\)$/.test(value)) ||
          (name === 'class' && !/^(bz-shades|shade-(slide|bridge|lens|glint))$/.test(value)) || (['fill','stroke'].includes(name) && !/^(#[\da-f]+|none|white|black)$/i.test(value))))) continue;
    shapes[id] = new XMLSerializer().serializeToString(svg);
  }
  return (id, mark = '') => {
    const suffix = ++serial;
    const shape = shapes[id]?.replace(/bzm-\w+/g, key => `${key}-${suffix}`);
    return `<span class="avatar" aria-hidden="true" data-avatar="${id}">${shape || `<span class="botLetter">${id === 'topic' ? '选' : '复'}</span>`}${mark}</span>`;
  };
}

// A preview can end halfway through a link or span. Keep the label, never the URL.
export function plainPreview(text = '') {
  return text.replace(/^[ \t]*(?:#{1,6}|[-+*]|\d{1,9}[.)])[ \t]+/gm, '')
    .replace(/!?\[([^\[\]\n]+)\]\((?:[^()\n]|\([^()\n]*\))*(?:\)|$)/gm, '$1')
    .replace(/(\*\*|(?<![\p{L}\p{N}_])__)(?=\S)([^\n]+?)(?:\1|$)/gmu, '$2')
    .replace(/`([^`\n]+)(?:`|$)/gm, '$1')
    .replace(/\s+/g, ' ').trim();
}

// Compare periods, not message positions: a missed run or a late makeup isn't a newer set of candidates.
function latestCandidates(deliveries) {
  let latest;
  for (const d of deliveries) {
    if ((d.items?.length ?? d.count) && (!latest || d.period > latest.period)) latest = d;
  }
  return latest;
}
export function cardStates(messages) {
  const latest = latestCandidates(messages.filter(m => m.delivery).map(m => m.delivery));
  const states = new Map();
  for (const { id, delivery, proposal } of messages) {
    if (delivery) {
      const done = delivery.status === 'rejected' || delivery.status === 'adopted' || delivery.period < latest?.period;
      states.set(id, done ? 'shelved' : 'pending');
    } else if (proposal) {
      states.set(id, proposal.state === 'pending' ? 'pending' : 'shelved');
    }
  }
  return states;
}

export function rowText(name, preview, badge, at, unread) {
  return `<span class="botCopy"><span class="botHeading"><strong class="cut">${name}</strong>
    ${unread ? '<span class="botUnread" aria-label="未读"></span>' : ''}<time>${at ? stamp(at).slice(-5) : ''}</time></span>
    <span class="botExcerpt"><span class="botPreview cut">${esc(plainPreview(preview || ''))}</span>
    ${badge ? `<span class="botBadge" data-testid="bot-badge">${badge}</span>` : ''}</span></span>`;
}
function row(bot, avatar, active, summary = {}) {
  const last = bot.history[0], missed = bot.history.find(d => d.status === 'missed');
  const current = latestCandidates(bot.history);
  const n = current?.status === 'delivered' ? current.count : 0;
  const badge = last?.status === 'missed' ? '漏跑' : n ? `待处理 ${n}` : missed ? '漏跑' : '';
  const mark = badge ? `<span class="botMark">${ic('shieldCheck', 12)}</span>` : '';
  return `<button type="button" class="botRow${active ? ' active' : ''}" data-testid="bot-row" data-id="${bot.botId}">
    ${avatar(bot.botId, mark)}${rowText(bot.name, summary.preview || last?.preview || freq(bot.plan), badge,
      summary.at || last?.createdAt, summary.unread)}</button>`;
}
export async function mountList(el, ctx, open) {
  const avatar = makeAvatar(await ctx.api('GET', base + 'avatars'));
  let stopped = false, seq = 0, signature;
  async function refresh() {
    const rev = ++seq;
    const { bots, summaries } = await ctx.api('GET', base + 'list');
    if (stopped || rev !== seq) return;
    const next = JSON.stringify([bots, summaries, el.dataset.active]);
    if (next === signature) return;
    signature = next;
    ctx.patrolSummary?.(summaries?.patrol);
    el.innerHTML = bots.map(b => row(b, avatar, b.botId === el.dataset.active, summaries?.[b.botId])).join('');
  }
  await refresh();
  el.classList.add('wbBotRows');
  el.onclick = e => { const id = e.target.closest('.botRow')?.dataset.id; if (id) open(id); };
  const sync = () => refresh().catch(e => ctx.toast(e.message));
  el.addEventListener('refresh', sync);
  const timer = setInterval(() => { if (!document.hidden) sync(); }, 5000);
  return () => { stopped = true; clearInterval(timer); el.onclick = null; el.removeEventListener('refresh', sync); };
}

function routine(b) {
  const last = b.history[0];
  return `<article class="routine" data-testid="routine-card"><header class="row">
    <span class="routineIcon">${ic('calendar')}</span><div class="grow"><small>${b.plan.paused ? '已暂停' : '运行中'}</small>
    <h3>${planTitle(b)} · ${freq(b.plan)}</h3></div>
    ${action('pause', b.plan.paused ? '继续' : '暂停')}${action('plan', '打开 ' + ic('right', 14))}</header>
    <div class="row muted times">
    ${last ? `<span data-testid="routine-last">上次 ${stamp(last.createdAt)} ${status[last.status]}</span>` : ''}
    ${b.nextAt ? `<span data-testid="routine-next">下次 ${b.nextAt}</span>` : ''}</div></article>`;
}
function settings(b, avatar) {
  const p = b.plan;
  return `<aside class="botSettings col"><div class="row pageTitle">计划${action('close', ic('x'), 'icon end')}</div>
    <form class="settingsBody scroll" data-form="plan">${avatar(b.botId)}
    <label class="col">北京时间<span class="row schedule">
      <select name="frequency" aria-label="频率"><option value="daily">每天</option><option value="weekly" ${p.frequency === 'weekly' ? 'selected' : ''}>每周</option></select>
      <select name="weekday" aria-label="星期" ${p.frequency === 'daily' ? 'hidden' : ''}>${Array.from({ length: 7 }, (_, i) => `<option value="${i + 1}" ${p.weekday === i + 1 ? 'selected' : ''}>${day(i + 1)}</option>`).join('')}</select>
      <input aria-label="时间" type="time" required name="time" value="${p.time}"></span></label>
    <label class="col">范围<textarea class="field" required name="scope" maxlength="2000">${esc(p.scope)}</textarea></label>
    <button class="pillButton end">保存计划</button>
    <div class="col runHistory">${b.history.slice(0, 10).map(h => `<button type="button" class="history" data-period="${h.period}">${h.period} · ${status[h.status]} ${ic('right', 14)}</button>`).join('')}</div>
    </form></aside>`;
}
function metadata(d) {
  return `<div class="deliveryMeta" data-testid="delivery-meta"><span>范围：${esc(d.scope)}</span>
    ${d.sources.map((s, i) => {
      const label = esc(s.title || s.url || s.path || '来源');
      const source = safeURL(s.url) ? `<button class="source" data-source="${i}">${label}${ic('externalLink', 12)}</button>` : `<span title="${esc(s.path || '')}">${label}</span>`;
      return `<span>${source} · 采集 ${stamp(s.collectedAt)}</span>`;
    }).join('')}
    ${d.gaps.length ? `<span>缺口：${esc(d.gaps.join('；'))}</span>` : ''}</div>`;
}
function candidate(d, item, projects, thumbs, state) {
  const picked = d.adopted?.itemId === item.id, done = d.status === 'adopted', returned = d.status === 'rejected';
  const project = projects.find(p => p.id === d.adopted?.projectId);
  const verdict = picked ? '已采纳' + (project ? ' → ' + esc(project.name) : '') : done ? '未采纳' : returned ? '已退回' : state === 'pending' ? '待处理' : '';
  const assets = item.assets.map(a => {
    const thumb = thumbs.get(a.ref);
    return `<span class="row">${thumb ? `<img class="zoom" data-resource="${esc(thumb)}" alt="">` : ''}${esc(a.title || a.ref)}</span>`;
  }).join('');
  return `<article data-testid="delivery" data-state="${state}" class="delivery" data-item="${esc(item.id)}">
    <header class="row"><h3 class="grow">${esc(item.title)}</h3>${verdict ? `<span class="verdict${picked ? ' adopted' : ''}">${verdict}</span>` : ''}</header>
    <dl class="facts"><dt>证据</dt><dd>${esc(item.evidence)}</dd><dt>素材</dt><dd>${assets || '—'}</dd><dt>待补</dt><dd>${esc(item.missing || '无')}</dd></dl>
    <div class="row approvalButtons">${done || returned ? '' : action('return', '退回')}${action('ask', '追问')}${done ? '' : action('adopt', '采纳', 'mainAction')}</div></article>`;
}
function result(b, d, projects, avatar, thumbs, state) {
  const missed = d.status === 'missed', report = d.report;
  const reason = d.feedback.filter(f => f.kind === 'reject').at(-1);
  return `<section data-testid="bot-run" data-issue="${d.period}"><div class="marker row">${missed || d.error ? '' : `<span class="ok">${ic('check',14)}</span>`}
    ${d.error ? '交付失败' : status[d.status]} · ${avatar(b.botId)}${planTitle(b)} · ${d.period} · ${stamp(d.createdAt).slice(-5)}</div>
    ${missed ? action('makeup', '补跑', 'pillButton') : `
    ${d.error ? `<div class="turnNotice">${esc(d.error)} ${!d.items.length && d.status === 'delivered' ? action('retry', '重试') : ''}</div>` : ''}
    ${metadata(d)}
    ${report?.summary ? `<div class="bubble">${esc(report.summary)}</div>` : ''}
    ${report ? `<details class="bubble report"><summary>${ic('file')} ${esc(report.hypothesis || '复盘报告')}</summary>${esc(report.markdown || [report.why, report.dropShot, report.nextChange].filter(Boolean).join('\n'))}</details>` : ''}
    ${reason ? `<div class="bubble own">退回原因：${esc(reason.text)}</div>` : ''}
    ${d.items.map(item => candidate(d, item, projects, thumbs, state)).join('')}
    ${!d.items.length ? `<div class="approvalButtons row">${d.status === 'delivered' ? action('return', '退回') : ''}${action('ask', '追问')}</div>` : ''}`}</section>`;
}
function proposal(m, cardState) {
  const { before, after, state } = m.proposal;
  const value = p => `${freq(p)}${p.paused ? ' · 暂停' : ''}${before.scope === after.scope ? '' : ` · ${esc(p.scope)}`}`;
  return `<article class="delivery" data-testid="plan-change" data-state="${cardState}"><h3>改计划？</h3>
    <div>${value(before)} → ${value(after)}</div><div class="row approvalButtons">
    ${state === 'pending' ? action('decline', '取消') + action('confirm', '确认', 'mainAction') : state === 'confirmed' ? '已确认' : '已取消'}</div></article>`;
}

// Both kinds of Bot use the same authenticated stream. The patrol dashboard and
// schedule live above the transcript, so updates never replace a focused input.
export function mountConversation(view, ctx, id, options = {}) {
  const life = new AbortController(), { signal } = life;
  const find = selector => view.querySelector(selector);
  const feed = find('.botFeed'), intro = find('.botLane'), sid = `bot-${id}`;
  const post = (kind, fields = {}) => ctx.api('POST', base + kind, { ...fields, botId: id });
  const session = { id: sid, botId: id, botName: options.name, messages: [], queue: [] };
  let reference, seen, revision = 0, cardVersion = 0, retry, first = true, states = new Map();
  feed.parentElement.dataset.pane = sid;
  feed.parentElement.classList.add('chat');
  feed.classList.add('timeline');
  feed.insertAdjacentHTML('afterend', '<div class="botFailure row" hidden></div><div class="botReference" hidden></div><div class="dock"></div>');
  const dock = find('.dock'), error = find('.botFailure');
  const store = { botId: id, drafts: {}, get choices() { return ctx.botChoices?.(); },
    get agents() { return (ctx.botAgents?.() || []).filter(a => a !== 'gemini'); } };
  const composer = createComposer({ signal, store, session: key => key === sid && session, say: ctx.toast,
    async post(kind, body) {
      if (kind === 'send') {
        const quoted = reference;
        await post('send', { ...body, ...quoted });
        if (signal.aborted) return;
        if (quoted && quoted === reference) quote(null, null, false);
        feed.scrollTop = feed.scrollHeight;
        return;
      }
      const result = await post(({ stop: 'cancel', 'queue-remove': 'dequeue' })[kind] || kind, body);
      if (kind === 'agent' && !signal.aborted) {
        // The POST can finish before the corresponding stream snapshot.
        if (session.agent !== body.agent) await reload();
      }
      return result;
    } });
  function run(fn) {
    error.hidden = true;
    Promise.resolve().then(fn).catch(e => {
      if (signal.aborted) return;
      retry = fn; error.hidden = false;
      error.innerHTML = `<strong>操作失败</strong><span class="cut">${esc(e.message.split(/\r?\n/, 1)[0])}</span><button data-chat="retry">重试</button>`;
    });
  }
  const transcript = createTranscript({ viewId: sid, session: () => session, store: { quotas: [] }, say: ctx.toast,
    renderCard(row, m, live) {
      if (!m.delivery && !m.proposal && !m.error) return false;
      const state = states.get(m.id);
      const key = JSON.stringify([m.id, state, m.delivery?.status, m.proposal?.state, m.error, m.delivery && cardVersion]);
      if (key !== row.cardKey) {
        row.cardKey = key;
        row.node.innerHTML = m.delivery ? options.delivery(m.delivery, state) : turnHTML(m, live, true, [], true) + (m.proposal ? proposal(m, state) : '');
      }
      return true;
    } });
  transcript.mount(feed, sid);
  feed.prepend(intro);
  function markSeen() {
    if (!session.unread || seen === session.unread || document.hidden || !view.isConnected || !feed.clientHeight ||
        feed.scrollHeight - feed.scrollTop - feed.clientHeight > 48) return;
    seen = session.unread;
    post('seen', { messageId: seen }).then(refreshList, () => { seen = null; });
  }
  function update(next) {
    ++revision;
    Object.assign(session, next);
    states = cardStates(session.messages);
    if (first) {
      store.drafts[sid] = { text: next.draft, files: next.draftFiles };
      composer.mount(dock, sid);
      find('.prompt').maxLength = 4000;
    } else composer.update(session);
    transcript.update(session);
    if (first && session.unread) {
      const i = session.messages.findIndex(m => m.id === session.unread);
      feed.querySelector(`[data-msg="${i}"]`)?.insertAdjacentHTML('beforebegin', '<div class="unread row" data-testid="unread-divider">新</div>');
    }
    first = false; markSeen();
    if (options.sync) run(async () => {
      if (await options.sync(next) && !signal.aborted) { cardVersion++; transcript.update(session); }
    });
  }
  async function reload() {
    const rev = ++revision;
    const next = await ctx.api('GET', `${base}thread?botId=${id}`);
    if (!signal.aborted && rev === revision) update(next);
  }
  // The shell owns the signed EventSource and reconnects it for all panes.
  document.addEventListener('wb-bot', ({ detail }) => {
    if (!detail.botId) return run(reload);
    if (detail.botId !== id) return;
    if (detail.session) update(detail.session);
    else transcript.delta(sid, detail.event);
  }, { signal });
  function quote(d, item, focus = true) {
    reference = d && { period: d.period, itemId: item?.id };
    const box = find('.botReference'); box.hidden = !d;
    box.innerHTML = d ? `<button data-chat="clear" class="cut">${d.period} · ${esc(item?.title || '追问')} ${ic('x', 12)}</button>` : '';
    if (focus) composer.focus(sid, { restore: true });
  }
  async function composerClick(op, button) {
    await composer.click(op, button);
    if (op !== 'agents' || signal.aborted) return;
    const menu = document.querySelector('[data-testid=agent-menu]');
    menu?.querySelector('[data-agent=gemini]')?.remove();
    for (const row of menu?.querySelectorAll('[data-agent]:disabled') || []) {
      row.insertAdjacentHTML('beforeend', '<small class="agentReason">未安装</small>');
    }
  }
  view.addEventListener('click', e => {
    const button = e.target.closest('button');
    if (!button) return;
    const { chat, do: op, action: key } = button.dataset;
    const i = Number(button.closest('[data-msg]')?.dataset.msg), m = session.messages[i];
    if (chat === 'retry') run(retry);
    else if (chat === 'clear') quote(null);
    else if (op && dock.contains(button)) {
      e.stopPropagation();
      run(() => composerClick(op, button));
    } else if (op && feed.contains(button) && !intro.contains(button)) {
      e.stopPropagation();
      if (op === 'retry') {
        const user = session.messages[i - 1];
        run(() => post('send', { text: user.text, files: user.files, period: user.period, itemId: user.itemId }));
      } else if (op !== 'file') run(() => transcript.click(op, button));
    } else if (key === 'ask') quote(m.delivery, m.delivery.items.find(x => x.id === button.closest('[data-item]')?.dataset.item));
    else if (key === 'confirm' || key === 'decline') run(() => post('decision', { messageId: m.id, confirm: key === 'confirm' }));
    else if (options.click && button.matches('[data-action],[data-period],[data-project],[data-source]')) run(() => options.click(button, m?.delivery));
  }, { signal });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || e.isComposing || e.repeat || e.defaultPrevented || document.querySelector('dialog[open], :popover-open')) return;
    const panel = find('.projectPicker,.returnForm,.botSettings');
    if (panel) panel.remove();
    else if (session.running) run(() => post('cancel'));
    else if (reference) quote(null);
  }, { signal });
  feed.addEventListener('scroll', markSeen, { passive: true, signal });
  document.addEventListener('visibilitychange', markSeen, { signal });
  run(reload);
  return { session, run, dispose() {
    life.abort();
    composer.unmount(sid);
    transcript.unmount(sid);
    delete feed.parentElement.dataset.pane;
  } };
}

export function adoptCandidate(button, delivery, projects, post, insert) {
  if (delivery.botId === 'topic') {
    return post('adopt', { period: delivery.period, itemId: button.closest('[data-item]').dataset.item });
  }
  insert(button, `<div class="projectPicker" data-toggle="adopt" data-testid="project-picker">${projects.map(p => `<button class="option" data-project="${esc(p.id)}" data-testid="project-option">${ic('folder',14)}${esc(p.name)}</button>`).join('') || '无可用项目'}</div>`);
}

export async function mount(el, ctx) {
  const id = ctx.botId || 'topic', list = ctx.botList;
  const api = (method, path, data) => ctx.api(method, base + path, data);
  const avatar = makeAvatar(await api('GET', 'avatars'));
  const host = document.createElement('div'); host.className = 'wbBots grow'; el.replaceChildren(host);
  const find = selector => host.querySelector(selector);
  const thumbs = new Map();
  let bot, projects, chat, signature, disposed = false;
  async function load() {
    const data = await api('GET', 'list');
    if (disposed) return;
    bot = data.bots.find(b => b.botId === id); projects = data.projects;
    if (chat) find('.botLane').innerHTML = top();
    refreshList();
  }
  const top = () => routine(bot) + (id === 'retro' && ctx.openReport ? action('reports', `${ic('file', 14)}复盘报告`, 'fileLink') : '');
  await load();
  if (list && el.isConnected) { list.dataset.active = id; refreshList(); }
  host.innerHTML = `<section class="botView" data-testid="bot-view"><div class="col grow">
    <header class="row botHead">${action('plan', `${avatar(id)}${bot.name}`)}</header>
    <div class="botFeed scroll grow"><div class="botLane">${top()}</div></div></div></section>`;
  async function sync(next) {
    const cards = next.messages.filter(m => m.delivery || m.proposal);
    const key = JSON.stringify(cards.map(m => [m.id, m.delivery?.status, m.proposal?.state]));
    if (signature === key) return;
    signature = key;
    await load();
    if (cards.some(m => m.delivery?.items.some(i => i.assets.some(a => !thumbs.has(a.ref))))) {
      try {
        const { assets } = await ctx.api('GET', '/api/wb/assets/list');
        if (disposed || signature !== key) return false;
        const previous = thumbs.size;
        for (const a of assets) if (a.thumbnail) thumbs.set(a.id, a.thumbnail);
        return thumbs.size !== previous;
      } catch { /* Asset name and author are also stored in the delivery. */ }
    }
  }
  async function post(kind, fields) {
    await api('POST', kind, { botId: id, ...fields });
    if (disposed) return;
    find('.projectPicker,.returnForm,.botSettings')?.remove();
    await load();
  }
  function insert(button, html) {
    const previous = find('.projectPicker, .returnForm');
    const same = previous?.parentNode === button.parentNode.parentNode && previous?.dataset.toggle === button.dataset.action;
    previous?.remove();
    if (same) return;
    button.parentNode.insertAdjacentHTML('afterend', html);
    const panel = button.parentNode.nextElementSibling;
    panel.scrollIntoView({ block: 'nearest' });
    panel.querySelector('textarea,button')?.focus({ preventScroll: true });
  }
  function click(button, d) {
    const { action: key, period, source, project } = button.dataset;
    if (period) {
      find('.botSettings')?.remove();
      const issue = `[data-issue="${period}"]`;
      if (!find(issue)) find('[data-do="earlier"]')?.click();
      find(issue)?.scrollIntoView({ block: 'start' }); return;
    }
    if (source !== undefined) return ctx.openExternal(safeURL(d.sources[source].url));
    if (project) return post('adopt', { period: d.period, itemId: button.closest('[data-item]').dataset.item, projectId: project });
    if (key === 'reports') return ctx.openReport(chat.session.messages.findLast(m => m.delivery)?.delivery.sources[0]?.url);
    if (key === 'pause') return post('plan', { paused: !bot.plan.paused });
    if (key === 'makeup' || key === 'retry') return post(key, { period: d.period });
    if (key === 'plan' || key === 'close') {
      const panel = find('.botSettings');
      if (panel) return panel.remove();
      find('.botView').insertAdjacentHTML('beforeend', settings(bot, avatar));
      find('[data-action="close"]').setAttribute('aria-label', '关闭设置');
    }
    if (key === 'return') insert(button, `<form class="returnForm" data-toggle="return" data-form="reject">
      <textarea name="text" aria-label="退回原因" class="field" required maxlength="4000"></textarea><button>确认退回</button></form>`);
    if (key === 'adopt') return adoptCandidate(button, d, projects, post, insert);
  }
  host.onchange = e => {
    if (e.target.name === 'frequency') find('[name="weekday"]').hidden = e.target.value === 'daily';
  };
  host.onsubmit = e => {
    e.preventDefault();
    const fields = Object.fromEntries(new FormData(e.target));
    if (fields.weekday) fields.weekday = Number(fields.weekday);
    if (e.target.dataset.form === 'reject') fields.period = e.target.closest('[data-issue]').dataset.issue;
    chat.run(() => post(e.target.dataset.form, fields));
  };
  chat = mountConversation(find('.botView'), ctx, id, { name: bot.name, click, sync, delivery: (d, state) => result(bot, d, projects, avatar, thumbs, state) });
  return () => {
    disposed = true; chat.dispose(); host.remove();
    if (list?.dataset.active === id) { delete list.dataset.active; refreshList(); }
  };
}
