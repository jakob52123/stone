import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { available, login, requireLive } from './adapters.mjs';
import { commentMode, runComments } from './comments.mjs';
import { attentionOnce, notify } from './notify.mjs';
import { dispatchDue } from './publish.mjs';
import { reconcile } from './reconcile.mjs';
import { writeReport } from './report.mjs';
import { atomic, eventWriter } from './storage.mjs';
import { HOUR, MINUTE } from './time.mjs';

export function heartbeat(store, ok, error = null) {
  store.meta.lastTick = { at: store.timestamp(), ok, error };
  store.saveMeta();
}

// Error reporting must survive a broken config, job, runtime or unwritable log.
// Each sink is independent; in particular never require a successful write to notify.
function bestEffort(fn) {
  try { return fn(); } catch (e) { console.error(`tick 告警记录失败：${e.message}`); }
}
export async function tickError(home, error, store, now = Date.now, ownsLock = false) {
  const message = error.message || String(error);
  const data = path.join(home, 'data');
  bestEffort(() => mkdirSync(data, { recursive:true, mode:0o700 }));
  const append = eventWriter(home, now);
  const event = row => bestEffort(() => append(row));
  event({ type:'tick_error', message });
  if (store) bestEffort(() => heartbeat(store, false, message));
  else if (ownsLock) bestEffort(() => {
    const file = path.join(data, 'runtime.json');
    const meta = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { logins:{}, paused:{}, lastComments:{} };
    meta.lastTick = { at:new Date(now()).toISOString(), ok:false, error:message };
    atomic(file, JSON.stringify(meta, null, 2) + '\n');
  });
  if (ownsLock && !(store && bestEffort(() => writeReport(store)))) bestEffort(() => {
    const file = path.join(data, 'report.md');
    const last = existsSync(file) ? readFileSync(file, 'utf8').split('<!-- previous report -->\n').at(-1) : '';
    atomic(file, `# autopub · 上次 tick ${new Date(now()).toISOString()} 失败\n\n## 要你处理\n\n- tick_error：${message.replace(/[\r\n]/g, ' ')}\n\n以下为旧报告，非最新状态。\n<!-- previous report -->\n${last}`);
  });
  const file = path.join(data, 'tick-error.json');
  const recent = bestEffort(() => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).filter(r => now() - r.at < 6 * HOUR) : []) ?? [];
  if (recent.some(r => r.message === message)) return;
  await notify({ event }, 'tick', 'needs_attention', message);
  bestEffort(() => atomic(file, JSON.stringify([...recent, { at:now(), message }]) + '\n'));
}

export async function tick(store, live) {
  if (live) requireLive(live);
  const enabled = Object.keys(store.config.platforms);
  store.tickSkipped = new Set();
  for (const platform of enabled) {
    const account = store.config.platforms[platform];
    if (!account.enabled || account.nickname.trim()) continue;
    store.tickSkipped.add(platform);
    await attentionOnce(store, platform, `未配置 platforms.${platform}.nickname，tick 跳过该平台`);
  }
  const dispatched = await dispatchDue(store, live);
  // Newly dispatched jobs have already had their first readback in send().
  let ok = await reconcile(store, dispatched.attempted) && dispatched.ok && !store.tickSkipped.size;
  for (const platform of enabled) {
    if (!available(store, platform)) continue;
    const last = store.meta.lastComments[`${platform}/${commentMode(store, live)}`];
    if (!last || store.now() - Date.parse(last) >= store.config.commentsIntervalMinutes * MINUTE) {
      if (!await runComments(store, { platform, live, scheduled:true })) ok = false;
      if (!(await dispatchDue(store, live, dispatched.attempted)).ok) ok = false;
    }
  }
  for (const platform of enabled) {
    if (!available(store, platform)) continue;
    const last = store.meta.logins[platform]?.at;
    if ((!last || store.now() - Date.parse(last) >= 6 * HOUR) && !await login(store, platform)) ok = false;
  }
  return ok;
}
