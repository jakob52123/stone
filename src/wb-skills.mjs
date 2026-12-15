import { constants, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';

const base = '/api/wb/skills/';
class Invalid extends Error {}
const missing = e => ['ENOENT', 'ENOTDIR'].includes(e.code);
function idsOf(ids) {
  if (!Array.isArray(ids) || ids.length > 1024 || ids.some(id => typeof id !== 'string' || !/^(personal|project):[0-9a-f]{32}$/.test(id))) throw new Invalid('Skill 选择无效');
  return [...new Set(ids)];
}

// Only the three top-level display scalars are interpreted. Never load YAML tags,
// nested configuration, references or any other file alongside SKILL.md.
function scalar(s) {
  s = s.trim();
  if (s.startsWith('"')) { try { return JSON.parse(s.replace(/("\s*)#.*$/, '$1')); } catch { return s; } }
  if (s.startsWith("'")) return s.replace(/^'|'(?:\s+#.*)?$/g, '').replaceAll("''", "'");
  return s.replace(/\s+#.*$/, '').trim();
}
function metadata(header) {
  const lines = header.replace(/^\uFEFF?---\r?\n/, '').split(/\r?\n/), meta = {};
  for (let i = 0; i < lines.length; i++) {
    const m = /^(name|description|version):(?:\s+(.*)|\s*)$/.exec(lines[i]);
    if (!m) continue;
    const raw = (m[2] || '').trim(), parts = [];
    while (i + 1 < lines.length && /^(?:\s|$)/.test(lines[i+1])) parts.push(lines[++i].trim());
    meta[m[1]] = /^[>|][+-]?(?:\s+#.*)?$/.test(raw)
      ? parts.join(raw[0] === '|' ? '\n' : ' ').trim()
      : scalar([raw, ...parts].join(' '));
  }
  return meta;
}

const maxSkill = 512 * 1024, maxHeader = 64 * 1024, maxAssembly = 1024 * 1024, maxSkills = 128;
const registryPath = home => join(home, 'workbench', 'skills.json');
const validPath = file => typeof file === 'string' && isAbsolute(file) && !file.includes('\0') && basename(file) === 'SKILL.md';
function registry(home) {
  let data;
  try { data = JSON.parse(readFileSync(registryPath(home), 'utf8')); }
  catch (e) { if (missing(e)) return []; throw e; }
  if (!Array.isArray(data) || data.length > maxSkills || data.some(s => !validPath(s?.path) ||
    (s.project !== undefined && (typeof s.project !== 'string' || !isAbsolute(s.project))))) throw Error('skills.json');
  return data;
}
function persist(home, rows) {
  const file = registryPath(home), tmp = `${file}.${randomUUID()}.tmp`;
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  try { writeFileSync(tmp, JSON.stringify(rows, null, 2), { mode: 0o600, flag: 'wx' }); renameSync(tmp, file); }
  finally { rmSync(tmp, { force: true }); }
}
async function scope(project) {
  if (project && (typeof project !== 'string' || !isAbsolute(project) || project.includes('\0'))) throw new Invalid('项目须为绝对路径');
  const override = process.env.AUTOPUB_PROJECT_SKILLS_DIR;
  const root = project ? await realpath(project).catch(e => { if (!missing(e)) throw e; }) : null;
  return { root, override: override && await realpath(override).catch(e => { if (!missing(e)) throw e; }) };
}
function entryOf(row, { root, override }) {
  const file = resolve(row.path), pkg = dirname(file);
  const overridden = override && dirname(pkg) === override;
  if (row.project && !overridden && row.project !== root) return null;
  const source = row.project || overridden ? 'project' : 'personal';
  if (source === 'project' && !overridden && !file.startsWith(root + sep)) return null;
  const id = `${source}:${createHash('sha256').update(pkg).digest('hex').slice(0,32)}`;
  return { id, source, file, row };
}

// The menu stops at the closing delimiter. Registration counts Unicode once;
// if the file changes, estimate from its size until the next explicit assembly.
async function inspect(entry, includeBody, remaining = maxSkill) {
  if (!entry) return null;
  const { file, id, source, row } = entry;
  let fd;
  try {
    if (source === 'project' && await realpath(file) !== file) return null;
    fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await fd.stat();
    if (!stat.isFile() || stat.size > maxSkill || stat.size > remaining) return null;
    const limit = Math.min(stat.size, includeBody ? maxSkill : maxHeader);
    const buf = Buffer.alloc(limit);
    let length = 0, start = 0, meta = {}, headerDone = !limit;
    while (length < limit) {
      const { bytesRead } = await fd.read(buf, length, Math.min(headerDone ? limit : 4096, limit - length), length);
      if (!bytesRead) return null;
      length += bytesRead;
      if (headerDone) continue;
      const head = buf.toString('utf8', 0, length);
      if (/^\uFEFF?---\r?\n/.test(head)) {
        const end = /\r?\n---[ \t]*(?:\r?\n|$)/.exec(head);
        if (!end || (!end[0].endsWith('\n') && length < stat.size)) {
          if (length >= maxHeader) return null;
          continue;
        }
        meta = metadata(head.slice(0, end.index));
        start = Buffer.byteLength(head.slice(0, end.index + end[0].length));
        if (start > maxHeader) return null;
      }
      headerDone = true;
      if (!includeBody) break;
    }
    if (!headerDone) return null;
    const after = await fd.stat();
    if (after.size !== stat.size || after.ctimeMs !== stat.ctimeMs || (source === 'project' && await realpath(file) !== file)) return null;
    const version = meta.version?.slice(0, 80), name = meta.name?.slice(0, 160) || basename(dirname(file));
    const skill = { id, name, description: (meta.description || '').slice(0, 2048), ...(version ? { version } : {}), source };
    const stamp = [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
    if (!includeBody) {
      const tokens = row.stamp === stamp ? row.tokens : Math.ceil((stat.size - start) / 4);
      return { ...skill, tokens };
    }
    const body = buf.toString('utf8', start, length);
    let chars = 0; for (const _ of body) chars++;
    return { ...skill, body, tokens: Math.ceil(chars / 4), stamp, bytes: stat.size };
  } catch (e) { if (missing(e) || e.code === 'ELOOP') return null; throw e; }
  finally { await fd?.close(); }
}

async function register(home, path, project, personalDir) {
  if (!validPath(path)) throw new Invalid('无法添加');
  const context = await scope(project);
  const personal = resolve(personalDir || process.env.AUTOPUB_PERSONAL_SKILLS_DIR || join(homedir(), '.claude/skills'));
  // Preserve whole-package links only for personal installs. Resolve the project
  // itself (e.g. /var -> /private/var), never a linked package within it.
  let file = resolve(path), owner;
  const folder = dirname(dirname(file));
  if (context.override && folder === resolve(process.env.AUTOPUB_PROJECT_SKILLS_DIR)) {
    owner = context.override;
    file = join(owner, basename(dirname(file)), 'SKILL.md');
  } else if (folder !== personal) {
    if (context.root && file.startsWith(resolve(project) + sep)) file = context.root + file.slice(resolve(project).length);
    if (context.root && file.startsWith(context.root + sep)) owner = context.root;
    else if (folder.endsWith('/.claude/skills')) throw new Invalid('项目不符');
  }
  const row = { path: file, ...(owner ? { project: owner } : {}) };
  const result = await inspect(entryOf(row, context), true);
  if (!result) throw new Invalid('无法添加');
  const { body, bytes, stamp, ...skill } = result;
  // No await between reading and replacing the registry: concurrent panes merge.
  const rows = registry(home), index = rows.findIndex(r => r.path === file);
  if (index >= 0 && rows[index].project !== row.project) throw new Invalid('项目不符');
  if (index < 0 && rows.length >= maxSkills) throw new Invalid('已达上限');
  rows[index < 0 ? rows.length : index] = { ...row, ...skill, stamp };
  persist(home, rows);
  return { skill };
}

export async function assemble(selected, project, personalDir, home = personalDir ? dirname(personalDir) : process.env.AUTOPUB_HOME || join(homedir(), '.autopub')) {
  const ids = idsOf(selected), context = await scope(project), skills = [], bodies = {};
  const all = new Map(registry(home).map(row => entryOf(row, context)).filter(Boolean).map(e => [e.id, e]));
  let tokens = 0, remaining = maxAssembly;
  for (const id of ids) {
    const skill = await inspect(all.get(id), true, remaining);
    if (!skill) throw new Invalid('所选 Skill 已不存在或过大，请重新打开菜单');
    const { name, version } = skill;
    skills.push({ id, name, ...(version ? { version } : {}) });
    bodies[id] = skill.body; tokens += skill.tokens; remaining -= skill.bytes;
  }
  return { skills, bodies, tokens };
}
export function routes({ home, personalDir }) {
  const dir = join(home, 'workbench'), file = join(dir, 'skills-last.json');
  // The offline demo injects a curated fixture directory, never a user's library.
  // Seed that isolated home's registry once. Normal homes always start empty.
  async function seedDemo() {
    if (personalDir !== join(home, 'demo-skills')) return;
    try { await realpath(registryPath(home)); return; } catch (e) { if (!missing(e)) throw e; }
    try {
      if (!(await lstat(personalDir)).isDirectory()) return;
      let count = 0;
      for await (const d of await opendir(personalDir)) {
        if (++count > maxSkills) break;
        if (!d.isDirectory()) continue;
        try { await register(home, join(personalDir, d.name, 'SKILL.md'), null, personalDir); }
        catch (e) { if (!(e instanceof Invalid)) throw e; }
      }
    } catch (e) { if (!missing(e)) throw e; }
  }
  let demoReady;
  function state() {
    try {
      const obj = JSON.parse(readFileSync(file, 'utf8'));
      if (!obj || Array.isArray(obj) || typeof obj !== 'object') throw Error();
      return new Map(Object.entries(obj).map(([pane, ids]) => [pane, idsOf(ids)]));
    } catch (e) { if (e.code === 'ENOENT') return new Map(); throw Error('无法读取上次选择'); }
  }
  function pane(url) {
    const key = url.searchParams.get('pane');
    if (!key?.trim() || key.length > 256) throw new Invalid('缺少有效的格标识');
    return key;
  }
  const route = (method, suffix, action) => ({ method, path: base + suffix, async handle(req, url, body) {
    try { return { status: 200, json: await action(url, body) }; }
    catch (e) { return { status: e instanceof Invalid ? 400 : 500, json: { error: e instanceof Invalid ? e.message : '无法读写本机 Skill 数据' } }; }
  } });
  return [
    route('GET', 'list', async url => {
      await (demoReady ??= seedDemo());
      const context = await scope(url.searchParams.get('project')), skills = [];
      for (const row of registry(home)) {
        const skill = await inspect(entryOf(row, context), false);
        if (skill) skills.push(skill);
      }
      return { skills };
    }),
    route('POST', 'register', (_, body) => register(home, body?.path, body?.project, personalDir)),
    route('POST', 'assemble', (_,body) => assemble(body?.ids,body?.project,personalDir,home)),
    route('GET', 'last', url => ({ ids: state().get(pane(url)) || [] })),
    route('POST', 'last', (url, body) => {
      const key = pane(url), ids = idsOf(body?.ids), data = state();
      data.set(key, ids);
      // No await in read/modify/rename: concurrent panes in the workbench server
      // cannot overwrite one another. Persist ids only, never paths or bodies.
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tmp = join(dir, `skills-last.${randomUUID()}.tmp`);
      try { writeFileSync(tmp, JSON.stringify(Object.fromEntries(data)), { mode: 0o600, flag: 'wx' }); renameSync(tmp, file); }
      finally { rmSync(tmp, { force: true }); }
      return { ids };
    })
  ];
}
