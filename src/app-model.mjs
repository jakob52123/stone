import { open, readdir, readFile, stat } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { homedir } from 'node:os';
import { readConfig } from './config.mjs';
import { commentLists } from './comments.mjs';
import { DAY, nextPublishTime, postTime } from './time.mjs';
import { pausedAll } from './app-controls.mjs';

const exec = promisify(execFile);
export const labels = { alma: 'com.autopub.feishu-bridge', tick: 'com.autopub.tick' };
export const names = {
  douyin: '抖音',
  kuaishou: '快手',
  tencent: '视频号',
  xiaohongshu: '小红书',
  bilibili: '哔哩哔哩',
};
const links = {
  douyin: 'https://creator.douyin.com/',
  kuaishou: 'https://cp.kuaishou.com/',
  tencent: 'https://channels.weixin.qq.com/login.html',
  xiaohongshu: 'https://creator.xiaohongshu.com/',
  bilibili: 'https://member.bilibili.com/',
};
const states = {
  planned: '待发',
  dry_run_ok: '预填好了',
  queued: '待发',
  publishing: '正在发送',
  submitted: '已发出',
  unknown: '要你处理',
  needs_attention: '要你处理',
  verified_scheduled: '已排期',
  verified_reviewing: '审核中',
  verified_published: '已公开',
  failed: '失败',
  cancelled: '已取消',
};
async function optional(promise, fallback) {
  try {
    return await promise;
  } catch (e) {
    if (e.code === 'ENOENT') return fallback;
    throw e;
  }
}
const read = (file, fallback) => optional(readFile(file, 'utf8'), fallback);
const iso = (ms) => Number.isFinite(ms) ? new Date(ms).toISOString() : null;
export async function serviceState(key) {
  if (process.platform !== 'darwin') return 'unknown';
  try {
    const { stdout } = await exec(
      '/bin/launchctl',
      ['print', `gui/${process.getuid()}/${labels[key]}`],
      { timeout: 1500 },
    );
    return /state = running/.test(stdout) ||
        key === 'tick' && /state = (not running|waiting)/.test(stdout)
      ? 'running'
      : 'stopped';
  } catch (e) {
    return /could not find service/i.test(e.stderr || '') ? 'stopped' : 'unknown';
  }
}
export async function restart(key, demo) {
  if (!Object.hasOwn(labels, key)) throw new Error('未知服务');
  if (demo) return;
  if (await serviceState(key) !== 'stopped') throw new Error('只能重启已停止的服务');
  await exec('/bin/launchctl', ['kickstart', '-k', `gui/${process.getuid()}/${labels[key]}`], {
    timeout: 5000,
  });
}
// Scan backwards in chunks, including when many non-message lines follow received.
async function lastReceived(file) {
  const fd = await optional(open(file, 'r'), null);
  if (!fd) return null;
  try {
    let pos = (await fd.stat()).size, carry = '';
    while (pos > 0) {
      const n = Math.min(pos, 32768), buf = Buffer.alloc(n);
      pos -= n;
      await fd.read(buf, 0, n, pos);
      const lines = (buf.toString() + carry).split('\n');
      carry = pos ? lines.shift() : '';
      for (const line of lines.reverse()) {
        if (/\breceived\b/.test(line)) {
          const stamp = line.match(
            /^(\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(?:[.,]\d+)?(?:Z|[+-]\d\d:\d\d)?)/,
          )?.[1];
          if (stamp) return iso(Date.parse(stamp.replace(',', '.').replace(' ', 'T')));
        }
      }
    }
    return null;
  } finally {
    await fd.close();
  }
}
export async function services(home, demo) {
  const [alma, tick, lastMessageAt, log] = await Promise.all([
    demo ? 'running' : serviceState('alma'),
    demo ? 'stopped' : serviceState('tick'),
    lastReceived(path.join(demo ? home : path.join(homedir(), '.autopub'), 'bridge/logs/bridge.log')),
    optional(stat(path.join(home, 'logs/tick.log')), null),
  ]);
  return {
    alma: { state: alma, lastMessageAt },
    tick: { state: tick, lastRunAt: log?.size ? log.mtime.toISOString() : null, lastOk: null },
  };
}
export function platformAccounts(config, meta) {
  const accounts = [];
  for (const [platform, cfg] of Object.entries(config.platforms)) {
    if (!cfg.enabled) continue;
    const login = meta.logins?.[platform], hold = meta.paused?.[platform];
    const account = {
      platform,
      name: names[platform],
      nickname: login?.nickname || cfg.nickname,
      status: login?.ok === false ? '登录失效' : hold ? '暂停中' : login?.ok ? '正常' : '尚未检查',
      reason: hold?.message || login?.message,
      at: login?.at || null,
      url: links[platform],
      available: !hold && login?.ok !== false,
    };
    accounts.push(account);
  }
  return accounts;
}

// Share the read-only scan, not the panel's actions or service probes.
export async function publicationView(home) {
  const data = path.join(home, 'data'), config = readConfig(home);
  const [metaText, files, entries] = await Promise.all([
    read(path.join(data, 'runtime.json'), '{}'),
    optional(readdir(path.join(data, 'jobs')), []),
    optional(readdir(data), []),
  ]);
  const meta = JSON.parse(metaText), accounts = platformAccounts(config, meta);
  const attention = [], upcoming = [], recent = [], issues = [];
  for (const account of accounts) {
    const { platform } = account;
    if (!account.available) {
      attention.push({
        platform,
        title: `${account.name} · ${account.status}`,
        detail: account.reason,
        action: account.status === '登录失效' ? 'external' : 'login',
        url: account.url,
      });
    }
  }
  for (const marker of entries.filter((k) => k.startsWith('need-scan-'))) {
    attention.push({
      title: `${names[marker.slice(10)] || '平台'}需要扫码`,
      detail: '请在已打开的上传页面完成验证。',
      action: 'refresh',
    });
  }
  // Read-only: opening a writable store here would race tick's runtime.json.
  for (const file of files.filter((f) => /^job-[\w-]+\.json$/.test(f))) {
    let j;
    try {
      j = JSON.parse(await readFile(path.join(data, 'jobs', file), 'utf8'));
      if (`${j.id}.json` !== file || !Array.isArray(j.targets)) throw Error();
    } catch {
      attention.push({ title: '任务文件无法读取', detail: '请核对本地任务备份。', action: 'refresh' });
      continue;
    }
    for (const t of j.targets) {
      const url = t.post?.url || t.submitEvidence?.url;
      const at = iso(postTime(t.scheduleAt)),
        sent = iso(postTime(t.attemptAt || t.post?.publishAt || t.lastReadbackAt || j.createdAt));
      const item = {
        jobId: j.id,
        title: t.title,
        platform: t.platform,
        name: names[t.platform],
        at,
        state: t.holdReason
          ? '要你处理'
          : t.state === 'verified_published' && t.visibility === 'private'
          ? '仅自己可见'
          : states[t.state] || '要你处理',
        url,
        cover: j.cover ? `/api/cover/${j.id}` : null,
      };
      if (
        ['failed', 'needs_attention', 'unknown', 'needs_user'].includes(t.state) || t.holdReason ||
        t.state === 'planned' && t.lastError
      ) {
        // Preserve the unprefixed title and attempt time before formatting panel alerts.
        issues.push({ ...item, at: sent });
        attention.push({
          ...item,
          title: `${item.name} · ${t.title}`,
          detail: t.lastError || '请核对平台作品状态，不要重复发送。',
          url: url || (t.state === 'failed' || t.holdReason ? links[t.platform] : null),
          action: url || t.state === 'failed' || t.holdReason
            ? 'work'
            : t.state === 'needs_attention'
            ? 'retry'
            : t.state === 'planned'
            ? 'preflight'
            : 'reconcile',
        });
      }
      if (['planned', 'dry_run_ok', 'queued', 'publishing'].includes(t.state)) {
        upcoming.push({
          ...item,
          planned: t.state === 'planned',
          cancel: t.state !== 'publishing' && !t.attemptAt,
          ready: j.targets.every((x) => ['dry_run_ok', 'cancelled'].includes(x.state)),
        });
      }
      if (
        (t.state === 'submitted' || t.state.startsWith('verified_')) &&
        Date.parse(sent) >= Date.now() - 7 * DAY
      ) recent.push({ ...item, at: sent });
    }
  }
  upcoming.sort((a, b) => (a.at || '').localeCompare(b.at || ''));
  recent.sort((a, b) => (b.at || '').localeCompare(a.at || ''));
  return { config, meta, accounts, attention, upcoming, recent, issues };
}
export async function model(home, svc, demo = false) {
  const { config, meta, accounts, attention, upcoming, recent } = await publicationView(home);
  const next = upcoming.find((x) => x.at), beat = meta.lastTick;
  const summary = {
    ...svc,
    tick: {
      ...svc.tick,
      lastRunAt: beat?.at ?? svc.tick.lastRunAt,
      lastOk: typeof beat?.ok === 'boolean' ? beat.ok : null,
    },
    needsYou: attention.length,
    pausedAll: pausedAll(home),
    next: next ? { jobId: next.jobId, title: next.title, at: next.at } : null,
  };
  const view = {
    summary,
    accounts,
    upcoming,
    recent,
    attention,
    commentsAutoReply: config.commentsAutoReply,
    defaultAt: nextPublishTime(Date.now(), config.defaultPublishTime),
    demo,
  };
  if (demo) {
    view.sample = {
      video: path.join(home, '素材/山间清晨.mp4'),
      card: path.join(home, '素材/制作卡.md'),
    };
  }
  return { view };
}
export async function commentsView(home) {
  const rows = (await read(path.join(home, 'data/comments/ledger.jsonl'), '')).trim().split('\n').filter(
    Boolean,
  ).map((line) => JSON.parse(line));
  return commentLists(rows);
}
