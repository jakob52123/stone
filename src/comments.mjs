import { randomInt } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { available, call, login, requireAvailable, requireLive, requireNickname } from './adapters.mjs';
import { readFileSync } from 'node:fs';
import { pausedAll, requireAutoReply, requireUnpaused } from './app-controls.mjs';
import { decide, parseDecision, prefilter } from './ai.mjs';
export { replyBlocked } from './ai.mjs';
import { notify } from './notify.mjs';
import { bj, DAY, HOUR, MINUTE } from './time.mjs';
import { guardLocal, localWindow, nextLocal } from './publish.mjs';

export const keyOf = row => JSON.stringify([row.platform, String(row.postId), String(row.commentId)]);
const validId = id => (typeof id === 'string' && id.trim()) || Number.isSafeInteger(id);

export function quota(rows, platform, now) {
  const attempts = new Set();
  let last = 0;
  for (const row of rows) {
    if (row.platform !== platform || row.mode !== 'live' || (row.status !== 'sending' && !row.attempted)) continue;
    const time = Date.parse(row.at);
    // Reserve before the attempt and keep counting until 24h after the final observation.
    if (time > now - DAY) attempts.add(keyOf(row));
    last = Math.max(last, time);
  }
  return { count: attempts.size, last };
}

export function replyDelay(last, now) {
  return Math.max(0, last + randomInt(3000, 8001) - now);
}

// The queue is stable under the writer lock. Reserve the full upload window
// before starting a potentially long read, login or reply, not just the due time.
function deadline(store, local) {
  return Math.min(store.now() + 10 * MINUTE, local - localWindow);
}

const codes = /\[[^\[\]\s]{1,6}\]/gu;
export const replyKey = text => text.normalize('NFKC').replace(codes, '').replace(/\+1$/u, '')
  .replace(/[\p{P}\p{S}\p{M}\s\u200d]/gu, '').replace(/[呀啊哦啦哈]+$/u, '');
const commonEmoji = '捂脸 比心 赞 玫瑰 666 流泪 呲牙 微笑 大笑 偷笑 可怜 强 鼓掌 爱心 送心 害羞 坏笑 机智 捂脸笑 哈欠 疑问 抱拳'.split(' ');
const emojiNames = {
  douyin: new Set([...commonEmoji, '憨笑', '看', '绝了', '泪奔']),
  tencent: new Set([...commonEmoji, '破涕为笑', '合十', '握手', '得意']),
};
function onlyEmoji(text, platform) {
  const rest = text.normalize('NFKC').replace(/\[([^\[\]]+)\]/gu, (code, name) => emojiNames[platform]?.has(name) ? '' : code);
  return !/[\[\]]/.test(rest) && !rest.replace(/[0-9#*]\ufe0f?\u20e3/gu, '')
    .replace(/[\p{P}\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\ufe0f\u200d\s]/gu, '');
}
const short = (value, n) => [...String(value ?? '').replace(/\s+/g, ' ')].slice(0, n).join('');
export const postTitle = c => short(c.postTitle, 12);
export const postLink = c => c.postUrl === 'https://channels.weixin.qq.com/platform/post/list' ? '' : c.postUrl || '';
const excerpt = c => `「${postTitle(c)}」「${short(c.text, 20)}」 ${postLink(c)}`.trimEnd();

async function warnRead(store, platform, result, valid) {
  const message = [valid ? '评论读取不完整，本轮只处理已读取的部分' : '评论读取失败',
    result.reason || result.error || (valid ? '' : '无有效列表')].filter(Boolean).join('：');
  return warnOnce(store, platform, 'comments', message);
}

async function warnOnce(store, platform, reason, message) {
  const warnings = store.meta.commentWarnings ??= {};
  for (const [key, time] of Object.entries(warnings)) if (store.now() - time >= 6 * HOUR) delete warnings[key];
  const key = JSON.stringify([platform, reason, message]);
  if (Object.hasOwn(warnings, key)) return;
  if ((await notify(store, platform, reason, message, {queue:false})).delivered) {
    warnings[key] = store.now();
    store.saveMeta();
  }
}

function clearAiWarnings(store, platform) {
  const warnings = store.meta.commentWarnings ?? {};
  const prefix = JSON.stringify([platform, 'ai_error']).slice(0, -1) + ',';
  const keys = Object.keys(warnings).filter(k => k.startsWith(prefix));
  for (const key of keys) delete warnings[key];
  if (keys.length) store.saveMeta();
}

function sameAuthor(a, b) {
  if (validId(a.uid) && validId(b.uid)) return String(a.uid) === String(b.uid);
  return a.author && a.author === b.author;
}

export const commentMode = (store, live) => !live ? 'dry-run' : store.config.commentsAutoReply ? 'live' : 'draft';

async function maintain(store, platform, mode, wait, escalations, local) {
  const until = deadline(store, local);
  const live = mode !== 'dry-run';
  function running() {
    requireUnpaused(store.home);
    if (mode === 'live') requireAutoReply(store.home);
  }
  const rows = store.ledger();
  if (live && store.meta.ledgerCorrupt?.length) {
    if (!store.meta.ledgerNotified) {
      if ((await notify(store, '全部平台', 'needs_attention', '评论台账损坏，需人工修复，已停止回复', {queue:false})).delivered) {
        store.meta.ledgerNotified = true;
        store.saveMeta();
      }
    }
    return false;
  }
  if (store.now() >= until) return 'deferred';
  running();
  const result = await call(store, platform, 'comments', { sinceHours: 72, maxPosts: 20 });
  running();
  const valid = result.ok && Array.isArray(result.comments);
  if ((!valid || result.partial) && available(store, platform)) {
    await warnRead(store, platform, result, valid);
  }
  if (!valid) return false;
  if (!live) console.log(`${platform} comments: ${result.comments.length} 条${result.partial ? '（读取不完整）' : ''}`);
  const seen = new Set(), retries = new Map(), perPost = new Map();
  const recent = [], draftAuthors = [];
  for (const row of rows) {
    if (row.platform !== platform) continue;
    if (row.status === 'retry') {
      if (row.mode === mode) retries.set(keyOf(row), row.failures);
      continue;
    }
    if (row.mode === 'live' || row.mode === mode || (mode === 'live' && row.mode === 'draft' && row.status !== 'drafted')) seen.add(keyOf(row));
    if (mode === 'draft' && row.mode === 'draft' && row.status === 'drafted' && Date.parse(row.at) > store.now()-DAY) draftAuthors.push(row);
    if (row.mode === 'live' && ['sending', 'replied'].includes(row.status) && Date.parse(row.at) > store.now() - DAY) recent.push(row);
  }
  let { count, last } = quota(rows, platform, store.now());
  let ok = true;
  for (const c of result.comments) {
    running();
    if (store.now() >= until) return 'deferred';
    if (!validId(c?.postId) || !validId(c.commentId) || typeof c.text !== 'string') continue;
    const entry = { mode, platform, postId: c.postId, postTitle: c.postTitle, postUrl: postLink(c),
      commentId: c.commentId, author: c.author, uid: c.uid, text: c.text, commentAt: c.time };
    const key = keyOf(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    if (c.replied === true) {
      store.record({ ...entry, status: 'already_replied', mode: 'live' });
      continue;
    }
    if (c.replied !== false || c.replyable !== true) continue;
    const remaining = until - store.now();
    if (remaining <= 0) return 'deferred';
    const post = String(c.postId);
    if (mode === 'draft' && ((store.roundDrafts ?? 0) >= store.config.commentsDailyLimit || perPost.get(post) >= 3 ||
        draftAuthors.some(row => sameAuthor(row,c)) || recent.some(row => sameAuthor(row,c)))) continue;
    let ai = prefilter(c.text);
    if (!ai && mode !== 'draft' && count >= store.config.commentsDailyLimit) continue;
    if (!ai && recent.some(row => sameAuthor(row, c))) ai = { decision: 'skip', reason: '同一作者今日已回复' };
    if (!ai && perPost.get(post) >= 3) ai = { decision: 'skip', reason: '同一作品本轮已回复 3 条' };
    if (!ai) {
      ai = await decide(store.policy, c, Math.min(remaining, 45_000), store.config);
      if (!['error', 'retry'].includes(ai.decision)) clearAiWarnings(store, platform);
    }
    if (store.now() >= until) return 'deferred';
    if (ai.decision === 'error') {
      if (live) await warnOnce(store, platform, 'ai_error', `AI 不可用：${ai.reason}`);
      return false; // no permanent decision; let the next batch try again
    }
    if (ai.decision === 'retry') {
      entry.failures = (retries.get(key) ?? 0) + 1;
      if (entry.failures >= 3) ai = { decision: 'escalate', reason: '连续 3 轮 AI 输出无效' };
    }
    if (ai.decision === 'reply' && recent.some(row => row.reply && replyKey(row.reply) === replyKey(ai.text))) {
      ai = { decision: 'skip', reason: '24 小时内已发送相同回复' };
    }
    if (ai.blockReason) {
      entry.candidate = ai.candidate;
      entry.blockReason = ai.blockReason;
      if (onlyEmoji(c.text, platform)) ai = { decision: 'skip', reason: '纯表情评论，候选回复被拦，跳过' };
    }
    entry.reason = ai.reason;
    if (ai.decision !== 'reply') {
      store.record({ ...entry, status: ai.decision });
      if (live && ai.decision === 'escalate') escalations.push(`${excerpt(c)} · ${ai.reason}`);
      continue;
    }
    if (mode === 'draft') {
      store.record({ ...entry, status: 'drafted', reply: ai.text });
      perPost.set(post,(perPost.get(post) ?? 0)+1);
      draftAuthors.push(entry);
      store.roundDrafts = (store.roundDrafts ?? 0)+1;
      continue;
    }
    if (live && last) {
      const delay = replyDelay(last, store.now());
      if (delay > 0) await wait(Math.min(delay, Math.max(0, until - store.now())));
    }
    if (store.now() >= until) return 'deferred';
    running();
    if (!await login(store, platform)) return false;
    running();
    if (store.now() >= until) return 'deferred';
    entry.reply = ai.text;
    // A crash or timeout consumes quota and permanently blocks a second send for this key.
    const r = await call(store, platform, 'reply', { postId: c.postId, commentId: c.commentId, text: ai.text, mode }, { live, pauseContext: excerpt(c), beforeClick: live ? () => {
      running();
      store.record({...entry,status:'sending'});
    } : undefined });
    if (r.pausedBeforeClick) throw Object.assign(Error(r.error), { code:'PAUSED_ALL' });
    if (!live) console.log([`${platform} reply: ${r.status}`, r.cidField && `cid: ${r.cidField}`, r.diagnostics && JSON.stringify(r.diagnostics), r.error || r.reason, ...r.shots].filter(Boolean).join(' · '));
    count++;
    last = store.now();
    const expected = live ? 'replied' : 'dry_run_filled';
    if (r.ok && r.status === expected) {
      store.record({ ...entry, status: expected, attempted: live, shots: r.shots });
      perPost.set(post, (perPost.get(post) ?? 0) + 1);
      recent.push(entry);
    } else {
      ok = false;
      if (live) {
        const detail = r.reason || r.error || r.status || 'unknown';
        const unsent = r.status === 'failed' || (r.status === 'needs_user' && r.attempted === false);
        const reason = unsent ? `未发送：${detail}` : `发送结果待核实，禁止重发：${detail}`;
        store.record({ ...entry, status: 'escalate', attempted: !unsent, reason, shots: r.shots });
        if (available(store, platform)) {
          if (['unknown', 'runner_error'].includes(r.status)) {
            const message = '回复结果不明，请核对后 login 解除';
            store.meta.paused[platform] = { at: store.timestamp(), message, shots: r.shots };
            store.saveMeta();
            escalations.unshift(`${message} · ${excerpt(c)} · ${reason}`);
          } else escalations.unshift(`${reason} · ${excerpt(c)}`);
        }
        return false;
      }
      if (!available(store, platform)) return false;
    }
  }
  running();
  return ok;
}

// A later preview must never hide an earlier irreversible ledger entry.
export function commentLists(rows) {
  const pending = new Map(), done = new Map(), closed = new Set();
  for (const r of rows) {
    const key = keyOf(r);
    if (r.mode === 'live' && r.status !== 'retry' || r.mode === 'draft' && r.status === 'skip') {
      closed.add(key); pending.delete(key);
      if (['replied','already_replied'].includes(r.status)) done.set(key,r);
    } else if (!closed.has(key) && ['drafted','dry_run_filled','escalate'].includes(r.status)) pending.set(key,r);
  }
  return { pending:[...pending.values()].reverse(), replied:[...done.values()].reverse() };
}

export async function commentAction(store, action, options) {
  const {platform, post, comment, live} = options;
  const rows = store.ledger();
  if (store.meta.ledgerCorrupt?.length) throw new Error('评论台账损坏，请先修复');
  const key = keyOf({platform,postId:post,commentId:comment});
  const row = commentLists(rows).pending.find(r => keyOf(r) === key);
  if (!row) throw new Error('此评论不在待回复列表，不能重复处理');
  const {at, status, reply:previous, ...source} = row;
  const entry = {...source, mode:'live'};
  if (action === 'skip') { store.record({...entry,status:'skip',reason:'本人选择不回'}); return true; }
  if (action !== 'reply') throw new Error('未知评论操作');
  requireLive(live); requireUnpaused(store.home); requireAvailable(store,platform); requireNickname(store,platform);
  const blocked = prefilter(row.text);
  if (blocked) throw new Error(blocked.reason);
  const text = readFileSync(options['text-file'], 'utf8');
  const decision = parseDecision(JSON.stringify({decision:'reply',text,reason:'本人确认'}), store.config, row.text);
  if (decision.decision !== 'reply' || decision.text !== text) throw new Error(decision.blockReason || '回复含需修改的字符或首尾空白');
  const {count,last} = quota(rows,platform,store.now());
  if (count >= store.config.commentsDailyLimit) throw new Error('今日回复配额已用完');
  const recent = rows.filter(r => r.platform === platform && r.mode === 'live' && ['sending','replied'].includes(r.status) && Date.parse(r.at) > store.now()-DAY);
  if (recent.some(r => sameAuthor(r,row) || (r.reply && replyKey(r.reply) === replyKey(text)))) throw new Error('今日已回复此作者或发送过相同内容');
  const local = nextLocal(store);
  const check = () => {
    requireUnpaused(store.home);
    guardLocal(store, local);
  };
  check();
  if (!await login(store,platform)) throw new Error('账号核对未通过');
  check();
  const result = await call(store,platform,'comments',{sinceHours:72,maxPosts:20});
  const matches = result.comments?.filter(c => keyOf({...c,platform}) === key);
  const c = matches?.[0];
  if (!result.ok || result.partial || matches?.length !== 1 || c.replied !== false || c.replyable !== true || !sameAuthor(c,row) || c.text !== row.text) throw new Error('无法确认原评论仍可回复，请刷新');
  check();
  if (last) await sleep(replyDelay(last,store.now()));
  check();
  entry.reply = text;
  const r = await call(store,platform,'reply',{postId:c.postId,commentId:c.commentId,text,mode:'live'},{live:true,pauseContext:excerpt(c),beforeClick:()=>store.record({...entry,status:'sending'})});
  if (r.pausedBeforeClick) throw Error(r.error);
  if (r.ok && r.status === 'replied') { store.record({...entry,status:'replied',attempted:true,shots:r.shots}); return true; }
  const reason = r.reason || r.error || '结果待核对，请勿重发';
  store.record({...entry,status:'escalate',attempted:r.attempted !== false,reason,shots:r.shots});
  if (available(store,platform) && ['unknown','runner_error'].includes(r.status)) {
    store.meta.paused[platform] = {at:store.timestamp(),message:'回复结果不明，请核对后重新检查',shots:r.shots}; store.saveMeta();
  }
  await notify(store,platform,'escalate',`${excerpt(c)} · ${reason}`);
  return false;
}

export async function runComments(store, { platform, live, scheduled = false, wait = sleep }) {
  if (!scheduled && pausedAll(store.home)) {
    console.error('已暂停');
    return false;
  }
  requireUnpaused(store.home);
  const mode = commentMode(store, live);
  if (mode === 'draft' && !scheduled) throw new Error('评论自动回复未开启（config.commentsAutoReply=false），本次不回复');
  if (live) requireLive(live);
  const names = platform ? [platform] : Object.keys(store.config.platforms);
  if (live) for (const name of names) {
    if (platform || available(store, name)) requireNickname(store, name);
  }
  if (platform) requireAvailable(store, platform);
  let ok = true;
  for (const name of names) {
    if (!available(store, name)) continue;
    const escalations = [];
    const local = nextLocal(store);
    const result = await maintain(store, name, mode, wait, escalations, local);
    if (!result) ok = false;
    if (live && escalations.length) {
      await notify(store, name, 'escalate', `新增 ${escalations.length} 条待处理：${escalations.slice(0, 2).join('；')}，详见 report`);
    }
    if (result === 'deferred') {
      if (!scheduled && local - store.now() <= localWindow) {
        console.error(`本机定时 ${bj(local).slice(-5)} 已到点或即将到点，本轮评论跳过，请稍后再试`);
        ok = false;
      } else if (!scheduled) console.log('本轮评论已达 10 分钟时限，请稍后再试');
      continue;
    }
    store.meta.lastComments[`${name}/${mode}`] = store.timestamp();
    store.saveMeta();
  }
  return ok;
}
