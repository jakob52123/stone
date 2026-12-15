import { available, call } from './adapters.mjs';
import { attentionOnce, notify } from './notify.mjs';
import { attemptedPublish, checkedReplay, inspectReplay, pending, transition } from './state.mjs';
import { HOUR, MINUTE, parseSchedule, postTime } from './time.mjs';

const sinceHours = 72;
const slack = 10 * MINUTE;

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

async function attention(store, job, t, message) {
  if (t.publishError?.startsWith('适配器曾确认已提交') && !message.includes(t.publishError)) message = `${t.publishError}；${message}`;
  t.lastError = message;
  if (t.state === 'needs_attention') { store.saveJob(job); return; }
  change(store, job, t, 'readback', { to: 'needs_attention' });
  await notify(store, t.platform, 'needs_attention', `${job.id} ${t.title}：${message}`);
}

// 'absent' is a fresh retry proof, never persisted or inferred from an error / stale / ambiguous list.
export async function readback(store, job, t) {
  const facts = checkedReplay(store, job.id, t);
  const evidenceId = t.platform === 'tencent' ? facts.lastPublish?.evidence?.id : undefined;
  const r = await call(store, t.platform, 'readback', { title: t.title, sinceHours, evidenceId }, { jobId: job.id });
  t.shots.push(...r.shots);
  const now = store.now();
  t.lastReadbackAt = store.timestamp();
  if (!r.ok || r.partial || !Array.isArray(r.posts)) {
    t.lastError = [t.publishError, r.reason || r.error || 'readback 失败'].filter(Boolean).join('；');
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
  if (!found.length) {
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
  const { id, url, status, publishAt } = found[0];
  t.post = { id: id ?? null, url: url ?? null, status: status ?? 'unknown', publishAt: publishAt ?? null };
  const to = verified(t.post, t, now);
  if (to === 'needs_attention') await attention(store, job, t, t.delivery === 'native' && !Number.isFinite(postTime(publishAt))
    ? '平台定时时间无法读取，请人工核对' : `作品状态或时间不符：${t.post.status}，平台 ${publishAt ?? '未知'}，计划 ${t.scheduleAt ?? '立即'}`);
  else {
    t.lastError = t.state === 'needs_attention' && t.submitEvidence ? t.publishError : null;
    change(store, job, t, 'readback', { to });
  }
  return { ok: to !== 'needs_attention', absent: false };
}

export async function reconcile(store, skip = new Set()) {
  let ok = true;
  const events = store.events();
  for (const job of store.jobs()) {
    for (const t of job.targets) {
      const { mismatch } = inspectReplay(store, job.id, t, events);
      if (mismatch) {
        ok = false;
        await attentionOnce(store, t.platform, mismatch);
        continue;
      }
      if (!pending(t.state) || !available(store, t.platform) || skip.has(`${job.id}/${t.platform}`)) continue;
      const result = await readback(store, job, t);
      if (!result.ok) ok = false;
    }
  }
  return ok;
}
