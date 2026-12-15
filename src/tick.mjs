import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { available, login, requireLive } from './adapters.mjs';
import { commentMode, runComments } from './comments.mjs';
import { emergencyQuietHours } from './config.mjs';
import { attentionOnce, notify } from './notify.mjs';
import { fileWarnings } from './jobs.mjs';
import { blockedQueue, dispatchDue } from './publish.mjs';
import { reconcile } from './reconcile.mjs';
import { writeReport } from './report.mjs';
import { atomic, eventWriter } from './storage.mjs';
import { pausedAll, requireUnpaused } from './app-controls.mjs';
import { HOUR, MINUTE } from './time.mjs';

export function heartbeat(store, live, ok, error = null) {
  store.meta[live ? 'lastTick' : 'lastDryTick'] = { at: store.timestamp(), ok, error };
  store.saveMeta();
}

// Error reporting must survive a broken config, job, runtime or unwritable log.
// Each sink is independent; in particular never require a successful write to notify.
function bestEffort(fn) {
  try { return fn(); } catch (e) { console.error(`tick 告警记录失败：${e.message}`); }
}
export async function tickError(home, error, store, now = Date.now, ownsLock = false, live = false) {
  const message = error.message || String(error);
  const data = path.join(home, 'data');
  bestEffort(() => mkdirSync(data, { recursive:true, mode:0o700 }));
  const append = eventWriter(home, now);
  const event = row => bestEffort(() => append(row));
  event({ type:'tick_error', message });
  let sink = store ?? {event};
  if (!store && ownsLock) bestEffort(() => {
    const file = path.join(data, 'runtime.json');
    const meta = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { logins:{}, paused:{}, lastComments:{} };
    sink = { meta, event, timestamp:()=>new Date(now()).toISOString(), saveMeta:()=>bestEffort(()=>atomic(file, JSON.stringify(meta, null, 2) + '\n')) };
  });
  if (sink.meta) bestEffort(() => heartbeat(sink, live, false, message));
  const file = path.join(data, 'tick-error.json');
  const recent = bestEffort(() => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).filter(r => now() - r.at < 6 * HOUR) : []) ?? [];
  if (!recent.some(r => r.message === message)) {
    const config = sink.config ?? { quietHours: emergencyQuietHours(home) };
    const result = await notify({...sink,config,now,event,saveMeta:()=>bestEffort(()=>sink.saveMeta())}, 'tick', 'needs_attention', message, {queue:false});
    if (result.delivered) bestEffort(() => atomic(file, JSON.stringify([...recent, { at:now(), message }]) + '\n'));
  }
  if (ownsLock && !(store && bestEffort(() => writeReport(store)))) bestEffort(() => {
    const file = path.join(data, 'report.md');
    const last = existsSync(file) ? readFileSync(file, 'utf8').split('<!-- previous report -->\n').at(-1) : '';
    const failures = sink.meta?.notifyFailures;
    const delivery = failures ? `\n- 通知命令失败 ${failures.count} 次：${failures.error}` : '';
    atomic(file, `# autopub · 上次 tick ${new Date(now()).toISOString()} 失败\n\n## 要你处理\n\n- tick_error：${message.replace(/[\r\n]/g, ' ')}${delivery}\n\n以下为旧报告，非最新状态。\n<!-- previous report -->\n${last}`);
  });
}

export async function browserBusy(store, error, live) {
  if (live && pausedAll(store.home)) return;
  const owner = error.owner ?? {}, key = `${owner.pid}/${owner.startedAt}`;
  const busy = store.meta.browserBusy?.key === key ? store.meta.browserBusy : {key, since:store.now(), count:0};
  busy.count++; store.meta.browserBusy = busy; store.saveMeta();
  const age = Math.max(store.now()-busy.since, Date.now() - (Date.parse(owner.startedAt) || Date.now()));
  const label = `pid ${owner.pid ?? '未知'}（自 ${owner.startedAt ?? '未知时间'} 起）`;
  if (age > HOUR || store.now()-busy.since > 2*store.config.tickMinutes*MINUTE) {
    await attentionOnce(store,'tick',`浏览器锁被 ${label} 占用，tick 已连续跳过 ${busy.count} 轮`, `browser.lock/${key}`);
  }
  if (live && !pausedAll(store.home)) await blockedQueue(store,label,age);
}

export async function tick(store, live) {
  if (live) requireLive(live);
  if (pausedAll(store.home)) return true;
  try {
    return await runTick(store, live);
  } catch (error) {
    // An intentional stop is not a tick failure. Leave outstanding work for
    // the next tick; never throw away a result already returned by an adapter.
    if (['PAUSED_ALL', 'AUTO_REPLY_OFF'].includes(error.code)) return true;
    throw error;
  }
}

async function runTick(store, live) {
  delete store.meta.browserBusy;
  store.roundDrafts = 0;
  for (const warning of fileWarnings(store,store.jobs(),store.events())) await attentionOnce(store,'tick',warning);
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
  const skip = { has(key) {
    requireUnpaused(store.home);
    return dispatched.attempted.has(key);
  } };
  let ok = await reconcile(store, skip) && dispatched.ok && !store.tickSkipped.size;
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
    requireUnpaused(store.home);
    const last = store.meta.logins[platform]?.at;
    if ((!last || store.now() - Date.parse(last) >= 6 * HOUR) && !await login(store, platform)) ok = false;
  }
  return ok;
}
