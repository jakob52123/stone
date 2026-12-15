import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { requireUnpaused } from './app-controls.mjs';
import { bj, MINUTE } from './time.mjs';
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

// One publish owns this marker under the core's per-home lock. The adapter writes
// one complete line: ISO write time, a space, and the screenshot path.
export async function withKuaishouScan(store, run) {
  const file = path.resolve(store.home, 'data', 'need-scan-kuaishou');
  rmSync(file, { force: true });
  let delivery;
  const timer = setInterval(() => {
    let line;
    try { line = readFileSync(file, 'utf8'); }
    catch (e) {
      if (e.code !== 'ENOENT') console.error('读取快手扫码标记失败：', e.message);
      return;
    }
    const match = /^(\S+) (.*)\n$/.exec(line);
    const at = Date.parse(match?.[1]);
    if (!Number.isFinite(at)) return; // Empty or still being written; try again.
    clearInterval(timer);
    const nickname = store.config.platforms.kuaishou.nickname;
    const account = nickname ? `已登录「${nickname}」的` : '与电脑端同一账号的';
    const until = bj(at + 15 * MINUTE).slice(-5);
    const message = `快手上传要扫码验证：到电脑前打开 Ego Lite 里「autopub kuaishou publish」那一页，用${account}快手 App 扫一扫（首页左上角 → 更多 → 扫一扫）。请在北京时间 ${until} 前完成；如果页面已交接，请先核对任务状态。截图：${match[2] || '未保存'}`;
    // Never queue an expired QR prompt for the next tick. notify still records failures.
    delivery = notify(store, 'kuaishou', '上传扫码', message, { queue: false })
      .catch(e => console.error('记录快手扫码通知失败：', e.message));
  }, 3000);
  try {
    return await run(file);
  } finally {
    clearInterval(timer);
    try { rmSync(file, { force: true }); }
    catch (e) { console.error('清理快手扫码标记失败：', e.message); } // Preserve the publish result.
    await delivery;
  }
}

export async function call(store, platform, action, params, { live = false, jobId, pauseContext, beforeClick } = {}) {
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
    if (params.mode === 'live') requireUnpaused(store.home);
    // No await between this check and the durable begin/sending marker.
    if (beforeClick) { try { beforeClick(); } catch(e) { e.markerFailed = true; throw e; } }
    const run = extra => runAdapter(platform, action, { ...params, expectedNickname, shotDir, ...extra }, { live: live && params.mode === 'live' });
    r = platform === 'kuaishou' && action === 'publish'
      ? await withKuaishouScan(store, needScanFile => run({ needScanFile }))
      : await run();
    if (typeof r?.ok !== 'boolean') throw new Error('适配器没有返回合法结果');
  } catch (e) {
    if (e.markerFailed) throw e;
    r = e.code === 'PAUSED_ALL' ? {ok:false,status:'failed',attempted:false,pausedBeforeClick:true,error:e.message} : { ok: false, status: 'runner_error', error: e.message };
  }
  r.shots = Array.isArray(r.shots) ? r.shots.filter(s => typeof s === 'string') : [];
  if (action === 'publish' && params.mode === 'live' && r.attempted !== false && r.status === 'needs_user' && !r.reason?.includes('勿再点发表')) {
    r.reason = `已点击发表一次，请先到内容管理核对，勿再点发表；${r.reason || r.error || '请接管验证'}`;
  }
  if (action === 'reply' && params.mode === 'live' && r.attempted !== false && r.status === 'needs_user' && !r.reason?.includes('勿再点发送')) {
    r.reason = `已点击发送一次，请先到评论管理核对是否已回复，勿再点发送；${r.reason || r.error || '请接管验证'}`;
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
  const checkDraft = ['douyin', 'kuaishou'].includes(platform) && (hold?.kind === 'draft' || /草稿|续编|继续编辑/.test(hold?.message || ''));
  const r = await call(store, platform, 'login', { checkDraft });
  if (checkDraft && r.ok && r.draftBlocked !== false) {
    r.ok = false;
    r.reason = platform === 'kuaishou'
      ? '快手仍有继续编辑提示或未确认草稿槽为空，请本人核对上传页，保持暂停'
      : '抖音仍有续编提示或未确认草稿槽为空，请本人核对上传页，保持暂停';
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
