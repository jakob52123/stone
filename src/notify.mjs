import { spawn } from 'node:child_process';
import { HOUR } from './time.mjs';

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

export async function notify(store, platform, reason, message, { queue = true, run = runChannel } = {}) {
  const cmd = process.env.AUTOPUB_NOTIFY_CMD;
  const text = `${platform} · ${reason}：${message}`;
  const command = cmd ? await run(cmd, [text]) : null;
  const script = 'on run argv\n display notification (item 1 of argv) with title "autopub"\nend run';
  const banner = command?.delivered ? null : process.platform === 'darwin' && !process.env.AUTOPUB_RUNNER
    ? await run('/usr/bin/osascript', ['-e', script, text]) : { delivered:false, error:'当前环境禁用横幅' };
  const delivered = !!(command?.delivered || banner?.delivered);
  const event = { type:'notification', platform, reason, message, command, banner, delivered };
  store.event(event);
  if (store.meta) {
    const key = JSON.stringify([platform, reason, message]);
    if (!delivered) {
      store.meta.notifyFailures = { at:store.timestamp(), error:[command?.error,banner?.error].filter(Boolean).join('；'), count:(store.meta.notifyFailures?.count ?? 0)+1 };
      if (queue) (store.meta.pendingNotifications ??= {})[key] = [platform, reason, message];
    } else if (store.meta.pendingNotifications) delete store.meta.pendingNotifications[key];
    store.saveMeta();
  }
  return event;
}

export async function retryNotifications(store) {
  for (const args of Object.values(store.meta.pendingNotifications ?? {})) await notify(store, ...args);
}
