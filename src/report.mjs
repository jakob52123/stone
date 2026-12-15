import { keyOf, postTitle, postLink } from './comments.mjs';
import { inspectReplay } from './state.mjs';
import { quietUntil } from './notify.mjs';
import { fileWarnings } from './jobs.mjs';
import { bj, DAY, MINUTE, postTime } from './time.mjs';

// Comment text is untrusted Markdown; only link to explicit http(s) post URLs.
function text(s) {
  return String(s ?? '—').replace(/[\r\n]+/g, ' ').replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/[\\`*_\[\]|]/g, '\\$&');
}
function link(value) {
  try {
    const url = new URL(value);
    if (['http:', 'https:'].includes(url.protocol)) return `<${url.href}>`;
  } catch { /* missing post URL */ }
  return '—';
}
const shots = paths => paths?.length ? paths.map(text).join('、') : '—';
const time = value => Number.isFinite(postTime(value)) ? bj(postTime(value)) : text(value);

export function statusLine(job) {
  return `${job.id}\n` + job.targets.map(t => `  ${t.platform}: ${t.state} · ${t.scheduleAt || '立即'} · ${t.title}` +
    (t.dryRun ? ` · 预填 ${t.dryRun.title}` : '') +
    (t.dryRun?.filled?.cover ? ` · filled.cover: ${t.dryRun.filled.cover}` : '') +
    (typeof t.dryRun?.filled?.location === 'string' ? ` · location: ${t.dryRun.filled.location || '空'}` : '') +
    (t.dryRun?.filled?.sync ? ` · sync: ${t.dryRun.filled.sync}` : '') +
    (t.dryRun?.filled?.account ? ` · filled.account: ${t.dryRun.filled.account}` : '') +
    (t.post?.url ? ` · ${t.post.url}` : '') +
    (t.lastError ? ` · ${t.lastError}` : '')).join('\n');
}

export function health(store, jobs = store.jobs()) {
  const last = store.meta.lastTick;
  const state = !last ? '暂无记录' : `${time(last.at)} · ${last.ok == null ? '运行中' : last.ok ? '成功' : '失败'}`;
  const count = Object.keys(store.meta.nightNotifications ?? {}).length;
  const now = store.now();
  const end = count && quietUntil(store, now);
  const eta = !count ? '无需补发' : end ? `${end} 起的首次 tick` : `下次 tick（预计 ${bj(now + store.config.tickMinutes * MINUTE)} 前）`;
  const heartbeat = `上次 tick：${state}${last?.error ? ` · ${text(last.error)}` : ''}`;
  const summary = count ? `${heartbeat}\n夜间暂存：${count} 条 · ${eta}（北京时间）` : heartbeat;
  const todo = [];
  if (last && store.now() - Date.parse(last.at) > 2 * store.config.tickMinutes * MINUTE) {
    todo.push(`上次 tick 已超过 ${2 * store.config.tickMinutes} 分钟未更新，请检查 launchd 和 logs/tick.err.log`);
  }
  if (last?.ok === false) todo.push(heartbeat);
  if (store.meta.notifyFailures) {
    const {count,error} = store.meta.notifyFailures;
    todo.push(`通知命令失败 ${count} 次：${text(error)}`);
  }
  const queued = jobs.flatMap(j => j.targets.filter(t => t.state === 'queued' && t.delivery === 'local').map(t=>[j.id,t]));
  if (!last && queued.length) todo.push('有本机定时排队，但还没有 tick 心跳，launchd 可能没装好');
  for (const [id,t] of queued) if (!t.holdReason && !t.attemptAt && store.now()-postTime(t.scheduleAt)>store.config.tickMinutes*MINUTE) {
    todo.push(`${id}/${t.platform} · ${t.scheduleAt} 到点未派发`);
  }
  const events = store.events();
  todo.push(...fileWarnings(store, jobs, events));
  if (store.meta.eventsCorrupt?.length) todo.push(`events.jsonl 第 ${store.meta.eventsCorrupt.join('、')} 行损坏，请人工核对`);
  for (const job of jobs) for (const t of job.targets) {
    const { mismatch } = inspectReplay(store, job.id, t, events);
    if (mismatch) todo.push(mismatch);
  }
  return { summary, todo };
}

export function writeReport(store) {
  const updated = bj(store.now());
  const records = store.jobs();
  const { summary, todo } = health(store, records);
  const jobs = [], logins = [], ads = [], drafts = [];
  const counts = new Map();
  for (const [name, p] of Object.entries(store.config.platforms)) {
    const login = store.meta.logins[name];
    const hold = store.meta.paused[name];
    if (hold) todo.push(`${name} needs_user：${text(hold.message)} · 截图 ${shots(hold.shots)}`);
    const state = !p.enabled ? '已关闭' : hold ? '已暂停' : !login ? '未巡检' : login.ok ? '正常' : '需核对';
    logins.push(`${name}：${state} · ${text(login?.nickname)} · ${time(login?.at)}`);
    if (p.enabled) counts.set(name, 0);
  }
  for (const job of records) {
    for (const t of job.targets) {
      const label = `${job.id} / ${t.platform} · ${text(t.title)}`;
      if (t.state === 'needs_attention') todo.push(`${label} · needs_attention：${text(t.lastError)} · ${link(t.post?.url)}`);
      if ((t.state === 'queued' || t.state === 'failed' || t.state === 'dry_run_ok' && t.holdReason) && t.lastError) todo.push(`${label} · ${text(t.lastError)}`);
      const draftPending = store.meta.paused[t.platform]?.kind === 'draft' && !/^(cancelled|failed|verified_)/.test(t.state);
      if (t.liveDraftLeft && draftPending) todo.push(`${label} · 发布时留有未发布草稿，请本人核对上传页，处理后 login --platform ${t.platform}`);
      if (t.dryRun?.draftLeft && (t.platform !== 'douyin' || draftPending)) todo.push(`${label} · dry-run 平台留有草稿，请核对 ${text(t.dryRun.title)}`);
      jobs.push(`${label} · **${t.state}**\n  - 定时：${t.scheduleAt || '立即'}（${t.delivery || t.dryRun?.delivery || '未决'}） · 作品：${link(t.post?.url)} · 平台时间：${time(t.post?.publishAt)}\n  - 最近错误：${text(t.lastError)} · 截图：${shots(t.shots)}`);
    }
  }
  const latest = new Map(), blocked = [];
  for (const row of store.ledger()) {
    if (row.blockReason) blocked.push(`${text(row.platform)} ${text(row.mode)} · 「${text(postTitle(row))}」 · 评论 ${text(row.commentId)}「${text([...String(row.text ?? '')].slice(0, 20).join(''))}」 · ${text(row.blockReason)}：${text(row.candidate)}`);
    latest.set(keyOf(row), row);
    if (row.status === 'replied' && row.mode === 'live' && Number.isFinite(Date.parse(row.at)) && bj(Date.parse(row.at)).slice(0, 10) === updated.slice(0, 10)) {
      counts.set(row.platform, (counts.get(row.platform) ?? 0) + 1);
    }
  }
  if (store.meta.ledgerCorrupt?.length) todo.push(`评论台账损坏，需人工修复：ledger.jsonl 第 ${store.meta.ledgerCorrupt.join('、')} 行；已停止所有平台的真实回复`);
  for (const row of latest.values()) {
    if (row.mode === 'draft' && row.status === 'drafted' && Date.parse(row.at) > store.now() - DAY) drafts.push(row);
    const item = `${row.platform} ${row.mode} · 「${text(postTitle(row))}」 · ${text(row.author)}：「${text(row.text)}」 · ${link(postLink(row))} · 评论 ${text(row.commentId)}`;
    if (row.status === 'escalate' || row.status === 'sending') {
      todo.push(`${item} · ${row.status === 'sending' ? '发送中断，禁止重发' : text(row.reason)} · 截图 ${shots(row.shots)}`);
    } else if (row.status === 'skip' && /广告|引流/.test(row.reason)) ads.push(item);
  }
  const section = (title, items) => `## ${title}\n\n${items.length ? items.map(x => '- ' + x).join('\n') : '无'}\n`;
  const suggestions = drafts.sort((a,b) => Date.parse(b.at) - Date.parse(a.at)).slice(0,20).map(row =>
    `${text(row.platform)} · 「${text(row.postTitle)}」 · 评论「${text([...row.text].slice(0,20).join(''))}」 · 拟回复：${text(row.reply)}`);
  const report = [`# autopub · ${updated} 北京时间\n\n${summary}\n`, section('要你处理', todo), section('发布任务', jobs),
    section(store.config.commentsAutoReply ? '关闭期间的拟回复（未发送；已打开自动回复，会重新判断）' : 'AI 拟回复（未发送；config 打开 commentsAutoReply 后才会自动回复）', suggestions),
    section('评论 · 今日回复数', [...counts].map(([p, n]) => `${p}：${n}`)), section('疑似广告', ads), section('被拦的回复', blocked), section('登录状态', logins)].join('\n');
  store.report(report);
  return report;
}
