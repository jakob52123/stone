import { $, $$, api, blank, esc, ic, readError, safeURL, say, skeleton, test } from './ui.js';
import { shortError } from './auth.js';
import { mountConversation, rowText } from './mod-bots.js';
import { attentionTitle, leavePublish, mountPublish, stateLabel, time } from '/app.js';

const title = '运营 Bot';
export function bot(ctx) {
  let chat, summary, view,
    comments,
    form = false,
    seq = 0,
    editing = new Map(),
    processing = false,
    signature = '',
    err = '',
    unreadSince = 0;
  const latestRun = () => Date.parse(view?.summary.tick.lastRunAt) || 0;
  function markSeen() {
    const l = ctx.layout(), at = latestRun();
    if (!l.bot || form || document.hidden || at <= l.ui.botSeenAt) return;
    l.ui.botSeenAt = at;
    ctx.saveLayout();
    row();
  }
  const count = () => (view?.attention.length || 0) + (comments?.pending.length || 0) + ready().length;
  const ready =
    () => [...new Map((view?.upcoming || []).filter((x) => x.ready).map((x) => [x.jobId, x])).values()];
  const avatar = () =>
    ctx.store.avatarLayers
      ? '<img class="botImage" data-resource="/wb/bot-yunying-body.svg" alt=""><img class="botImage shades" data-resource="/wb/bot-yunying-shades.svg" alt="">'
      : ctx.store.avatar
      ? '<img class="botImage" alt="" data-resource="/wb/bot-yunying.svg">'
      : '<span class="botLetter">运</span>';
  function row() {
    const n = count(),
      latest = latestRun(),
      unread = !n && latest > ctx.layout().ui.botSeenAt;
    const badge = n ? `待处理 ${n}` : '';
    const preview = err ? '读取失败' : (view?.attention[0] ? attentionTitle(view.attention[0]) :
      comments?.pending[0]?.postTitle || ready()[0]?.title || view?.recent[0]?.title);
    $('#patrolBot').innerHTML = `<button ${test('bot-row')} class="botRow ${
      ctx.layout().bot ? 'active' : ''
    }" data-do="bot"><span class="avatar">${avatar()}${
      n
        ? `<span class="botMark">${ic('shieldCheck', 12)}</span>`
        : unread
        ? '<span class="botMark number">1</span>'
        : ''
    }</span>${rowText(title, summary?.preview || preview, badge, summary?.at || latest, summary?.unread)}</button>`;
  }
  const button = (label, act, i = '', main = false) =>
    `<button data-bot-action="${act}" data-index="${i}" ${
      main ? 'class="mainAction"' : ''
    }>${label}</button>`;
  function card(title, sub, content, actions, pending = true) {
    return `<article class="delivery" ${pending ? `${test('delivery')} data-state="pending"` : test('recent-work')}><header class="row"><div class="grow"><h3>${esc(title || '未命名作品')}</h3>${
      sub ? `<p>${esc(sub)}</p>` : ''
    }</div>${
      pending ? '<span class="verdict">待处理</span>' : ''
    }</header>${content}${actions ? `<div class="approvalButtons row">${actions}</div>` : ''}</article>`;
  }
  // OpenBot RoutineScheduleCard / ChatActionMarker, shared with mod-bots.js.
  // The service heartbeat drives the patrol cards independently of the chat.
  function patrol() {
    if (!view) return '';
    const tick = view.summary.tick, at = latestRun();
    const state = { running: '在线', stopped: '离线' }[tick.state] || '未知';
    const result = tick.lastOk == null ? '' : tick.lastOk ? `<span class="ok">${ic('check', 14)}</span>完成 · ` : `${ic('triangleAlert', 14)}失败 · `;
    return `<article class="routine" data-testid="routine-card"><header class="row">
      <span class="routineIcon">${ic('calendar')}</span><div class="grow"><small>${state}${view.summary.pausedAll ? ' · 发布暂停' : ''}</small><h3>巡检计划</h3></div>
      <button class="pillButton" data-bot-action="new">新建发布</button>
      <button data-do="settings" title="设置 ⌘,">设置${ic('right', 14)}</button></header></article>
      ${at > unreadSince ? '<div class="unread row" data-testid="unread-divider">新</div>' : ''}
      ${at ? `<div class="marker row" data-testid="bot-run">${result}${title} · <time data-testid="routine-last">${time(tick.lastRunAt)}</time></div>` : ''}
      ${view.accounts.length ? `<details class="activity patrolChecks"><summary>账号 ${view.accounts.length}${ic('right', 14)}</summary>
        ${view.accounts.map(a => `<button class="row" data-bot-action="accounts" data-platform="${esc(a.platform)}">${esc(a.name)}<span class="end">${a.status === '正常' ? '' : esc(stateLabel(a.status))}</span>${ic('right', 14)}</button>`).join('')}</details>` : ''}`;
  }
  const key = (c) => JSON.stringify([c.platform, c.postId, c.commentId]);
  function render() {
    if (form || !ctx.layout().bot) return;
    const other = $('#other'), old = $('.botFeed', other)?.scrollTop || 0;
    const checksOpen = $('.patrolChecks', other)?.open;
    const cards = [];
    if (view) {
      view.attention.forEach((a, i) => {
        const account = !a.jobId && ['external', 'login'].includes(a.action);
        cards.push(
          card(
            attentionTitle(a),
            a.jobId ? shortError(a.detail, '待核对') : '',
            '',
            account
              ? button('查看账号', 'accounts', i, true)
              : button(a.jobId ? '核对' : '重新检查', 'attention', i, true),
          ),
        );
      });
      ready().forEach((x, i) =>
        cards.push(card(x.title, '已预填', '', button('核对', 'review', i, true)))
      );
      comments.pending.forEach((c, i) => {
        const disabled = view.summary.pausedAll ||
          !view.accounts.find((x) => x.platform === c.platform)?.available;
        cards.push(
          card(
            c.author || '未署名',
            `${view.accounts.find((a) => a.platform === c.platform)?.name || c.platform} · ${
              c.postTitle || '未命名作品'
            }`,
            `<blockquote>${
              esc(c.text)
            }</blockquote><label>回复<textarea class="field" data-comment="${i}">${
              esc(editing.get(key(c)) ?? c.reply ?? '')
            }</textarea></label>`,
            button('不回', 'skip', i) +
              button('发送', 'reply', i, true).replace(
                '<button',
                disabled ? '<button disabled' : '<button',
              ),
          ),
        );
      });
      view.recent.forEach((x, i) =>
        cards.push(
          card(
            x.title,
            `${x.name} · ${stateLabel(x.state)} · ${time(x.at)}`,
            '',
            safeURL(x.url) ? button('打开作品', 'recent', i) : '',
            false,
          ),
        )
      );
    }
    if (!chat) {
      other.innerHTML = `<section class="botView patrol" ${test('bot-view')}><div class="col grow">
        <header class="botHead row"><button data-do="settings"><span class="avatar smallAvatar">${avatar()}</span>${title}</button></header>
        <div class="botFeed scroll grow"><div class="botLane"></div></div></div></section>`;
      chat = mountConversation($('.patrol', other), ctx.moduleCtx, 'patrol', { name: title });
    }
    $('.botLane', other).innerHTML = patrol() + (err ? '<div class="patrolError"></div>' : cards.join('') ||
      (view ? blank({ icon: 'shieldCheck', title: '暂无待办' }) : skeleton()));
    if (err) readError($('.patrolError', other), '读取失败', err, () => refresh(true));
    if (checksOpen && $('.patrolChecks', other)) $('.patrolChecks', other).open = true;
    $('.botFeed', other).scrollTop = old;
    if (!err) markSeen();
    for (const box of $$('[data-comment]', other)) {
      box.oninput = () => editing.set(key(comments.pending[+box.dataset.comment]), box.value);
    }
  }
  async function refresh(force = false) {
    const rev = ++seq;
    try {
      const [v, c] = await Promise.all([api('view').then(value => {
        // Account alerts must survive an unreadable comment ledger.
        if (rev === seq) ctx.moduleCtx.accountIndicator(value.accounts);
        return value;
      }), api('comments')]);
      if (rev !== seq) return;
      const sig = JSON.stringify([
        v.attention,
        v.upcoming,
        v.recent,
        v.accounts,
        v.summary.tick,
        v.summary.pausedAll,
        c.pending,
      ]);
      const changed = force || err || sig !== signature;
      view = v;
      comments = c;
      err = '';
      signature = sig;
      row();
      if (changed) render();
    } catch (e) {
      if (rev === seq) {
        err = e;
        row();
        render();
      }
    }
  }
  function external(raw) {
    const u = safeURL(raw);
    if (view.demo) return;
    if (!u) throw Error('链接无效');
    const shell = window.webkit?.messageHandlers?.autopub;
    if (shell) shell.postMessage({ cmd: 'openExternal', url: u });
    else window.open(u, '_blank', 'noopener,noreferrer');
  }
  async function task(data) {
    const { id } = await api('action', data);
    for (;;) {
      const t = await api('tasks/' + id);
      if (t.status === 'done') return;
      if (t.status === 'failed') throw Error(t.error);
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  function leave() {
    chat?.dispose(); chat = null;
    if (form) {
      leavePublish();
      form = false;
    }
  }
  async function openForm(job) {
    if (form) return;
    leave();
    form = true;
    const host = $('#other');
    host.innerHTML =
      '<section class="botView publishForm"><div class="col grow"><header class="botHead row"><h1></h1><div id="tools" class="end"></div></header><div class="botFeed scroll grow"><div class="botLane"><p id="notice" role="status" hidden></p><div id="content"></div></div></div></div></section>';
    try {
      await mountPublish(host, () => {
        form = false;
        return refresh(true);
      }, job);
    } catch (e) {
      leave();
      render();
      throw e;
    }
  }
  async function action(el) {
    if (processing) return;
    const act = el.dataset.botAction, i = +el.dataset.index;
    if (act === 'new') return openForm();
    if (act === 'review') return openForm(ready()[i].jobId);
    if (act === 'recent') return external(view.recent[i].url);
    const a = view.attention[i];
    if (act === 'accounts') return ctx.openSection('accounts', true, el.dataset.platform || a.platform);
    if (act === 'attention' && a.action === 'work') return external(a.url);
    if (act === 'attention' && a.action === 'refresh') return refresh(true);
    const c = comments.pending[i];
    let data;
    if (act === 'reply' || act === 'skip') {
      data = { action: act, platform: c.platform, post: String(c.postId), comment: String(c.commentId) };
      if (act === 'reply') {
        data.text = editing.get(key(c)) ?? c.reply;
        if (!data.text?.trim()) throw Error('回复为空');
        if (!confirm('发送回复？')) return;
        data.confirmed = true;
      }
    } else data = a;
    processing = true;
    el.disabled = true;
    try {
      await task(data);
      if (c) editing.delete(key(c));
      say('已完成');
      await refresh(true);
    } finally {
      processing = false;
      el.disabled = false;
    }
  }
  function open() {
    leave();
    unreadSince = ctx.layout().ui.botSeenAt;
    row();
    render();
    refresh();
  }
  return { open, leave, refresh, row, action, markSeen, openForm,
    summary(value) { summary = value; row(); } };
}
