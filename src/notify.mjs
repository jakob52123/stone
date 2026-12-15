import { spawn } from 'node:child_process';
import { defaults } from './config.mjs';
import { bj, HOUR, nextPublishTime } from './time.mjs';

// Fixed-width wall times sort chronologically. Return the actual end date across midnight.
export function quietUntil(store, now = store.now?.() ?? Date.now()) {
  const hours = store.config?.quietHours ?? defaults.quietHours;
  if (hours === false) return null;
  const [start, end] = hours.split('-');
  const clock = bj(now).slice(-5);
  const quiet = start < end ? start <= clock && clock < end : clock >= start || clock < end;
  return quiet ? nextPublishTime(now, end) : null;
}

// Ignore command output: notification scripts may print credentials or hang on inherited pipes.
export function runChannel(file, args, timeout = 5000, grace = 2000) {
  const env = { ...process.env };
  delete env.AUTOPUB_ALLOW_LIVE;
  return new Promise(resolve => {
    const child = spawn(file, args, { env, stdio:'ignore' });
    let timedOut = false, kill;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      kill = setTimeout(() => child.kill('SIGKILL'), grace);
    }, timeout);
    function finish(error) {
      clearTimeout(timer); clearTimeout(kill);
      resolve(error ? { delivered:false, error } : { delivered:true });
    }
    child.once('error', e => finish(e.code || '启动失败'));
    child.once('exit', (code, signal) => finish(timedOut ? '超时' : code === 0 ? null : `退出 ${signal || code}`));
  });
}

export async function attentionOnce(store, platform, message, identity = message) {
  const warnings = store.meta.attentionWarnings ??= {};
  for (const [key, time] of Object.entries(warnings)) if (store.now() - time >= 6 * HOUR) delete warnings[key];
  const key = JSON.stringify([platform, identity]);
  if (Object.hasOwn(warnings, key)) return;
  if ((await notify(store, platform, 'needs_attention', message, { queue:false })).delivered) {
    warnings[key] = store.now();
    store.saveMeta();
  }
}

function recordFailure(store, error) {
  store.meta.notifyFailures = { at:store.timestamp(), error, count:(store.meta.notifyFailures?.count ?? 0) + 1 };
}

export async function notify(store, platform, reason, message, { queue = true, run = runChannel, test = false } = {}) {
  const cmd = process.env.AUTOPUB_NOTIFY_CMD;
  const text = `${platform} · ${reason}：${message}`;
  const quiet = !test && !!quietUntil(store);
  const command = !quiet && cmd ? await run(cmd, [text]) : null;
  const script = 'on run argv\n display notification (item 1 of argv) with title "autopub"\nend run';
  const banner = command?.delivered ? null : process.platform === 'darwin' && !process.env.AUTOPUB_RUNNER
    ? await run('/usr/bin/osascript', ['-e', script, text]) : { delivered:false, error:'当前环境禁用横幅' };
  const delivered = !!(command?.delivered || banner?.delivered);
  const event = { type:'notification', platform, reason, message, command, banner, delivered };
  if (quiet) Object.assign(event, { quietHours:true, deferred:!!(queue && store.meta) });
  store.event(event);
  if (store.meta) {
    const key = JSON.stringify([platform, reason, message]);
    if (quiet) {
      if (queue) {
        (store.meta.nightNotifications ??= {})[key] = [platform, reason, message];
        // A daytime retry is now represented by the digest, not by both queues.
        if (store.meta.pendingNotifications) delete store.meta.pendingNotifications[key];
      }
    } else if (!delivered) {
      recordFailure(store, [command?.error,banner?.error].filter(Boolean).join('；'));
      if (queue) (store.meta.pendingNotifications ??= {})[key] = [platform, reason, message];
    } else if (store.meta.pendingNotifications) delete store.meta.pendingNotifications[key];
    store.saveMeta();
  }
  return event;
}

function clip(text, limit) {
  if (text.length <= limit) return text;
  return text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '') + '…';
}

function digest(rows) {
  let message = `夜里有 ${rows.length} 条提醒`;
  // Reserve the platform and at least one body character per line before allocating previews.
  let space = 1500 - message.length, shown = 0;
  const omitted = n => `\n另有 ${n} 条，详见事件记录`;
  for (const [platform] of rows) {
    const tail = rows.length - shown - 1;
    if (space < platform.length + 3 + (tail ? omitted(tail).length : 0)) break;
    space -= platform.length + 3;
    shown++;
  }
  const suffix = shown < rows.length ? omitted(rows.length - shown) : '';
  space -= suffix.length;
  for (let i = 0; i < shown; i++) {
    const [platform, , body] = rows[i];
    const preview = clip(body.replace(/[\r\n]+/g, ' '), 1 + Math.floor(space / (shown - i)));
    message += `\n${platform}：${preview}`;
    space -= preview.length - 1;
  }
  return message + suffix;
}

async function flushNight(store) {
  const rows = Object.values(store.meta.nightNotifications ?? {});
  if (!rows.length || quietUntil(store)) return;
  const message = digest(rows);
  const cmd = process.env.AUTOPUB_NOTIFY_CMD;
  const command = cmd ? await runChannel(cmd, [message]) : null;
  const delivered = !!command?.delivered;
  store.event({ type:'notification', platform:'autopub', reason:'night_digest', message, command, banner:null, delivered });
  if (delivered) delete store.meta.nightNotifications;
  else recordFailure(store, command?.error ?? '未配置 AUTOPUB_NOTIFY_CMD');
  store.saveMeta();
}

export async function retryNotifications(store) {
  await flushNight(store);
  for (const args of Object.values(store.meta.pendingNotifications ?? {})) await notify(store, ...args);
}
