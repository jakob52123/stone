import { runAdapter, requireLive } from '../bin/run-adapter.mjs';
import { notify } from './notify.mjs';
import { checkPlatform } from './jobs.mjs';

export { requireLive };

export function available(store, platform) {
  return store.config.platforms[platform]?.enabled && !store.meta.paused[platform] && !store.tickSkipped?.has(platform);
}

export function requireNickname(store, platform) {
  if (!checkPlatform(store.config, platform).nickname.trim()) {
    throw new Error(`先在 ~/.autopub/config.json 填 platforms.${platform}.nickname`);
  }
}

export function requireAvailable(store, platform) {
  checkPlatform(store.config, platform);
  const hold = store.meta.paused[platform];
  if (hold) throw new Error(`${platform} 已暂停：${hold.message}。请先由本人处理，不要直接跑 login`);
}

export async function pause(store, platform, message, shots, kind = store.meta.paused[platform]?.kind) {
  store.meta.paused[platform] = { at: store.timestamp(), message, shots, kind };
  store.saveMeta();
  await notify(store, platform, 'needs_user', message);
}

export async function call(store, platform, action, params, { live = false, jobId, pauseContext } = {}) {
  const { nickname } = checkPlatform(store.config, platform);
  const expectedNickname = action === 'publish' && params.mode === 'live' ? params.expectedNickname : nickname;
  if (action !== 'login') requireAvailable(store, platform);
  if (params.mode === 'live') {
    requireLive(live);
    requireNickname(store, platform);
  }
  const shotDir = store.shotDir();
  const context = { platform, action, jobId: jobId ?? params.jobId, mode: params.mode, shotDir,
    title: params.title, scheduleAt: params.scheduleAt, notAfter: params.notAfter, postId: params.postId, commentId: params.commentId };
  store.event({ type: 'adapter_start', ...context });
  let r;
  try {
    r = await runAdapter(platform, action, { ...params, expectedNickname, shotDir }, { live: live && params.mode === 'live' });
    if (typeof r?.ok !== 'boolean') throw new Error('适配器没有返回合法结果');
  } catch (e) {
    r = { ok: false, status: 'runner_error', error: e.message };
  }
  r.shots = Array.isArray(r.shots) ? r.shots.filter(s => typeof s === 'string') : [];
  if (action === 'publish' && params.mode === 'live' && r.attempted !== false && r.status === 'needs_user' && !r.reason?.includes('勿再点发表')) {
    r.reason = `已点击发表一次，请先到内容管理核对，勿再点发表；${r.reason || r.error || '请接管验证'}`;
  }
  store.event({ type: 'adapter', ...context, ok: r.ok, status: r.status, shots: r.shots, attempted: r.attempted,
    error: r.reason ?? r.error, diagnostics: r.diagnostics, filled: r.filled, draftLeft: r.draftLeft, draftBlocked: r.draftBlocked, evidence: r.evidence, partial: r.partial });
  if (r.status === 'needs_user' || r.accountMismatch) {
    r.ok = false;
    if (action === 'publish' && params.mode === 'live') r.needsPause = true;
    else await pause(store, platform, [r.reason || r.error || '请接管验证', pauseContext].filter(Boolean).join(' · '), r.shots);
  }
  return r;
}

// Only an explicit login re-check can clear a pause. This does not click a login button.
export async function login(store, platform) {
  const { nickname } = checkPlatform(store.config, platform);
  const hold = store.meta.paused[platform];
  const checkDraft = platform === 'douyin' && (hold?.kind === 'draft' || /草稿|续编/.test(hold?.message));
  const r = await call(store, platform, 'login', { checkDraft });
  if (checkDraft && r.ok && r.draftBlocked !== false) {
    r.ok = false;
    r.reason = '抖音仍有续编提示或未确认草稿槽为空，请本人核对上传页，保持暂停';
  }
  const ok = r.ok && r.loggedIn === true && typeof r.nickname === 'string' && r.nickname.trim() !== '' &&
    (!nickname || r.nickname === nickname);
  const message = ok ? '' : r.reason || r.error || (r.loggedIn ? `昵称不符，预期「${nickname}」` : '登录失效或无法核对');
  store.meta.logins[platform] = { at: store.timestamp(), ok, nickname: r.nickname, message, shots: r.shots };
  if (ok) delete store.meta.paused[platform];
  store.saveMeta();
  if (!ok && r.status !== 'needs_user') await pause(store, platform, message, r.shots, checkDraft ? 'draft' : undefined);
  return ok;
}
