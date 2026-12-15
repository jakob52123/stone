import path from 'node:path';
import { realpathSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { isObject, platforms } from './config.mjs';
import { checkedReplay, inspectReplay, neverClicked } from './state.mjs';
import { parseSchedule } from './time.mjs';
import { shortTitleFor } from './copy/limits.mjs';
import { lintCopy } from './copy/lint.mjs';
import { fingerprint } from './media.mjs';

export function file(value, field, base = process.cwd()) {
  if (typeof value === 'string' && value.trim()) {
    const name = path.resolve(base, value);
    if (statSync(name, { throwIfNoEntry: false })?.isFile()) return name;
  }
  throw new Error(`${field} 文件不存在或不是普通文件`);
}

export function checkPlatform(config, name) {
  if (typeof name !== 'string' || !platforms.includes(name)) throw new Error(`未知平台 ${name}`);
  const p = config.platforms[name];
  if (!p.enabled) throw new Error(`平台已关闭 ${name}`);
  return p;
}

function onlyFields(obj, fields) {
  if (!isObject(obj) || Object.keys(obj).some(k => !fields.includes(k))) {
    throw new Error(`spec 只接受这些字段: ${fields.join(', ')}`);
  }
}

export function validateSpec(spec, config, now, base = process.cwd()) {
  onlyFields(spec, ['video', 'cover', 'aiDeclared', 'targets']);
  const video = file(spec.video, 'video', base);
  const cover = spec.cover == null ? null : file(spec.cover, 'cover', base);
  const { aiDeclared = true } = spec;
  if (aiDeclared !== true) throw new Error('aiDeclared 必须为 true');
  if (!Array.isArray(spec.targets) || !spec.targets.length) throw new Error('targets 不得为空');
  const seen = new Set(), warnings = [];
  const targets = spec.targets.map(t => {
    onlyFields(t, ['platform', 'title', 'desc', 'tags', 'visibility', 'scheduleAt', 'platformExtra']);
    const { platform, title, desc = '', tags = [], visibility = 'public', scheduleAt = null, platformExtra = {} } = t;
    const p = checkPlatform(config, platform);
    if (seen.has(platform)) throw new Error(`重复平台 ${platform}`);
    seen.add(platform);
    const fields = { platform, title, desc, tags, visibility, platformExtra };
    const lint = lintCopy([{ ...fields, aiDeclared }], { limits: config.platforms });
    if (!lint.ok) throw new Error(lint.issues.map(i => `${platform}.${i.field} ${i.reason}`).join('；'));
    warnings.push(...(lint.warnings ?? []));
    if (platform === 'tencent') fields.platformExtra = { ...platformExtra, shortTitle: shortTitleFor(fields, p) };
    if (scheduleAt !== null && parseSchedule(scheduleAt) <= now) throw new Error('scheduleAt 必须晚于现在（北京时间）');
    return { ...fields, scheduleAt, state: 'planned', shots: [] };
  });
  return { video, cover, aiDeclared, targets, warnings };
}

export function findDuplicate(store, job, targets, video) {
  const created = store.events().find(e => e.type === 'created' && e.jobId === job.id);
  return conflicts(store, job, Array.isArray(targets) ? targets : [targets], created?.allowDuplicate, video);
}

function conflicts(store, job, targets, grants, currentVideo) {
  const messages = [];
  const events = store.events();
  const others = store.jobs().filter(old => old.id !== job.id);
  for (const target of targets) {
    checkedReplay(store, job.id, target, events);
    const video = currentVideo ?? target.dryRun?.media?.video ?? job.videoIdentity;
    for (const old of others) {
      const prev = old.targets.find(t => t.platform === target.platform);
      if (!prev) continue;
      const facts = inspectReplay(store, old.id, prev, events);
      const { state, begun, cancelReason, mismatch } = facts;
      if (!mismatch && !facts.attempted && ((state === 'cancelled' && (cancelReason || !begun)) || (state === 'planned' && !begun))) continue;
      const protectedState = begun || facts.attempted || /^(?:failed$|publishing$|submitted$|unknown$|needs_attention$|verified_)/.test(state);
      const same = sameVideo(old, prev, job, video);
      if (same === null) {
        messages.push(`无法读取 ${old.id}/${target.platform} 的视频，无法排除重复，按受保护冲突处理，请人工核对`);
        continue;
      }
      if (!same && prev.title !== target.title) continue;
      if (mismatch) { messages.push(`${mismatch}，按受保护冲突处理`); continue; }
      if (!protectedState && grants?.[target.platform] === true) continue;
      const label = `${same ? '同一视频' : '同标题'}已有 ${old.id}/${target.platform} 任务（${state}）。publish 不能跳过查重。`;
      const hint = !same ? `此平台已有同标题作品或任务（${state}），请改标题后再建`
        : neverClicked(facts) ? `本人核对后可 job cancel ${old.id} --platform ${target.platform}，再改时间新建`
        : protectedState ? '该视频（同路径或同内容）在此平台可能已经发出或正在核对，autopub 不会再发；如果是新内容，请导出为新文件名再建任务'
        : '被扣的目标先 job cancel；确需未开始的并行任务，由本人确认后用 job create --allow-duplicate <平台> 新建';
      messages.push(label + (state === 'failed' && prev.lastError ? `${prev.lastError}。` : '') + hint);
    }
  }
  return messages.join('；') || null;
}

function sameVideo(old, prev, job, video) {
  try {
    video ??= fingerprint(job.video);
    const saved = prev.dryRun?.media?.video ?? old.videoIdentity;
    if (old.video === job.video || saved?.realpath === video.realpath || saved?.sha256 === video.sha256) return true;
    return statSync(old.video).isFile() &&
      (realpathSync(old.video) === video.realpath || (!saved && fingerprint(old.video).sha256 === video.sha256));
  } catch (error) { return error.code === 'ENOENT' ? false : null; }
}

export function createJob(store, spec, base, { allowDuplicate: requested } = {}) {
  const { warnings, ...validated } = validateSpec(spec, store.config, store.now(), base);
  const { realpath, sha256 } = fingerprint(validated.video);
  const videoIdentity = { realpath, sha256 };
  const names = requested === undefined ? [] : typeof requested === 'string' ? requested.split(',') : [null];
  if (names.some(p => !validated.targets.some(t => t.platform === p)) || new Set(names).size !== names.length) {
    throw new Error('--allow-duplicate 必须点名本任务的平台，不能重复');
  }
  const allowDuplicate = Object.fromEntries(names.map(p => [p, true]));
  const job = { id: `job-${randomUUID()}`, createdAt: store.timestamp(), ...validated, videoIdentity, allowDuplicate };
  const duplicate = conflicts(store, job, job.targets, allowDuplicate);
  if (duplicate) throw new Error(duplicate);
  store.saveJob(job);
  store.event({ type: 'created', jobId: job.id, allowDuplicate });
  return { ...job, warnings };
}
