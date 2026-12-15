import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { atomic, locked } from './storage.mjs';
import { configFor, readConfig } from './config.mjs';

// Rechecked by the CLI under its writer lock, before any authorization. This
// also binds the account the desktop actually showed, not just the copy.
export function reviewDigest(job, config, platform) {
  const targets = platform ? job.targets.filter((t) => t.platform === platform) : job.targets;
  const accounts = targets.map((t) => config.platforms[t.platform]?.nickname);
  return createHash('sha256').update(JSON.stringify([{ ...job, targets }, accounts])).digest('hex');
}
const marker = (home) => path.join(home, 'data', 'paused-all');
export const pausedAll = (home) => !!home && existsSync(marker(home));
export function requireUnpaused(home) {
  if (pausedAll(home)) throw Object.assign(new Error('已暂停全部发布和评论回复'), {code:'PAUSED_ALL'});
}
// A running tick has a config snapshot. Never use it to keep sending after
// the owner has revoked auto-reply; a manual reply has its own confirmation.
export function requireAutoReply(home) {
  if (!readConfig(home).commentsAutoReply) {
    throw Object.assign(new Error('自动回复已关闭'), { code:'AUTO_REPLY_OFF' });
  }
}

// Only restrictive changes can race a worker. They touch neither its job
// files nor runtime.json. An adapter already running must finish normally.
export async function setSwitch(home, name, enabled) {
  if (typeof enabled !== 'boolean') throw new Error('开关必须是布尔值');
  const stop = name === 'pausedAll' ? enabled : name === 'commentsAutoReply' && !enabled;
  const apply = () => {
    if (name === 'pausedAll') {
      if (enabled) atomic(marker(home), 'paused\n');
      else rmSync(marker(home), { force: true });
    } else if (name === 'commentsAutoReply') {
      const file = path.join(home, 'config.json');
      const raw = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
      raw.commentsAutoReply = enabled;
      configFor(raw);
      atomic(file, JSON.stringify(raw, null, 2) + '\n');
    } else throw new Error('未知开关');
    const busy = stop && existsSync(path.join(home, 'data/autopub.lock'));
    return { [name]: enabled, ...(busy && { inFlight:true }) };
  };
  if (!stop) return locked(home, apply);
  mkdirSync(path.join(home, 'data'), { recursive:true, mode:0o700 });
  return apply();
}
