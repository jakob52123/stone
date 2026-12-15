import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { HOUR } from './time.mjs';

const run = promisify(execFile);

export async function attentionOnce(store, platform, message) {
  const warnings = store.meta.attentionWarnings ??= {};
  for (const [key, time] of Object.entries(warnings)) if (store.now() - time >= 6 * HOUR) delete warnings[key];
  const key = JSON.stringify([platform, message]);
  if (Object.hasOwn(warnings, key)) return;
  warnings[key] = store.now();
  store.saveMeta();
  await notify(store, platform, 'needs_attention', message);
}

// The caller persists the attention item first. A desktop delivery failure must not cause a retry.
export async function notify(store, platform, reason, message) {
  const event = { type: 'notification', platform, reason, message };
  const cmd = process.env.AUTOPUB_NOTIFY_CMD;
  if (!cmd && (process.env.AUTOPUB_RUNNER || process.platform !== 'darwin')) {
    store.event({ ...event, delivered: false });
    return;
  }
  const script = 'on run argv\n display notification (item 1 of argv) with title "autopub"\nend run';
  const text = `${platform} · ${reason}：${message}`;
  const env = { ...process.env };
  delete env.AUTOPUB_ALLOW_LIVE;
  try {
    await run(cmd || '/usr/bin/osascript', cmd ? [text] : ['-e', script, text], { env, timeout: 5000 });
    event.delivered = true;
  } catch { event.delivered = false; }
  store.event(event);
}
