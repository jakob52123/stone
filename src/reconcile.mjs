import { available, call } from './adapters.mjs';
import { attentionOnce, notify } from './notify.mjs';
import { attemptedPublish, checkedReplay, inspectReplay, pending, transition } from './state.mjs';
import { HOUR, MINUTE, parseSchedule, postTime } from './time.mjs';

const sinceHours = 72;
const slack = 10 * MINUTE;
const visibilityTimeout = 'visibility_timeout';
const verifyMinutes = [1, 3, 10, 30, 60];

export function change(store, job, target, event, proof) {
  const from = target.state;
  target.state = transition(from, event, proof);
  store.saveJob(job);
  const reason = event === 'cancel' && from === 'needs_attention' ? 'never_clicked' : undefined;
  store.event({ type: 'transition', jobId: job.id, platform: target.platform, from, to: target.state, event, reason });
}

export function rememberPublish(t, r) {
  if (attemptedPublish(r)) t.attempted = true;
  t.submitEvidence = r.evidence ?? null;
  if (t.platform === 'douyin' || t.platform === 'kuaishou') t.liveDraftLeft = r.draftBlocked === true || r.draftLeft === true;
  t.publishError = t.lastError = r.status === 'submitted'
    ? `适配器曾确认已提交：${r.evidence?.message || r.evidence?.id || r.evidence?.url || '无详情'}`
    : r.reason || r.error || '发布结果不明，等待对账';
}

// Called only under the global lock: no other process can still own a publishing state.
export function recover(store) {
  for (const job of store.jobs()) {
    for (const t of job.targets) {
      if (t.state !== 'publishing') continue;
      const facts = inspectReplay(store, job.id, t);
      if (facts.mismatch) continue;
      rememberPublish(t, facts.lastPublish ?? { status: 'runner_error', error: '上次发布中断，等待对账，禁止自动重发' });
      change(store, job, t, 'uncertain');
    }
  }
}

export function matches(post, t, now) {
  if (post?.title !== t.title) return false;
  const attempt = Date.parse(t.attemptAt);
  const created = postTime(post.createdAt);
  if (Number.isFinite(created)) return created >= attempt - slack && created <= Math.min(attempt + sinceHours * HOUR, now + slack);
  const published = postTime(post.publishAt);
  if (t.delivery === 'native') return Math.abs(published - parseSchedule(t.scheduleAt)) <= slack;
  return published >= attempt - slack && published <= Math.min(attempt + sinceHours * HOUR, now + slack);
}

function verified(post, target, now) {
  if (target.delivery === 'native') {
    const planned = parseSchedule(target.scheduleAt);
    const actual = postTime(post.publishAt);
    if (!Number.isFinite(actual) || Math.abs(actual - planned) > slack) return 'needs_attention';
    if (now < planned && ['published', 'private'].includes(post.status)) return 'needs_attention';
  } else if (post.status === 'scheduled') return 'needs_attention';
  switch (post.status) {
    case 'scheduled': case 'published': case 'reviewing': return `verified_${post.status}`;
    case 'private': if (target.visibility === 'private') return 'verified_published';
  }
  return 'needs_attention';
}

function visibilityTarget(t) {
  // Native schedules must be checked against their platform time, not made public at upload.
  return ['douyin', 'kuaishou', 'tencent'].includes(t.platform) && t.visibility === 'public' && t.delivery !== 'native';
}

function transientPost(t, post) {
  // 快手、视频号已在列表适配器中将审核/仅自己可见文案归为这两种状态。
  if (!['private', 'reviewing'].includes(post.status)) return false;
  return t.platform === 'douyin' ? post.transient === true : post.transient !== false;
}

// Keep the old diagnostic stable: older jobs carry no other indication of the reason.
function visibilityIssue(t) {
  return `作品状态或时间不符：${t.post.status}，平台 ${t.post.publishAt ?? '未知'}，计划 ${t.scheduleAt ?? '立即'}`;
}

function recoverable(t, facts) {
  if (t.state !== 'needs_attention' || !visibilityTarget(t) || !t.post?.id || !facts.post || facts.ambiguous || t.ambiguous ||
      facts.lastPublish?.status !== 'submitted' || facts.lastPublish.title !== t.title) return false;
  if (t.holdReason) return t.holdReason === visibilityTimeout && t.post.transient === true;
  // Old attention() never set holdReason. Require its exact private-status diagnostic, not just a private post.
  return t.post.status === 'private' && t.post.transient === undefined && t.publishError?.startsWith('适配器曾确认已提交：') &&
    t.lastError === `${t.publishError}；${visibilityIssue(t)}`;
}

async function attention(store, job, t, message) {
  delete t.verifying;
  if (t.publishError?.startsWith('适配器曾确认已提交') && !message.includes(t.publishError)) message = `${t.publishError}；${message}`;
  t.lastError = message;
  if (t.state === 'needs_attention') { store.saveJob(job); return; }
  change(store, job, t, 'readback', { to: 'needs_attention' });
  await notify(store, t.platform, 'needs_attention', `${job.id} ${t.title}：${message}`);
}

async function waitForVisibility(store, job, t, facts, now) {
  // attemptAt precedes the upload. Anchor all slots to the adapter's submission result, never to a retry.
  const submittedAt = Date.parse(facts.lastPublish?.at ?? t.attemptAt);
  if (now - submittedAt > HOUR) {
    t.holdReason = visibilityTimeout;
    await attention(store, job, t, `提交超过 60 分钟仍未确认公开：${t.post.status}`);
    return { ok: false, absent: false };
  }
  const next = verifyMinutes.map(m => submittedAt + m * MINUTE).find(at => at > now);
  // submitted remains pending and cannot be dispatched again; verified_reviewing would stop polling.
  t.verifying = { nextAt: new Date(next ?? submittedAt + HOUR + 1).toISOString() };
  t.lastError = null;
  store.saveJob(job);
  store.event({ type: 'verifying', jobId: job.id, platform: t.platform, postId: t.post.id, status: t.post.status, ...t.verifying });
  return { ok: true, absent: false };
}

// 'absent' is a fresh retry proof, never persisted or inferred from an error / stale / ambiguous list.
export async function readback(store, job, t) {
  const facts = checkedReplay(store, job.id, t);
  const recovering = recoverable(t, facts);
  const confirming = recovering || !!t.verifying;
  if ((t.state === 'submitted' && t.holdReason) || (t.state === 'needs_attention' && facts.post && !recovering)) {
    return { ok: false, absent: false };
  }
  const evidenceId = t.platform === 'tencent' ? facts.lastPublish?.evidence?.id : undefined;
  const r = await call(store, t.platform, 'readback', { title: t.title, sinceHours, evidenceId }, { jobId: job.id });
  t.shots.push(...r.shots);
  const now = store.now();
  t.lastReadbackAt = store.timestamp();
  if (!r.ok || r.partial || !Array.isArray(r.posts)) {
    if (!recovering) t.lastError = [t.publishError, r.reason || r.error || 'readback 失败'].filter(Boolean).join('；');
    t.misses = 0;
    t.firstMissAt = null;
    store.saveJob(job);
    return { ok: false, absent: false };
  }
  const byId = evidenceId ? r.posts.filter(p => p?.id === evidenceId) : [];
  const found = byId.length ? byId : r.posts.filter(p => matches(p, t, now));
  const ambiguous = found.length > 1 || (!found.length && t.delivery === 'native' &&
    r.posts.some(p => p?.title === t.title && !Number.isFinite(postTime(p.createdAt))));
  store.event({ type: 'readback', jobId: job.id, platform: t.platform, post: found.length === 1, ambiguous });
  if (recovering && (found.length !== 1 || found[0].id !== t.post.id || !matches(found[0], t, now) ||
      found[0].status !== 'published' || found[0].transient)) {
    // A failed recheck is not a new diagnosis. Never replace the original work ID with a namesake.
    if (ambiguous) t.ambiguous = true;
    store.saveJob(job);
    return { ok: false, absent: false };
  }
  if (!found.length) {
    const wrongTitle = t.state === 'submitted' && visibilityTarget(t) && r.posts.length && r.posts.every(p => p?.title !== t.title);
    if (t.verifying || wrongTitle) {
      await attention(store, job, t, wrongTitle ? '回读作品标题不符，请人工核对' : '回读未找到此前命中的作品或时间不符，请人工核对');
      return { ok: false, absent: false };
    }
    // Without createdAt a wrong platform time cannot identify the work, but it
    // is also not proof of absence. Preserve this ambiguity across later reads.
    if (ambiguous) {
      t.ambiguous = true;
      const missing = r.posts.some(p => p?.title === t.title && !Number.isFinite(postTime(p.publishAt)));
      await attention(store, job, t, missing ? '平台定时时间无法读取，请人工核对' : '同名作品无创建时间且平台定时与计划不符，请人工核对');
      return { ok: false, absent: false };
    }
    t.firstMissAt ??= t.lastReadbackAt;
    t.misses = (t.misses ?? 0) + 1;
    t.lastError = [t.publishError, `对账未找到（连续 ${t.misses} 次）`].filter(Boolean).join('；');
    if (t.misses >= 3 && now - Date.parse(t.firstMissAt) >= 30 * MINUTE) {
      await attention(store, job, t, t.lastError);
    } else store.saveJob(job);
    const age = now - Date.parse(t.attemptAt);
    return { ok: true, absent: r.posts.length === 0 && !facts.post && !facts.ambiguous && age >= 0 && age < sinceHours * HOUR };
  }
  t.misses = 0;
  t.firstMissAt = null;
  if (found.length > 1) {
    t.ambiguous = true;
    await attention(store, job, t, '同一时间窗内有多条同名作品，请人工核对');
    return { ok: false, absent: false };
  }
  const post = found[0];
  const { id, url, status, publishAt } = post;
  const waiting = t.state === 'submitted' && visibilityTarget(t) && transientPost(t, post);
  if ((waiting || t.verifying) && (!id || (t.verifying && id !== t.post?.id) || !matches(post, t, now))) {
    await attention(store, job, t, '回读作品 ID、标题或时间不符，请人工核对');
    return { ok: false, absent: false };
  }
  t.post = { id: id ?? null, url: url ?? null, status: status ?? 'unknown', publishAt: publishAt ?? null };
  if (waiting || (status === 'private' && visibilityTarget(t))) t.post.transient = waiting;
  if (waiting) return waitForVisibility(store, job, t, facts, now);
  const to = verified(t.post, t, now);
  if (to === 'needs_attention') await attention(store, job, t, t.delivery === 'native' && !Number.isFinite(postTime(publishAt))
    ? '平台定时时间无法读取，请人工核对' : visibilityIssue(t));
  else {
    t.lastError = !recovering && t.state === 'needs_attention' && t.submitEvidence ? t.publishError : null;
    delete t.verifying;
    if (recovering) delete t.holdReason;
    change(store, job, t, 'readback', { to });
    if (confirming && status === 'published') {
      store.event({ type: 'visibility_confirmed', jobId: job.id, platform: t.platform, postId: id, recovering });
      await notify(store, t.platform, 'verified_published', `${job.id} ${t.title}：已确认公开`);
    }
  }
  return { ok: to !== 'needs_attention', absent: false };
}

export async function reconcile(store, skip = new Set()) {
  let ok = true;
  const events = store.events();
  for (const job of store.jobs()) {
    for (const t of job.targets) {
      const facts = inspectReplay(store, job.id, t, events);
      const { mismatch } = facts;
      if (mismatch) {
        ok = false;
        await attentionOnce(store, t.platform, mismatch);
        continue;
      }
      if (!available(store, t.platform) || skip.has(`${job.id}/${t.platform}`)) continue;
      if (!pending(t.state) && !recoverable(t, facts)) continue;
      if (t.verifying && store.now() < Date.parse(t.verifying.nextAt)) continue;
      if (t.state === 'needs_attention' && store.now() - Date.parse(t.attemptAt) > sinceHours * HOUR) continue;
      if ((t.verifying || t.state === 'needs_attention') && t.authorizedNickname !== store.config.platforms[t.platform].nickname) continue;
      const result = await readback(store, job, t);
      if (!result.ok) ok = false;
    }
  }
  return ok;
}
