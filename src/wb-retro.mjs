import { closeSync, constants, fstatSync, mkdirSync, openSync, readFileSync, readdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { atomic } from './storage.mjs';
import { bj, HOUR } from './time.mjs';
import { ageLabel, fail, link, parseSnapshots, timestamp } from './wb-retro-snapshot.mjs';
import { describe, platformName } from './wb-retro-report.mjs';

const iso = ms => new Date(ms).toISOString();
const dir = home => path.join(home, 'workbench', 'retro');
const snapshots = work => `snapshots/${work.id}.json`;
const save = (file, value) => {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  atomic(file, JSON.stringify(value) + '\n');
};
function optional(fn, fallback) {
  try { return fn(); } catch (e) { if (e.code === 'ENOENT') return fallback; throw e; }
}
function read(file) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw Error('不是文件');
    return JSON.parse(readFileSync(fd, 'utf8'));
  } finally { closeSync(fd); }
}
const list = file => optional(() => read(file), []);
function field(value, name, max = 240) {
  if (value == null) return '';
  if (typeof value !== 'string' || value.length > max) fail(`请检查${name}（最多 ${max} 字）`);
  return value.trim();
}
function identity(input) {
  const platform = field(input.platform, '平台', 32);
  if (!platform) fail('请填写平台');
  const url = link(input.url), at = timestamp(input.publishedAt, '实际发出时间');
  return { platform, url, publishedAt: iso(at) };
}

// The publication writer persists attemptAt before clicking; only readback confirms publishAt.
// No writable store, dispatch or adapter is involved. Registration and imports use the same
// synchronous read/modify/atomic-rename section across HTTP requests and the in-process Bot.
function registry(home, now) {
  const file = path.join(dir(home), 'works.json'), works = list(file);
  if (!Array.isArray(works) || works.some(w => !/^w-[\da-f-]{36}$/.test(w?.id) ||
      w.job && (path.basename(w.job) !== w.job || !w.job.endsWith('.json')))) fail('复盘登记文件格式异常，未覆盖', 500);
  const projects = list(path.join(home, 'workbench', 'projects.json'));
  const jobs = path.join(home, 'data', 'jobs'), gaps = [];
  const index = new Map(works.map(w => [`${w.platform}\n${w.url}`, w]));
  let changed = false;
  for (const f of optional(() => readdirSync(jobs), []).filter(f => f.endsWith('.json'))) {
    let job;
    try { job = read(path.join(jobs, f)); }
    catch { gaps.push(`发布记录 ${f} 无法读取`); continue; }
    if (!Array.isArray(job?.targets) || (job.id && `${job.id}.json` !== f)) {
      gaps.push(`发布记录 ${f} 格式无效`); continue;
    }
    for (const target of job.targets) {
      if (target?.state !== 'verified_published') continue;
      let info;
      try {
        info = identity({ platform: target.platform, url: target.post?.url, publishedAt: target.post?.publishAt });
        if (Date.parse(info.publishedAt) > now) continue;
      } catch {
        gaps.push(`${target.title || f}：请核对作品链接和实际发出时间`); continue;
      }
      const key = `${info.platform}\n${info.url}`, old = index.get(key);
      if (old) {
        if (old.publishedAt !== info.publishedAt) gaps.push(`${old.title}：已登记的发出时间和回读不一致，请核对`);
        continue;
      }
      const work = { id: `w-${randomUUID()}`, ...info, title: target.title || info.url, job: f };
      works.push(work); index.set(key, work); changed = true;
    }
  }
  if (changed) save(file, works);
  return { file, works: works.filter(w => Date.parse(w.publishedAt) <= now), projects, gaps, all: works };
}
function register(reg, input, now) {
  const info = identity(input);
  if (Date.parse(info.publishedAt) > now) fail('实际发出时间不能晚于现在');
  const old = reg.all.find(w => w.platform === info.platform && w.url === info.url);
  if (old && (old.publishedAt !== info.publishedAt || old.id !== input.id)) fail('这条作品已登记，请打开原记录补充信息', 409);
  if (input.id && !old) fail('无法更改已发作品的链接或平台', 409);
  const work = { ...(old ?? { id: `w-${randomUUID()}` }), ...info };
  work.title = field(input.title, '作品名') || old?.title || info.url;
  work.type = field(input.type, '片型'); work.version = field(input.version, '版本');
  work.hypothesis = field(input.hypothesis, '本片想验证什么', 1000);
  work.cost = field(typeof input.cost === 'number' ? String(input.cost) : input.cost, '成本');
  work.skills = Array.isArray(input.skills) ? input.skills.map(s => field(s, 'Skill')).filter(Boolean) :
    field(input.skills, 'Skill 组合', 1000).split(/[,，、]/).map(s => s.trim()).filter(Boolean);
  work.projectId = field(input.projectId, '作品目录');
  if (work.projectId && !reg.projects.some(p => p.id === work.projectId)) fail('请选择已登记的项目目录');
  if (old) Object.assign(old, work); else reg.all.push(work);
  save(reg.file, reg.all);
  return work;
}
function importRows(home, work, input, now) {
  const file = path.join(dir(home), snapshots(work));
  const byTime = new Map(list(file).map(row => [row.collectedAt, row]));
  const rows = parseSnapshots(input, work, now);
  for (const row of rows) {
    const old = byTime.get(row.collectedAt);
    if (old && JSON.stringify(old) !== JSON.stringify(row)) fail('同一采集时间已有不同读数，未覆盖', 409);
    byTime.set(row.collectedAt, row);
  }
  save(file, [...byTime.values()].sort((a, b) => a.collectedAt.localeCompare(b.collectedAt)));
  return { snapshots: rows };
}

// Only a registered project or the verified job's video directory can supply the board.
// Neither the request nor an imported snapshot can specify a filesystem path or shot number.
function storyboard(home, work, projects) {
  try {
    let folder = projects.find(p => p.id === work.projectId)?.path;
    if (!work.projectId && work.job) {
      const job = read(path.join(home, 'data', 'jobs', work.job));
      if (job.video && path.isAbsolute(job.video)) folder = path.dirname(job.video);
    }
    if (!folder || !path.isAbsolute(folder)) return null;
    for (const name of ['分镜.json', 'storyboard.json']) {
      const data = optional(() => read(path.join(folder, name)), null);
      if (!data) continue;
      if (data.version != null && String(data.version) !== work.version) return null;
      const shots = Array.isArray(data) ? data : data.shots;
      if (!Array.isArray(shots)) return null;
      const result = shots.map(s => ({ n: s.n ?? s.shot ?? s['镜号'], from: s.from ?? s.start ?? s['起秒'], to: s.to ?? s.end ?? s['止秒'] }));
      if (result.some((s, i) => !Number.isInteger(s.n) || s.n < 1 || !Number.isFinite(s.from) || !Number.isFinite(s.to) ||
          s.from < 0 || s.to <= s.from || i && result[i - 1].to > s.from)) return null;
      return result;
    }
  } catch { /* Missing, unreadable or unstructured boards cannot establish a shot. */ }
  return null;
}
function timeline(home, work, now) {
  const readings = list(path.join(dir(home), snapshots(work))).filter(r => Date.parse(r.collectedAt) <= now);
  const at = Date.parse(work.publishedAt);
  // Disjoint windows: a +75h reading never fills the +24h gap. Keep the first actual
  // reading following each deadline, including when files arrive out of order.
  const checkpoints = [24, 72].map(hours => {
    const due = at + hours * HOUR;
    const reading = readings.find(r => r.ageHours >= hours && (hours === 72 || r.ageHours < 72)) ?? null;
    return { hours, dueAt: iso(due), state: reading ? 'read' : now < due ? 'pending' : 'missing', reading };
  });
  return { work, checkpoints, readings, age: ageLabel(now - at), ageHours: (now - at) / HOUR };
}
function findWork(reg, id) {
  return reg.works.find(w => w.id === id) ?? fail('找不到这条已发作品', 404);
}
function detail(home, reg, line) {
  const { work } = line;
  return describe(line, storyboard(home, work, reg.projects), `workbench/retro/${snapshots(work)}`);
}
function delivery(home, reg, lines, now, period) {
  const reports = lines.map(line => detail(home, reg, line));
  const first = reports[0];
  const gaps = [...reg.gaps, ...reports.flatMap(r => r.gaps.map(g => reports.length > 1 ? `${r.title}：${g}` : g))];
  if (!first) gaps.push('没有到期的作品或可用快照');
  const empty = { hypothesis: '没有可复盘的作品', dataEnough: false, why: '没有到期的作品或可用快照', dropShot: null,
    nextChange: '先登记已发作品并导入快照。', markdown: '没有到期的作品或可用快照。' };
  return {
    id: `d-${randomUUID()}`, botId: 'retro', period, createdAt: iso(now),
    scope: first ? reports.map(r => r.scope).join('；') : `${period} 到期或取到读数的作品`,
    sources: reports.flatMap(r => r.sources), gaps,
    items: reports.flatMap((r, i) => r.item ? [{ id: `i${i + 1}`, ...r.item }] : []),
    report: first ? { ...first.report, markdown: reports.map(r => r.report.markdown).join('\n\n---\n\n') } : empty,
    status: 'delivered', feedback: [], adopted: null,
  };
}

export async function produce({ home, now = Date.now(), period }) {
  now = timestamp(now, '当前时间');
  period ??= bj(now).slice(0, 10);
  const end = timestamp(`${period} 23:59:59`, '期次') + 999;
  const cutoff = Math.min(now, end);
  const reg = registry(home, cutoff);
  const lines = reg.works.map(w => timeline(home, w, cutoff));
  // Keep platforms separate. For a batch the structured fields describe the first page;
  // every work has its own page in Markdown, evidence and candidate (never average curves).
  // Only this Beijing day's deadlines and actual readings belong to this delivery.
  // Re-running a historical period must not cite samples from a later day.
  const inPeriod = isoTime => bj(Date.parse(isoTime)).slice(0, 10) === period;
  const current = lines.filter(line => line.checkpoints.some(c =>
    c.state !== 'pending' && (inPeriod(c.dueAt) || c.reading && inPeriod(c.reading.collectedAt))));
  const recent = l => l.readings.at(-1)?.collectedAt ?? '';
  current.sort((a, b) => recent(b).localeCompare(recent(a)) || b.work.publishedAt.localeCompare(a.work.publishedAt));
  return delivery(home, reg, current, now, period);
}

export function routes({ home, now = Date.now }) {
  const route = (method, name, run) => ({ method, path: `/api/wb/retro/${name}`,
    async handle(req, url, body) {
      try {
        const query = new URL(url, 'http://localhost').searchParams;
        const at = timestamp(method === 'GET' ? query.get('now') || now : now, '当前时间');
        return { status: 200, json: run(registry(home, at), at, query, body ?? {}) };
      } catch (e) {
        return { status: e.status ?? 500, json: { error: e.status ? e.message : '复盘文件读写失败，请检查格式和权限' } };
      }
    },
  });
  return [
    route('GET', 'works', (reg, at) => ({
      works: reg.works.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)).map(work => {
        const { checkpoints } = timeline(home, work, at);
        return { ...work, platformName: platformName(work), checkpoints: checkpoints.map(({ hours, dueAt, state, reading }) =>
          ({ hours, dueAt, state, age: reading?.age })) };
      }),
      projects: reg.projects.map(({ id, name }) => ({ id, name })), gaps: reg.gaps,
    })),
    route('POST', 'works', (reg, at, q, b) => ({ work: register(reg, b, at) })),
    route('GET', 'due', (reg, at) => ({ due: reg.works.flatMap(work => {
      const { checkpoints, age, ageHours } = timeline(home, work, at);
      return checkpoints.filter(c => c.state === 'missing').map(({ hours, dueAt }) => ({
        workId: work.id, platform: work.platform, title: work.title, url: work.url, publishedAt: work.publishedAt,
        hours, dueAt, age, ageHours,
      }));
    }).sort((a, b) => a.dueAt.localeCompare(b.dueAt)), gaps: reg.gaps })),
    route('POST', 'snapshots', (reg, at, q, b) => importRows(home, findWork(reg, b.workId), b.data ?? b.snapshot ?? b, at)),
    route('GET', 'report', (reg, at, q) => {
      const line = timeline(home, findWork(reg, q.get('workId')), at);
      const page = detail(home, reg, line);
      return { ...page, checkpoints: line.checkpoints };
    }),
  ];
}
