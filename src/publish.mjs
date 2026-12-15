import { available, call, login, pause, requireAvailable, requireLive, requireNickname } from './adapters.mjs';
import { pausedAll, requireUnpaused } from './app-controls.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { lintCopy } from './copy/lint.mjs';
import { findDuplicate } from './jobs.mjs';
import { mediaFor, mediaMatches, permissionAdvice, protectedMedia } from './media.mjs';
import { attentionOnce, notify } from './notify.mjs';
import { change, readback, rememberPublish } from './reconcile.mjs';
import { checkedReplay, inspectReplay } from './state.mjs';
import { bj, delivery, MINUTE, parseSchedule } from './time.mjs';

const changedMedia = '视频/封面在 dry-run 后被改动，拒绝发送，请重新 dry-run';
const changedCopy = '文案或发布参数在 dry-run 后发生变化，请重新 dry-run 和授权';
export const localWindow = 30 * MINUTE;
const grace = 30 * MINUTE;

function copyDigest({ aiDeclared, video, cover }, { title, desc, tags, visibility, scheduleAt, platformExtra }) {
  const copy = { title, desc, tags, visibility, scheduleAt, platformExtra, aiDeclared, video, cover };
  return createHash('sha256').update(JSON.stringify(copy)).digest('hex');
}
const tooLate = '定时迟到，已过发送窗口或不足 10 分钟，未上传；请本人核对，未开始的目标先 job cancel，再仅为该平台改时间新建';

function authDigest(job, t) {
  const { delivery, scheduleAt, platform, authorizedNickname, authorizedAt } = t;
  const fields = { copyDigest: copyDigest(job, t), delivery, scheduleAt, platform,
    allowDuplicate: typeof job.allowDuplicate === 'boolean' ? job.allowDuplicate : job.allowDuplicate?.[platform] ?? false,
    authorizedNickname, authorizedAt };
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex');
}

export const retryAdvice = (job,t) => `账号或授权参数已变更，不能重试；本人核对后 job cancel ${job.id} --platform ${t.platform}，再改时间新建`;
async function authorized(store, job, t) {
  if (t.state === 'needs_attention' && (t.holdReason || copyDigest(job,t) !== t.dryRun?.copyDigest || authDigest(job,t) !== t.authDigest ||
      store.config.platforms[t.platform]?.nickname !== t.authorizedNickname)) throw new Error(retryAdvice(job,t));
  if (t.holdReason) return false;
  if (copyDigest(job, t) !== t.dryRun?.copyDigest || authDigest(job, t) !== t.authDigest ||
      !['local', 'native', 'immediate'].includes(t.delivery) || (t.delivery === 'immediate') !== (t.scheduleAt === null)) {
    return hold(store, job, t, changedCopy, 'copy_changed');
  }
  if (store.config.platforms[t.platform]?.nickname !== t.authorizedNickname) {
    return hold(store, job, t, '配置账号与授权账号不符，请重新 dry-run 和授权', 'account_changed');
  }
  return true;
}
const kindFor = (store, t) => delivery(t.scheduleAt, store.now(), store.config.platforms[t.platform].scheduleDays);

function parameters(job, t, mode, kind) {
  return {
    expectedNickname: t.authorizedNickname, jobId: job.id, video: job.video, cover: job.cover, aiDeclared: job.aiDeclared,
    title: t.title, desc: t.desc, tags: t.tags, visibility: t.visibility, platformExtra: t.platformExtra,
    scheduleAt: kind === 'native' ? t.scheduleAt : null, mode,
    notAfter: kind === 'local' ? parseSchedule(t.scheduleAt) + grace : null,
  };
}

function verifiedForm(t, params, filled) {
  if (!['title', 'desc', 'visibility', 'aiDeclared', 'scheduleAt'].every(k => filled?.[k] === params[k]) ||
      JSON.stringify(filled.tags) !== JSON.stringify(params.tags)) return false;
  if (params.cover && filled.cover !== 'custom') return false;
  if (t.platform === 'douyin') return filled.location === '' && filled.sync === '不同时发布' && filled.account === 'ok';
  if (t.platform === 'xiaohongshu') return filled.account === 'ok';
  if (t.platform === 'tencent') return ['', '不显示位置'].includes(filled.location) && filled.shortTitle === params.platformExtra.shortTitle;
  if (t.platform === 'bilibili') {
    const { category, tid } = params.platformExtra;
    return category ? filled.category === category : filled.tid === tid;
  }
  if (t.platform === 'kuaishou') return filled.location === '' && filled.sync === '关闭' && filled.account === 'ok' && filled.sameCity === false;
  return true;
}

async function dryRun(store, job, t) {
  const media = mediaFor(job);
  const duplicate = findDuplicate(store, job, t, media.video);
  if (duplicate) throw new Error(duplicate);
  const kind = kindFor(store, t);
  const params = parameters(job, t, 'dry-run', kind);
  // The marker is the description's first line on Tencent; never replace the real short title.
  const prefix = 'autopub-dryrun-';
  const limits = store.config.platforms[t.platform];
  const markerMax = limits.shortTitleMin ? limits.descMax : limits.titleMax ?? limits.descMax;
  const space = markerMax - prefix.length;
  if (space < 5) throw new Error('标题上限不足以容纳安全的 dry-run 标题');
  const stamp = space < 13 ? Math.floor(store.now() / 1000) : store.now();
  params.title = prefix + String(stamp).slice(-space);
  const r = await call(store, t.platform, 'publish', params);
  t.shots.push(...r.shots);
  t.dryRun = { at: store.timestamp(), delivery: kind, title: params.title, filled: r.filled, draftLeft: r.draftLeft };
  if (t.platform === 'douyin' && (r.draftLeft === true || r.draftBlocked === true)) {
    t.lastError = r.reason || r.error || '草稿清理未确认';
    store.saveJob(job);
    await pause(store, 'douyin', `dry-run 留有草稿 ${params.title} 或续编提示，请到上传页处理后 login --platform douyin 解除；${t.lastError}`, r.shots, 'draft');
    return false;
  }
  if (t.platform === 'kuaishou' && (r.draftLeft === true || r.draftBlocked === true)) {
    t.lastError = r.reason || r.error || '草稿清理未确认';
    store.saveJob(job);
    await pause(store, 'kuaishou', `dry-run 留有继续编辑提示 ${params.title}，请到上传页处理后 login --platform kuaishou 解除；${t.lastError}`, r.shots, 'draft');
    return false;
  }
  if (r.ok && r.status === 'dry_run_filled' && verifiedForm(t, params, r.filled) && r.shots.length && r.draftLeft === false) {
    if (mediaMatches(job, media)) {
      t.dryRun.media = media;
      t.dryRun.copyDigest = copyDigest(job, t);
      t.lastError = null;
      change(store, job, t, 'dry_ok');
      return true;
    }
    t.lastError = '预填期间媒体发生变化，请重新 dry-run';
  } else t.lastError = r.reason || r.error || (r.draftLeft ? '平台留下了草稿，请人工查看' : 'dry-run 未确认字段、截图或草稿清理');
  store.saveJob(job);
  return false;
}

async function checkAccount(store, job, t) {
  requireNickname(store, t.platform);
  requireUnpaused(store.home);
  if (await login(store, t.platform)) return true;
  t.lastError = '发布前账号核对失败';
  store.saveJob(job);
  return false; // login already persisted the pause and sent the notification
}

async function hold(store, job, t, message, reason = 'overdue', notifyPaused = false) {
  if (!t.holdReason) {
    if (reason === 'overdue' && t.lastError?.startsWith('发布前回读失败')) message += `（此前：${t.lastError}）`;
    t.holdReason = reason;
    t.lastError = message;
    store.saveJob(job);
    if (notifyPaused || available(store, t.platform)) await notify(store, t.platform, 'needs_attention', `${job.id} ${t.title}：${message}`);
  }
  return false;
}

// An interrupted native authorization can move to local, never the reverse.
function due(store, job, t) {
  // Only called after authorized(); never sign an unverified queue entry.
  if (t.delivery === 'immediate') return t.scheduleAt === null;
  if (t.delivery === 'native' && kindFor(store, t) !== 'native') {
    t.delivery = 'local';
    t.authDigest = authDigest(job, t);
    store.saveJob(job);
  }
  return t.delivery === 'native' || (t.delivery === 'local' && store.now() >= parseSchedule(t.scheduleAt));
}
function overdue(store, t) {
  const base = t.scheduleAt ? parseSchedule(t.scheduleAt) : Date.parse(t.authorizedAt);
  return !Number.isFinite(base) || store.now() - base > grace - (t.delivery === 'local' ? 10 * MINUTE : 0);
}

// No adapter calls while another home owns the browser.
export async function blockedQueue(store, owner, age) {
  const events = store.events();
  for (const job of store.jobs()) for (const t of job.targets) {
    if (t.state !== 'queued' || t.delivery !== 'local' || t.holdReason || t.attemptAt) continue;
    const facts = inspectReplay(store, job.id, t, events);
    if (facts.mismatch || facts.begun || facts.attempted || facts.post || facts.ambiguous) continue;
    if (overdue(store, t)) await hold(store, job, t, tooLate, 'overdue', true);
    else if (store.now() >= parseSchedule(t.scheduleAt) && age > store.config.tickMinutes * MINUTE) {
      await attentionOnce(store,t.platform,`${job.id} 本机定时 ${t.scheduleAt} 到点，但浏览器被 ${owner} 占用`);
    }
  }
}

async function warnOnce(store, job, t, error) {
  const first = !t.lastError?.startsWith('发布前回读失败');
  t.lastError = error;
  store.saveJob(job);
  if (first && available(store, t.platform)) {
    await notify(store, t.platform, 'needs_attention', `${job.id} 本机定时 ${t.scheduleAt.slice(-5)} ${error}，将在下一次 tick 重试`);
  }
}

async function checkPlatformPosts(store, job, t) {
  if (!['douyin', 'tencent', 'kuaishou'].includes(t.platform)) return true;
  // Same title and 72h window as reconcile, but not a reconciliation attempt or a retry proof.
  const r = await call(store, t.platform, 'readback', { title: t.title, sinceHours: 72 }, { jobId: job.id });
  t.shots.push(...r.shots);
  if (!r.ok || r.partial || !Array.isArray(r.posts) || r.posts.some(p => typeof p?.title !== 'string')) {
    const error = `发布前回读失败：${r.reason || r.error || '作品列表不完整'}`;
    if (t.delivery === 'local') {
      await warnOnce(store, job, t, error);
      return false;
    }
    return hold(store, job, t, `${error}，请重新 dry-run 和授权`, 'readback_failed');
  }
  if (!r.posts.some(p => p.title.trim() === t.title)) return true;
  t.lastError = '平台上 72 小时内已有同标题作品';
  t.attempted = false;
  change(store, job, t, 'duplicate');
  await notify(store, t.platform, 'needs_attention', `${job.id} ${t.title}：${t.lastError}`);
  return false;
}

// Authorization has already been saved. Persist the irreversible boundary BEFORE starting the adapter.
async function send(store, job, t, live) {
  requireLive(live);
  requireAvailable(store, t.platform);
  const facts = checkedReplay(store, job.id, t);
  if (facts.state !== 'queued' || facts.begun || facts.attempted || facts.post || facts.ambiguous) {
    return hold(store, job, t, '事件显示该目标曾开始或点过发布，拒绝发送，请人工核对', 'replay_conflict');
  }
  if (!await authorized(store, job, t)) return false;
  const lint = lintCopy([{ ...t, aiDeclared: job.aiDeclared }], { limits: store.config.platforms });
  if (!lint.ok) return hold(store, job, t, `文案校验失败：${lint.issues.map(i => i.reason).join('；')}，请重新 dry-run 和授权`, 'copy_changed');
  const duplicate = findDuplicate(store, job, t);
  if (duplicate) return hold(store, job, t, duplicate, 'duplicate');
  requireUnpaused(store.home);
  if (!await checkPlatformPosts(store, job, t)) return false;
  try {
    if (!mediaMatches(job, t.dryRun?.media)) return hold(store, job, t, changedMedia, 'media_changed');
  } catch (error) {
    if (!['EPERM', 'EACCES'].includes(error.code)) throw error;
    return hold(store, job, t, `tick 进程无法读取 ${error.path ?? job.video}（${error.code}）。多半是 launchd 下的 node 无读取权限；请把成片放到非受保护目录（或给 node 完全磁盘访问），该定时已过点，请本人核对后 job cancel ${job.id} --platform ${t.platform}，用新路径、未来时间新建、预填、授权`, 'media_unreadable');
  }
  // The login, readback and hashing also take time. Recheck both boundaries just before begin.
  if (!due(store, job, t)) return true;
  if (overdue(store, t)) return hold(store, job, t, tooLate);
  requireUnpaused(store.home);
  const r = await call(store, t.platform, 'publish', parameters(job, t, 'live', t.delivery), { live, beforeClick() {
    t.attemptAt = store.timestamp();
    t.misses = 0; t.firstMissAt = null; t.lastError = null;
    change(store, job, t, 'begin');
  } });
  if (r.pausedBeforeClick) throw Object.assign(Error(r.error), { code:'PAUSED_ALL' });
  t.shots.push(...r.shots);
  const submitted = r.ok && r.status === 'submitted' && ([r.evidence?.url, r.evidence?.message, r.evidence?.id]
    .some(s => typeof s === 'string' && s.trim()) || Number.isSafeInteger(r.evidence?.id));
  rememberPublish(t, r);
  change(store, job, t, submitted ? 'evidence' : 'uncertain');
  if (t.platform === 'douyin' && (r.draftLeft === true || r.draftBlocked === true)) {
    const context = r.needsPause ? `${t.publishError}；` : '';
    await pause(store, 'douyin', `${context}抖音留有未发布草稿，请到上传页核对处理后 login --platform douyin 解除`, r.shots, 'draft');
  } else if (t.platform === 'kuaishou' && (r.draftLeft === true || r.draftBlocked === true)) {
    const context = r.needsPause ? `${t.publishError}；` : '';
    await pause(store, 'kuaishou', `${context}快手留有未发布草稿或继续编辑提示，请到上传页核对处理后 login --platform kuaishou 解除`, r.shots, 'draft');
  } else if (r.needsPause) await pause(store, t.platform, t.publishError, r.shots);
  const warnings = [];
  if (r.status === 'failed' && r.attempted === false) warnings.push(`未点击发布：${t.publishError}`);
  if (t.platform === 'douyin' && r.draftLeft) warnings.push('抖音留有未发布草稿，放弃后才能再发');
  if (t.platform === 'kuaishou' && r.draftLeft) warnings.push('快手留有未发布草稿，放弃后才能再发');
  if (warnings.length) await notify(store, t.platform, 'needs_attention', `${job.id} ${t.title}：${warnings.join('；')}`);
  if (!available(store, t.platform)) return false;
  requireUnpaused(store.home);
  const result = await readback(store, job, t);
  return result.ok && t.state !== 'unknown' && t.state !== 'needs_attention';
}

function checkExpiry(store, t) {
  if (t.scheduleAt && parseSchedule(t.scheduleAt) <= store.now()) throw new Error('定时已过期，拒绝授权，请重新确认时间');
}

async function authorize(store, job, t, live, proof) {
  requireLive(live);
  const duplicate = findDuplicate(store, job, t);
  if (duplicate) throw new Error(duplicate);
  if (t.holdReason) return false;
  if (copyDigest(job, t) !== t.dryRun?.copyDigest) return hold(store, job, t, changedCopy, 'copy_changed');
  checkExpiry(store, t);
  if (!await checkAccount(store, job, t)) return false;
  requireUnpaused(store.home);
  checkExpiry(store, t);
  if (proof || kindFor(store, t) !== 'local') guardLocal(store);
  if (proof) {
    (t.priorAttempts ??= []).push(t.attemptAt);
    t.attemptAt = null;
  }
  t.delivery = kindFor(store, t);
  if (t.delivery === 'local' && !(store.now() - Date.parse(store.meta.lastTick?.at) <= 2 * store.config.tickMinutes * MINUTE)) {
    console.error('提醒：没有新近的 live tick 心跳，请检查 launchd；本机定时仍会入队');
  }
  if (t.delivery === 'local') for (const file of protectedMedia(t.dryRun.media)) {
    console.error(`提醒：tick 进程可能无法读取 ${file}。${permissionAdvice}`);
  }
  t.authorizedAt = store.timestamp();
  t.authorizedNickname = store.config.platforms[t.platform].nickname;
  t.authDigest = authDigest(job, t);
  t.lastError = null;
  change(store, job, t, proof ? 'retry' : 'authorize', proof);
  return t.delivery === 'local' || send(store, job, t, live);
}

export function nextLocal(store) {
  if (pausedAll(store.home)) return Infinity;
  let next = Infinity;
  const events = store.events();
  for (const job of store.jobs()) for (const t of job.targets) {
    if (t.state === 'queued' && t.delivery === 'local' && !t.holdReason && available(store, t.platform) &&
        !inspectReplay(store, job.id, t, events).mismatch) {
      next = Math.min(next, parseSchedule(t.scheduleAt));
    }
  }
  return next;
}

export function guardLocal(store, next = nextLocal(store)) {
  const now = store.now();
  if (next - now > localWindow) return;
  const message = next <= now
    ? `有本机定时 ${bj(next).slice(-5)} 已到点但尚未发送（请确认 tick 在运行），请稍后再试`
    : `${Math.ceil((next - now) / MINUTE)} 分钟后有本机定时，请稍后再试`;
  throw Object.assign(new Error(message), { code:'LOCAL_WINDOW' });
}

// The panel reviews whole jobs. On a separate review request, move only an
// untouched prefill to a new job, under the writer lock. No authorization is
// copied. Save the successor first: even a crash leaves duplicate checks on.
export function splitReviewTarget(store, job, platform) {
  const t = job.targets.find(x => x.platform === platform);
  if (t?.state !== 'dry_run_ok' || t.holdReason || !job.targets.some(x => !['dry_run_ok', 'cancelled', 'planned'].includes(x.state))) return;
  const events = store.events(), facts = checkedReplay(store, job.id, t, events);
  if (facts.begun || facts.attempted || facts.post || facts.ambiguous || t.attemptAt || t.authorizedAt ||
      t.authDigest || !t.shots?.length || copyDigest(job, t) !== t.dryRun?.copyDigest) throw Error('预填已变更');
  const duplicate = findDuplicate(store, job, t);
  if (duplicate) throw Error(duplicate);
  const created = events.find(e => e.type === 'created' && e.jobId === job.id);
  const allowDuplicate = created?.allowDuplicate?.[platform] === true ? { [platform]:true } : {};
  const id = `job-${randomUUID()}`, target = { ...t, state:'planned' };
  const { video, cover, aiDeclared, videoIdentity } = job;
  const next = { id, createdAt:store.timestamp(), video, cover, aiDeclared, videoIdentity, allowDuplicate, targets:[target] };
  store.saveJob(next);
  store.event({ type:'created', jobId:id, splitFrom:job.id, allowDuplicate, videoIdentity:job.videoIdentity, titles:{ [platform]:t.title } });
  change(store, next, target, 'dry_ok');
  change(store, job, t, 'cancel');
  return id;
}

export async function publish(store, job, { platform, live }) {
  if (live) { requireLive(live); requireUnpaused(store.home); }
  const targets = job.targets.filter(t => !platform || t.platform === platform);
  if (!targets.length) throw new Error('任务不包含指定平台');
  const events = store.events();
  for (const t of targets) checkedReplay(store, job.id, t, events);
  if (!live) guardLocal(store);
  if (!live && job.aiDeclared !== true) throw new Error('aiDeclared 必须为 true');
  for (const t of targets) {
    if (live) requireNickname(store, t.platform);
    requireAvailable(store, t.platform);
    const canRefresh = !live && ['dry_run_ok', 'queued'].includes(t.state) &&
      ['media_changed', 'media_unreadable', 'copy_changed', 'account_changed', 'readback_failed'].includes(t.holdReason) && !t.attemptAt;
    if (t.state !== (live ? 'dry_run_ok' : 'planned') && !canRefresh) {
      throw new Error(`${t.platform} ${t.state} 禁止发布，请核对 status 或 reconcile`);
    }
    if (live && copyDigest(job, t) === t.dryRun?.copyDigest) checkExpiry(store, t);
  }
  const duplicate = findDuplicate(store, job, targets);
  if (duplicate) throw new Error(duplicate);
  // Queue this batch's local schedules first, independent of spec order.
  // A window rejection applies only to the affected target, not its peers.
  const results = [];
  if (live) targets.sort((a, b) => Number(kindFor(store, b) === 'local') - Number(kindFor(store, a) === 'local'));
  for (const t of targets) {
    if (live) {
      requireUnpaused(store.home);
      let ok = false, deferred = false;
      try {
        if (kindFor(store, t) !== 'local') guardLocal(store);
        ok = await authorize(store, job, t, live);
      } catch (error) {
        if (error.code !== 'LOCAL_WINDOW') throw error;
        deferred = true;
        console.error(`${t.platform}: ${error.message}`);
      }
      results.push({ platform:t.platform, state:t.state, ok, deferred });
      continue;
    }
    guardLocal(store);
    if (t.holdReason) {
      delete t.holdReason;
      delete t.authorizedAt;
      delete t.authorizedNickname;
      delete t.authDigest;
      delete t.delivery;
      change(store, job, t, 'invalidate_media'); // revoke before any new upload
    }
    results.push({ ok:await dryRun(store, job, t) });
  }
  if (live) console.log('AUTOPUB_TARGETS ' + JSON.stringify(results));
  return results.every(r => r.ok);
}

export async function retry(store, job, { platform, force, live }) {
  if (live) requireUnpaused(store.home);
  if (!force || !platform) throw new Error('retry 需要 --platform 和 --force');
  if (live) requireLive(live);
  const t = job.targets.find(t => t.platform === platform);
  if (!t) throw new Error('任务不包含指定平台');
  const facts = checkedReplay(store, job.id, t);
  requireAvailable(store, platform);
  if (facts.state !== 'needs_attention' || facts.post || facts.ambiguous || (live && facts.attempted)) {
    throw new Error('仅 needs_attention 且从未命中、无歧义的目标可检查；已提交、可能点过发布或点击后交接的目标禁止重发');
  }
  if (live) guardLocal(store);
  if (live && !await authorized(store, job, t)) return false;
  if (live) {
    requireNickname(store, platform);
    const duplicate = findDuplicate(store, job, t);
    if (duplicate) throw new Error(duplicate);
    checkExpiry(store, t);
  }
  if (live) requireUnpaused(store.home);
  const { absent, ok } = await readback(store, job, t);
  if (!live && ok && t.state.startsWith('verified_')) return true;
  if (!absent) throw new Error('未确认作品不存在，拒绝重试');
  if (!live) return true; // a live retry must obtain its own fresh proof
  guardLocal(store);
  return authorize(store, job, t, live, { force, absent });
}

export async function dispatchDue(store, live, attempted = new Set()) {
  let ok = true;
  if (!live) return { attempted, ok };
  requireLive(live);
  const jobs = store.jobs(), events = store.events();
  const queue = [];
  for (const job of jobs) for (const t of job.targets) {
    const facts = inspectReplay(store, job.id, t, events);
    if (facts.mismatch) {
      ok = false;
      await attentionOnce(store, t.platform, facts.mismatch);
    } else if (t.state === 'queued') queue.push({ job, t, facts });
  }
  queue.sort((a, b) => String(a.t.scheduleAt ?? '').localeCompare(String(b.t.scheduleAt ?? '')));
  for (const { job, t, facts } of queue) {
    requireUnpaused(store.home);
    if (store.tickSkipped?.has(t.platform)) {
      // A removed nickname still invalidates the prior grant; no browser calls on this platform.
      if (t.authorizedNickname) await authorized(store, job, t);
      continue;
    }
    if (!available(store, t.platform) || attempted.has(`${job.id}/${t.platform}`)) continue;
    if (t.holdReason) { ok = false; continue; }
    if (facts.begun || facts.attempted || facts.post || facts.ambiguous) {
      ok = await hold(store, job, t, '事件显示该目标曾开始或点过发布，拒绝发送，请人工核对', 'replay_conflict');
      continue;
    }
    if (!t.authDigest && !t.authorizedAt && t.delivery === 'immediate' && t.scheduleAt === null) { ok = await hold(store, job, t, tooLate); continue; }
    if (!await authorized(store, job, t)) { ok = false; continue; }
    if (!due(store, job, t)) continue;
    if (overdue(store, t)) { ok = await hold(store, job, t, tooLate); continue; }
    if (!await checkAccount(store, job, t)) { ok = false; continue; }
    attempted.add(`${job.id}/${t.platform}`);
    if (!await send(store, job, t, live)) ok = false;
  }
  return { attempted, ok };
}
