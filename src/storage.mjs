import { appendFileSync, closeSync, existsSync, linkSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { emergencyQuietHours, readConfig } from './config.mjs';
import { homedir, uptime } from 'node:os';
import { AsyncLocalStorage } from 'node:async_hooks';
import { HOUR, MINUTE } from './time.mjs';
import { notify } from './notify.mjs';

const json = file => {
  try { return JSON.parse(readFileSync(file, 'utf8')); }
  catch (e) { if (e instanceof SyntaxError) e.message = `${file}: ${e.message}`; throw e; }
};
const mkdir = dir => mkdirSync(dir, { recursive: true, mode: 0o700 });
const writeOptions = { mode: 0o600, flush: true };

export function atomic(file, contents) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, contents, { ...writeOptions, flag: 'wx' });
    renameSync(tmp, file);
  } finally { rmSync(tmp, { force: true }); }
}
const save = (file, data) => atomic(file, JSON.stringify(data, null, 2) + '\n');
const append = (file, row) => appendFileSync(file, JSON.stringify(row) + '\n', writeOptions);
function lines(file) {
  const text = readFileSync(file, 'utf8');
  const rows = [], corrupt = [];
  for (const [i, line] of text.split('\n').entries()) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('非法台账行');
      rows.push(row);
    } catch { corrupt.push(i + 1); }
  }
  return { rows, corrupt, needsNewline: !!text && !text.endsWith('\n') };
}

// Used by the emergency tick path too: never splice a new event into a torn line.
export function eventWriter(home, now = Date.now) {
  const file = path.join(home, 'data/events.jsonl');
  let first = true;
  return row => {
    if (first) {
      const size = statSync(file, { throwIfNoEntry:false })?.size;
      if (size) {
        const fd = openSync(file, 'r'), last = Buffer.alloc(1);
        try { readSync(fd, last, 0, 1, size - 1); } finally { closeSync(fd); }
        if (last[0] !== 10) appendFileSync(file, '\n', writeOptions);
      }
      first = false;
    }
    append(file, { at: new Date(now()).toISOString(), ...row });
  };
}

const bootTime = () => Date.now() - uptime() * 1000;

async function warnLocked(lock, ino) {
  try { writeFileSync(`${lock}.warn-${ino}`, '', { flag: 'wx', mode: 0o600 }); }
  catch (e) { if (e.code === 'EEXIST') return; throw e; }
  // Never open/mutate the lock owner's runtime.json. Append only the notification event.
  const home = path.dirname(path.dirname(lock));
  const sink = { event:eventWriter(home), config:{ quietHours:emergencyQuietHours(home) } };
  const result = await notify(sink, 'autopub', 'needs_attention', '全局锁已占用超过 1 小时，请人工检查', { queue:false });
  if (!result.delivered) rmSync(`${lock}.warn-${ino}`, { force:true });
}

function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } // signal 0 probes existence, never sends a signal
  catch (e) { return e.code !== 'ESRCH'; }
}

async function reap(lock, candidate) {
  const stat = statSync(lock, { throwIfNoEntry: false });
  if (!stat) return;
  let owner;
  try { owner = json(lock); } catch (e) {
    if (e.code === 'ENOENT') return;
    if (!(e instanceof SyntaxError)) throw e;
  }
  const rebooted = Number.isFinite(owner?.boot) && Math.abs(owner.boot - bootTime()) > MINUTE;
  if (!rebooted && (alive(owner?.pid) || (!owner?.pid && Date.now() - stat.mtimeMs < HOUR))) {
    if (path.basename(lock) === 'autopub.lock' && Date.now() - Date.parse(owner?.startedAt) > HOUR) await warnLocked(lock, stat.ino);
    throw new Error('autopub 全局锁已占用');
  }
  // Only one contender may reap this inode. Never unlink a successor's new lock.
  const claim = `${lock}.reap-${stat.ino}`;
  // Link the contender, not the old lock: a new hard link to an old file inherits
  // the old mtime and would immediately look abandoned to the next contender.
  try { linkSync(candidate, claim); }
  catch (e) {
    if (e.code !== 'EEXIST') throw e;
    const stale = statSync(claim, { throwIfNoEntry: false });
    if (stale && Date.now() - stale.mtimeMs <= MINUTE) throw new Error('autopub 全局锁已占用');
    rmSync(claim, { force: true });
    linkSync(candidate, claim);
  }
  try {
    if (statSync(lock, { throwIfNoEntry: false })?.ino === stat.ino) {
      rmSync(`${lock}.warn-${stat.ino}`, { force: true });
      rmSync(lock);
    }
  } finally { rmSync(claim, { force: true }); }
}

// All writers, including interactive commands, share the tick lock. Publish the owner atomically.
export function locked(home, work) {
  return withLock(path.join(home, 'data/autopub.lock'), work);
}

// A CLI command owns the browser across login, preflight, begin and upload.
// Direct calls to the runner (including its CLI) also take this lock.
const browserOwner = new AsyncLocalStorage();
export async function browserLocked(work) {
  if (process.env.AUTOPUB_RUNNER || browserOwner.getStore()) return work();
  const file = path.join(homedir(), 'Library/Application Support/autopub/browser.lock');
  let acquired = false;
  try {
    return await withLock(file, () => {
      acquired = true;
      return browserOwner.run(true, work);
    });
  } catch (error) {
    if (acquired || (error.message !== 'autopub 全局锁已占用' && error.code !== 'EEXIST')) throw error;
    let owner;
    try { owner = json(file); } catch { /* owner may already have released the lock */ }
    throw Object.assign(new Error('另一个 autopub 正在用浏览器，请稍后再试'), { code: 'BROWSER_BUSY', owner });
  }
}

async function withLock(lock, work) {
  mkdir(path.dirname(lock));
  const candidate = `${lock}.${randomUUID()}`;
  save(candidate, { pid: process.pid, boot: bootTime(), startedAt: new Date().toISOString() });
  const ino = statSync(candidate).ino;
  try {
    try { linkSync(candidate, lock); }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      await reap(lock, candidate);
      linkSync(candidate, lock);
    }
  } finally { rmSync(candidate, { force: true }); }
  try { return await work(); }
  finally {
    rmSync(`${lock}.warn-${ino}`, { force: true });
    if (statSync(lock, { throwIfNoEntry: false })?.ino === ino) rmSync(lock, { force: true });
  }
}

export function openStore(home, now = Date.now) {
  const data = path.join(home, 'data');
  const jobs = path.join(data, 'jobs');
  const shots = path.join(data, 'shots');
  const events = path.join(data, 'events.jsonl');
  const ledger = path.join(data, 'comments', 'ledger.jsonl');
  const runtime = path.join(data, 'runtime.json');
  const policy = path.join(home, 'policy.md');
  for (const dir of [jobs, shots, path.dirname(ledger), path.join(home, 'logs')]) mkdir(dir);
  for (const file of [events, ledger]) if (!existsSync(file)) atomic(file, '');
  const config = readConfig(home);
  if (!existsSync(path.join(home, 'config.json'))) save(path.join(home, 'config.json'), config);
  if (!existsSync(policy)) atomic(policy, readFileSync(new URL('../policy.example.md', import.meta.url)));
  const meta = existsSync(runtime) ? json(runtime) : { logins: {}, paused: {}, lastComments: {} };
  const event = eventWriter(home, now);
  function readEvents() {
    const { rows, corrupt } = lines(events);
    if (JSON.stringify(meta.eventsCorrupt ?? []) !== JSON.stringify(corrupt)) {
      if (corrupt.length) event({ type: 'events_warning', lines: corrupt, message: '已跳过损坏的事件行，请人工核对' });
      meta.eventsCorrupt = corrupt;
      save(runtime, meta);
    }
    return rows;
  }
  readEvents();
  let needsNewline;
  function readLedger() {
    const parsed = lines(ledger);
    needsNewline = parsed.needsNewline;
    const { rows, corrupt } = parsed;
    if (JSON.stringify(meta.ledgerCorrupt ?? []) !== JSON.stringify(corrupt)) {
      if (corrupt.length) event({ type: 'ledger_warning', lines: corrupt, message: '已跳过损坏的评论台账行' });
      meta.ledgerCorrupt = corrupt;
      delete meta.ledgerNotified;
      save(runtime, meta);
    }
    return rows;
  }
  function fileFor(id) {
    if (!/^job-[a-zA-Z0-9_-]+$/.test(id)) throw new Error('job id 不合法');
    return path.join(jobs, `${id}.json`);
  }
  return {
    home, config, meta, policy, now,
    timestamp: () => new Date(now()).toISOString(),
    saveMeta: () => save(runtime, meta),
    event,
    events: readEvents,
    ledger: readLedger,
    record(row) {
      if (needsNewline === undefined) readLedger();
      if (needsNewline) appendFileSync(ledger, '\n', writeOptions);
      needsNewline = false;
      append(ledger, { at: new Date(now()).toISOString(), ...row });
    },
    saveJob: job => save(fileFor(job.id), job),
    job(id) {
      const job = json(fileFor(id));
      if (job?.id !== id) throw new Error(`${fileFor(id)} 与任务 id 不符`);
      return job;
    },
    jobs() {
      const valid = [], jobsCorrupt = [], nonJobs = [];
      for (const name of readdirSync(jobs).sort()) {
        const file = path.join(jobs, name);
        if (!/^job-[A-Za-z0-9_-]+\.json$/.test(name)) { nonJobs.push(file); continue; }
        try {
          const job = json(file);
          if (`${job?.id}.json` !== name) nonJobs.push(file);
          else if (!Array.isArray(job.targets)) jobsCorrupt.push(file);
          else valid.push(job);
        } catch { jobsCorrupt.push(file); }
      }
      if ([['jobsCorrupt', jobsCorrupt], ['nonJobs', nonJobs]].some(([k,v]) => JSON.stringify(meta[k] ?? []) !== JSON.stringify(v))) {
        Object.assign(meta,{ jobsCorrupt, nonJobs }); save(runtime, meta);
      }
      return valid;
    },
    report: text => atomic(path.join(data, 'report.md'), text),
    shotDir() {
      const dir = path.join(shots, `${now()}-${randomUUID()}`);
      mkdir(dir);
      return dir;
    },
  };
}
