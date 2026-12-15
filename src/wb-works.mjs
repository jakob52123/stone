import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync,
  realpathSync, rmdirSync,
} from 'node:fs';
import { atomic } from './storage.mjs';

const ROOT = '/api/wb/works/';
const hash = value => createHash('sha256').update(value).digest('hex');
const fail = (error, status = 400, details) => {
  throw Object.assign(Error(error), { status, details });
};
const read = (file, fallback) => {
  try { return JSON.parse(readFileSync(file, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return fallback; throw e; }
};
const text = (v, n = 200) => {
  if (typeof v !== 'string' || !v.trim() || v.length > n || v.includes('\0')) fail('文本为空或过长');
  return v.trim();
};
const list = (v, n = 32) => {
  if (!Array.isArray(v) || v.length > n) fail('清单格式或长度不正确');
  return v;
};
function project(home, id, registered) {
  if (typeof id !== 'string' || !/^[\w-]{1,100}$/.test(id)) fail('项目编号无效');
  const wb = path.join(home, 'workbench');
  const p = registered ?? read(path.join(wb, 'projects.json'), []).find(p => p.id === id);
  if (!p) fail('找不到项目', 404);
  const dir = path.join(wb, 'works');
  if (lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) fail('作品目录不能是软链接');
  const file = path.join(dir, `${id}.json`);
  if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) fail('作品状态不能是软链接');
  return { wb, p, file };
}
function load({ file, p }) {
  return read(file, { projectId: p.id, current: null, questions: [], notes: [], receipts: [], decision: null });
}
function save(ctx, work) {
  work.updatedAt = new Date().toISOString();
  atomic(ctx.file, JSON.stringify(work, null, 2) + '\n');
}
// Keep compare + replace synchronous across panes. Also exclude a second local writer.
function update(ctx, fn) {
  mkdirSync(path.dirname(ctx.file), { recursive: true, mode: 0o700 });
  const lock = ctx.file + '.lock';
  try { mkdirSync(lock, { mode: 0o700 }); }
  catch (e) { if (e.code === 'EEXIST') fail('另一会话正在更新，请重新读取', 409); throw e; }
  try { return fn(load(ctx)); } finally { rmdirSync(lock); }
}
function draftPath(ctx, name) {
  const root = realpathSync(ctx.p.path);
  const file = path.resolve(root, text(name, 4096));
  const rel = path.relative(root, file);
  if (!/\.(md|txt)$/i.test(file) || path.isAbsolute(rel) || rel.split(path.sep).some(p =>
    p.startsWith('.') || /^(agents|claude|gemini|skill|memory)\.md$/i.test(p)) ||
    realpathSync(path.dirname(file)) !== path.dirname(file)) fail('只能使用本项目内的普通稿件 .md / .txt');
  return file;
}
function source(file) {
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info) return { hash: null, content: null };
  if (!info.isFile() || info.nlink !== 1) fail('稿件不能是链接或特殊文件');
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const s = fstatSync(fd);
    if (!s.isFile() || s.ino !== info.ino || s.size > 128 * 1024) fail('稿件已改变或超过 128 KiB');
    const bytes = readFileSync(fd), content = bytes.toString('utf8');
    if (!Buffer.from(content).equals(bytes) || content.includes('\0')) fail('需要 UTF-8 文本稿件');
    return { hash: hash(bytes), content };
  } finally { closeSync(fd); }
}
function snapshot(ctx, work) {
  if (!work.current) return { ...work, content: null, baseHash: null, changed: false };
  const { hash: baseHash, content } = source(draftPath(ctx, work.current.path));
  return { ...work, content, baseHash, changed: baseHash !== work.current.hash };
}
function difference(a, b) {
  const left = (a ?? '').split('\n'), right = b.split('\n');
  let i = 0, j = left.length, k = right.length;
  while (i < j && i < k && left[i] === right[i]) i++;
  while (j > i && k > i && left[j - 1] === right[k - 1]) { j--; k--; }
  return { line: i + 1, current: left.slice(i, j), proposed: right.slice(i, k) };
}

// Also callable by the storyboard module. Pass the confirmed Markdown, not a version JSON/Skill record.
// commitWork({home, projectId, baseHash: null | sha256, content, path?: '分镜.md'})
export function commitWork({ home, ...input }) {
  const ctx = project(home, input.projectId);
  return update(ctx, work => {
    const { baseHash, content } = input;
    if (baseHash !== null && (typeof baseHash !== 'string' || !/^[a-f0-9]{64}$/.test(baseHash))) fail('需要 baseHash，首次新建传 null');
    text(content, 128 * 1024);
    if (Buffer.byteLength(content) > 128 * 1024 || Buffer.from(content).toString() !== content) fail('稿件超过 128 KiB 或编码无效');
    const file = draftPath(ctx, input.path ?? work.current?.path ?? '定稿.md');
    if (work.current && file !== work.current.path) fail('请使用当前定稿路径', 409);
    const disk = source(file);
    if (baseHash !== disk.hash || (work.current && !disk.hash)) {
      fail('定稿已变，请比较后再提交', 409, {
        baseHash: disk.hash, current: work.current, diff: difference(disk.content, content),
      });
    }
    const nextHash = hash(content);
    if (nextHash !== disk.hash) atomic(file, content);
    if (work.current?.hash !== nextHash || nextHash !== disk.hash) {
      work.current = { path: file, hash: nextHash, version: (work.current?.version ?? 0) + 1 };
      save(ctx, work);
    }
    return { current: work.current, baseHash: nextHash };
  });
}

function assets(ctx) {
  return read(path.join(ctx.wb, 'assets.json'), []).filter(a => a.project === ctx.p.id || a.project === null);
}
// A work revision counts commits, not storyboard drafts. v2 can be the
// very first commit; only display the board number for the matching bytes.
function displayVersion(ctx, current) {
  if (current && path.basename(current.path) === '分镜.md') {
    const final = read(path.join(ctx.wb, 'boards', ctx.p.id, 'final.json'));
    if (final?.workHash === current.hash && Number.isSafeInteger(final.version)) return final.version;
  }
  return current?.version;
}
function recent(home) {
  const wb = path.join(home, 'workbench');
  const rows = read(path.join(wb, 'assets.json'), []);
  const candidates = [];
  for (const p of read(path.join(wb, 'projects.json'), [])) {
    const ctx = project(home, p.id, p), work = load(ctx);
    if (!work.updatedAt) continue;
    const cover = rows.find(a => a.project === p.id && a.thumbnail && (!work.coverRef || a.id === work.coverRef));
    let modified = Date.parse(work.updatedAt);
    if (work.current) {
      try {
        const file = draftPath(ctx, work.current.path);
        const s = lstatSync(file);
        if (s.isFile()) modified = Math.max(modified, s.mtimeMs);
      } catch { /* A disconnected project is still a candidate, never silently switch to another one. */ }
    }
    candidates.push({ projectId: p.id, title: work.title || p.name, project: p.name,
      thumbnail: cover ? `/api/wb/assets/thumb?id=${encodeURIComponent(cover.id)}` : null,
      updatedAt: new Date(modified).toISOString(), version: displayVersion(ctx, work.current), question: work.questions[0],
      decision: work.decision });
  }
  candidates.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { candidates, needsChoice: candidates.length > 1 };
}

const terminal = new Set(['rejected', 'returned']);
const statuses = new Set(['unknown', 'accepted', 'pending', 'running', 'completed', 'failed', ...terminal]);
function progress(ctx, input) {
  return update(ctx, work => {
    if ('title' in input) work.title = text(input.title);
    if ('coverRef' in input) {
      if (input.coverRef !== null && !assets(ctx).some(a => a.id === input.coverRef && a.project === ctx.p.id)) fail('封面不属于这个项目');
      work.coverRef = input.coverRef;
    }
    if ('questions' in input) work.questions = list(input.questions).map(q => text(q, 1000));
    if ('notes' in input) work.notes = list(input.notes).map(n => {
      const note = { text: text(n?.text, 1500) };
      if (n.author) note.author = text(n.author);
      if (n.refId) note.refId = text(n.refId);
      if (n.shot != null) {
        if (!Number.isSafeInteger(n.shot) || n.shot < 1) fail('镜号无效');
        note.shot = n.shot;
      }
      return note;
    });
    for (const key of ['account', 'episode', 'experiment']) {
      if (key in input) work[key] = input[key] === null ? null : text(input[key]);
    }
    if ('receipt' in input) {
      const r = input.receipt;
      if (!statuses.has(r?.status)) fail('回执状态无效');
      const receipt = { tool: text(r.tool), id: text(r.id), status: r.status, checkedAt: null };
      if (work.receipts.some(x => x.tool === receipt.tool && x.id === receipt.id)) fail('这份回执已登记，请先查状态', 409);
      if (work.receipts.length >= 32) fail('回执过多');
      for (const field of ['account', 'file', 'result']) if (r[field]) receipt[field] = text(r[field], 2048);
      if (typeof r.authorized === 'boolean') receipt.authorized = r.authorized;
      work.receipts.push(receipt);
      if (terminal.has(r.status)) work.decision = r.status;
    }
    if ('decision' in input) {
      if (!terminal.has(input.decision) && input.decision !== 'approved') fail('决定无效');
      work.decision = input.decision;
    }
    save(ctx, work);
    return work;
  });
}

// No submission adapter or retry path. Only a trusted, read-only lookup may advance a receipt.
async function check(queryReceipt, projectId, { tool, id }) {
  if (!queryReceipt) return { status: 'unknown' };
  const controller = new AbortController();
  let timer;
  try {
    const timeout = new Promise(resolve => {
      timer = setTimeout(() => { controller.abort(); resolve(null); }, 8000);
    });
    const r = await Promise.race([queryReceipt({ projectId, tool, id, signal: controller.signal }), timeout]);
    if (statuses.has(r?.status) && (r.id === undefined || r.id === id) && (r.tool === undefined || r.tool === tool)) {
      return { status: r.status, ...(r.result ? { result: text(r.result, 2048) } : {}) };
    }
  } catch { /* Failed lookups never authorize a retry. */ }
  finally { clearTimeout(timer); }
  return { status: 'unknown' };
}
function outcome(work) {
  const blocked = terminal.has(work.decision) || work.receipts.some(r => terminal.has(r.status));
  const action = blocked ? 'stop' : work.receipts.some(r => ['unknown', 'failed'].includes(r.status)) ? 'stop'
    : work.receipts.some(r => r.status !== 'completed') ? 'wait' : 'continue';
  return { action, decision: work.decision, receipts: work.receipts };
}
async function resume(ctx, queryReceipt) {
  const work = load(ctx);
  if (terminal.has(work.decision) || !work.receipts.length || work.receipts.some(r => terminal.has(r.status))) return outcome(work);
  const results = await Promise.all(work.receipts.map(r => check(queryReceipt, work.projectId, r)));
  return update(ctx, latest => {
    if (JSON.stringify(work) !== JSON.stringify(latest)) fail('查询期间进度已变，请重新核对', 409);
    latest.receipts.forEach((r, i) => {
      Object.assign(r, results[i]);
      if (queryReceipt) r.checkedAt = new Date().toISOString();
      if (terminal.has(r.status)) latest.decision = r.status;
    });
    save(ctx, latest);
    return outcome(latest);
  });
}

// Never splice session history, user-provided asset objects, origin URLs, tool results or Skill data into a prompt.
function portable(value) {
  if (/(?:bearer\s+\S+|sk-[\w-]{10,}|-----BEGIN .*PRIVATE KEY-----|https?:\/\/[^\s/]+@|(?:cookie|authorization|password|secret|token|api[_-]?key|密码|凭据|执行授权)["']?\s*[:=：])/iu.test(value)) {
    fail('材料疑似包含凭据或授权，请先移除再交接', 422);
  }
  return value;
}
// Only use a still-current asset location. If a local reference changed, let wb-assets
// refresh it (including rehashing and finding another copy); never attach different bytes.
function reference(a) {
  const loc = a.locations.find(l => l.path === a.path);
  const s = loc && lstatSync(loc.path, { throwIfNoEntry: false });
  if (!s?.isFile() || s.size !== a.size || s.mtimeMs !== loc.mtimeMs || s.ctimeMs !== loc.ctimeMs) {
    fail('参考素材不可用或已变化，请回素材库重新选择', 409);
  }
  const authors = [...new Set(a.origins.map(o => o.author).filter(Boolean))];
  const name = portable([a.name, ...authors, loc.status === '仅参考图' && loc.status].filter(Boolean).join(' · '));
  const item = { id: `ref:${a.id}`, label: '点选的参考', text: name };
  if (a.type === 'doc') {
    if (!/\.(txt|md)$/i.test(loc.path) || /(?:^|-)(agents|claude|gemini|skill|memory)\.md$/i.test(path.basename(loc.path))) {
      fail('只能交接已点选的媒体或普通文本稿件');
    }
    const { content, hash } = source(loc.path);
    if (hash !== a.sha256) fail('参考稿件已变化，请重新选择', 409);
    return { ...item, title: name, text: portable(content) };
  }
  if (!['image', 'video', 'audio'].includes(a.type)) fail('不支持的参考素材类型');
  return { ...item, path: portable(loc.path), refId: a.id };
}
export function checkHandoff(home, projectId, baseHash) {
  const ctx = project(home, projectId), work = snapshot(ctx, load(ctx));
  if (work.changed || work.baseHash !== baseHash) fail('交接稿已变化', 409);
}
function handoff(ctx, input) {
  const { fromAgent, toAgent } = input;
  if (text(fromAgent).toLowerCase() === text(toAgent).toLowerCase()) fail('请选择不同的 Agent');
  const work = snapshot(ctx, load(ctx));
  if (work.changed) fail('原稿已变化，重新确认后再交接', 409);
  const omit = new Set(list(input.omit ?? [], 80).map(id => text(id)));
  const refs = new Set(list(input.selectedRefs ?? []).map(id => text(id)));
  const scope = text(input.scope, 2000);
  const included = [], excluded = ['之前的聊天', '旧 Skill', '未选候选', '登录凭据', '执行授权'];
  if (work.current && !omit.has('final')) {
    const version = displayVersion(ctx, work.current);
    included.push({ id: 'final', label: '已确认稿', title: `${portable(path.basename(work.current.path))} v${version}`, text: portable(work.content) });
  }
  const available = refs.size ? assets(ctx) : [];
  for (const id of refs) {
    if (omit.has(`ref:${id}`)) { refs.delete(id); continue; }
    const a = available.find(a => a.id === id);
    if (!a) fail('找不到点选的项目素材', 404);
    included.push(reference(a));
  }
  const shots = [...scope.matchAll(/第\s*(\d+)\s*镜/g)].map(m => Number(m[1]));
  for (const note of work.notes) {
    if (note.refId && !refs.has(note.refId)) continue;
    if (note.shot && shots.length && !shots.includes(note.shot)) continue;
    const id = 'note:' + hash(JSON.stringify(note));
    if (!omit.has(id)) included.push({ id, label: '相关批注', text: portable(
      (note.shot ? `第 ${note.shot} 镜：` : '') + note.text + (note.author ? `（${note.author}）` : '')) });
  }
  // Scope isn't a removable grant. Removing a restriction must never expand the task.
  included.push({ id: 'scope', label: '改动范围', text: portable(scope) });
  const prompt = included.map(r => `${r.label}${r.title ? ' · ' + r.title : ''}：\n${r.text}`).join('\n\n');
  if (prompt.length > 64000) fail('交接材料超过会话长度限制，请精简', 413);
  return { prompt, included, excluded, baseHash: work.baseHash };
}

export function routes({ home, queryReceipt }) {
  const endpoint = (method, name, fn) => ({ method, path: ROOT + name,
    async handle(req, url, body) {
      try {
        const input = method === 'GET' ? { projectId: url.searchParams.get('projectId') } : body;
        return { status: 200, json: await fn(input) };
      } catch (e) {
        return { status: e.status || 400, json: { error: e.status ? e.message : '作品不可用，请核对项目和文件', ...e.details } };
      }
    },
  });
  const ctx = b => project(home, b.projectId);
  return [
    endpoint('GET', 'recent', () => recent(home)),
    endpoint('GET', 'state', b => { const c = ctx(b); return snapshot(c, load(c)); }),
    endpoint('POST', 'commit', b => commitWork({ ...b, home })),
    endpoint('POST', 'progress', b => progress(ctx(b), b)),
    endpoint('POST', 'handoff', b => handoff(ctx(b), b)),
    endpoint('POST', 'resume', b => resume(ctx(b), queryReceipt)),
  ];
}
