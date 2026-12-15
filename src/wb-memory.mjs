import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants, lstatSync, realpathSync, renameSync } from 'node:fs';
import { access, lstat, mkdir, open, opendir, readFile, realpath, rename, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const api = '/api/wb/memory/';
const personal = '个人';
const conflict = '文件已被其他程序修改或移走，未改动原件。请取消并重新打开。';
const readOnly = '这条来自只读来源，去原文件改';
const maxRead = 1024 * 1024;
const maxFiles = 512, maxEntries = 2048, maxDirs = 256, maxDepth = 8;
const headBytes = 4096, catalogTTL = 3000, searchBytes = 16 * maxRead;
const skipped = name => name.startsWith('.') || name === 'node_modules' || name === 'Library';
const broad = root => root === path.parse(root).root || root === homedir() || root === '/Volumes';
const requestLimit = 131072; // src/server.mjs JSON 请求限制
const markdown = /\.(?:md|markdown)$/i;
const idPattern = /^[0-9a-f]{64}$/;
const decode = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const exec = promisify(execFile);
const queues = new Map();

function fail(status, error) { throw Object.assign(new Error(error), { status }); }
function idFor(file) { return createHash('sha256').update(file).digest('hex'); }
function versionOf(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

async function configJSON(file, fallback, valid, error) {
  let text;
  try { text = await readFile(file, 'utf8'); }
  catch (e) { if (e.code === 'ENOENT') return fallback; throw e; }
  let value;
  try { value = JSON.parse(text); } catch { fail(500, error); }
  if (!valid(value)) fail(500, error);
  return value;
}

async function load(dir) {
  const { sources } = await configJSON(path.join(dir, 'memory.json'), { sources: [] }, config =>
    Array.isArray(config?.sources) && config.sources.every(s =>
      typeof s?.path === 'string' && !!s.path.trim() && !s.path.includes('\0') &&
      (s.project === undefined || (typeof s.project === 'string' && !!s.project.trim())) &&
      (s.readOnly === undefined || typeof s.readOnly === 'boolean')), 'memory.json 来源配置不合法');
  const exclusions = path.join(dir, 'memory-excluded.json');
  const excluded = await configJSON(exclusions, [], value =>
    Array.isArray(value) && value.every(id => typeof id === 'string' && idPattern.test(id)),
  '记忆排除表不合法，未读取来源');
  return { sources, exclusions, excluded: new Set(excluded) };
}

async function scan(root) {
  const paths = [];
  let visited = 0, directories = 0, limited = false;
  async function walk(dir, depth) {
    if (await realpath(dir) !== dir) return;
    directories++;
    for await (const entry of await opendir(dir)) {
      if (++visited > maxEntries || paths.length >= maxFiles) { limited = true; return; }
      if (skipped(entry.name)) continue;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth >= maxDepth || directories >= maxDirs) limited = true;
        else await walk(file, depth + 1);
      } else if (entry.isFile() && markdown.test(entry.name)) paths.push(file);
    }
  }
  await walk(root, 0);
  return { paths, limited };
}

function boundedSet(map, key, value, limit) {
  map.set(key, value);
  if (map.size > limit) map.delete(map.keys().next().value);
}

async function directoryFiles(cache, root, stat) {
  const version = versionOf(stat), hit = cache.get(root);
  if (hit?.version === version && hit.expires > Date.now()) return hit.result;
  const result = scan(root);
  boundedSet(cache, root, { version, result, expires: Date.now() + catalogTTL }, 32);
  try { return await result; }
  catch (e) { if (cache.get(root)?.result === result) cache.delete(root); throw e; }
}

// A cached path is only a hint. Re-evaluate membership, including overlapping
// read-only roots, against this request's config; never trust a cached grant.
function relativeName(root, file) {
  const parts = path.relative(root, file).split(path.sep);
  return parts.length <= maxDepth + 1 && !parts.some(skipped) ? path.join(path.basename(root), ...parts) : null;
}

function ordered(a, b) {
  if (a === b) return 0;
  if (a === personal) return -1;
  if (b === personal) return 1;
  return a.localeCompare(b, 'zh-CN');
}

async function catalog(dir, { sources, excluded }, cache, target) {
  const files = new Map(), warnings = [], readOnlyRoots = [];
  let full = false;
  for (const source of sources) {
    const project = source.project?.trim() || personal;
    const configured = path.resolve(dir, source.path);
    const name = path.basename(configured) || '/';
    function add(file, relative) {
      const id = idFor(file);
      if (excluded.has(id)) return;
      if (files.size >= maxFiles && !files.has(id)) { full = true; return; }
      const entry = files.get(id) || { id, file, readOnly: false, groups: new Map() };
      entry.readOnly ||= source.readOnly === true;
      if (!entry.groups.has(project)) entry.groups.set(project, relative);
      files.set(id, entry);
    }
    try {
      const stat = await lstat(configured, { bigint: true });
      const root = await realpath(configured);
      const resolved = await lstat(root, { bigint: true });
      if (stat.ino !== resolved.ino || stat.dev !== resolved.dev || stat.isSymbolicLink()) {
        warnings.push(`来源「${name}」已变动或是符号链接。`);
      } else if (stat.isDirectory() && !broad(root)) {
        if (source.readOnly) readOnlyRoots.push(root);
        if (target) {
          const relative = relativeName(root, target);
          if (relative) add(target, relative);
        } else if (files.size < maxFiles) {
          const { paths, limited } = await directoryFiles(cache, root, stat);
          if (limited) warnings.push(`「${name}」已达扫描上限。`);
          for (const file of paths) add(file, path.join(name, path.relative(root, file)));
        } else full = true;
      } else if (stat.isFile() && markdown.test(root)) {
        if (!target || target === root) add(root, name);
      } else {
        warnings.push(`「${name}」不是 Markdown 文件或目录，或是符号链接。`);
      }
    } catch (e) {
      const parent = e.code === 'ENOENT' ? await realpath(path.dirname(configured)).catch(() => null) : null;
      if (!excluded.has(idFor(configured)) && !(parent && excluded.has(idFor(path.join(parent, name))))) {
        warnings.push(`无法完整读取来源「${name}」。`);
      }
    }
  }
  if (full) warnings.push('已达扫描上限。');
  for (const entry of files.values()) entry.readOnly ||= readOnlyRoots.some(root => relativeName(root, entry.file));
  return { files, warnings };
}

async function summary(entry, cache) {
  const { file } = entry;
  const stat = await lstat(file, { bigint: true }), version = versionOf(stat);
  if (!stat.isFile() || await realpath(file) !== file) fail(404, '找不到这条记忆');
  if (stat.size > maxRead) fail(413, 'Markdown 文件超过 1 MiB，不能在记忆里打开');
  const hit = cache.get(file);
  if (hit?.version === version) return hit;
  const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (versionOf(await fd.stat({ bigint: true })) !== version) fail(409, conflict);
    const head = Buffer.alloc(Math.min(headBytes, Number(stat.size)));
    const { bytesRead } = await fd.read(head);
    let content;
    try {
      // Ignore an incomplete UTF-8 character only at a truncated prefix boundary.
      content = new TextDecoder('utf-8', { fatal: true }).decode(head.subarray(0, bytesRead), { stream: bytesRead < stat.size });
    } catch { fail(422, '只支持 UTF-8 Markdown 文件'); }
    const note = { stat, version, title: titleOf(content, file).slice(0, 256) };
    boundedSet(cache, file, note, maxFiles * 2);
    return note;
  } finally { await fd.close(); }
}

function titleOf(content, file) {
  const fallback = path.basename(file);
  const lines = content.replace(/^\uFEFF/, '').split(/\r?\n/);
  let start = 0, fence = '';
  if (/^---\s*$/.test(lines[0])) {
    const end = lines.findIndex((line, i) => i > 0 && /^(?:---|\.\.\.)\s*$/.test(line));
    if (end !== -1) start = end + 1;
  }
  for (let i = start; i < lines.length; i++) {
    const line = lines[i];
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = '';
      continue;
    }
    if (marker) { fence = marker[1]; continue; }
    const match = line.match(/^ {0,3}#{1,6}(?:[\t ]+(.*)|$)/);
    if (match) return match[1]?.trim().replace(/(?:^|\s)#+$/, '').trimEnd() || fallback;
    if (/^ {0,3}\S/.test(line) && !/^\s*(?:[-+*>]\s|\d+[.)]\s)/.test(line) &&
      /^ {0,3}(?:=+|-+)\s*$/.test(lines[i + 1] ?? '')) return line.trim();
  }
  return fallback;
}

async function readNote(entry, remaining = maxRead) {
  const { file } = entry;
  let fd;
  try {
    if (await realpath(file) !== file) fail(404, '找不到这条记忆');
    fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await fd.stat({ bigint: true });
    if (!stat.isFile()) fail(404, '找不到这条记忆');
    if (stat.size > maxRead) fail(413, 'Markdown 文件超过 1 MiB，不能在记忆里打开');
    if (stat.size > remaining) return null;
    const buffer = Buffer.alloc(Number(stat.size) + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await fd.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const version = versionOf(stat);
    if (offset !== Number(stat.size) || versionOf(await fd.stat({ bigint: true })) !== version ||
      await realpath(file) !== file || versionOf(await lstat(file, { bigint: true })) !== version) fail(409, conflict);
    let content;
    try { content = decode.decode(buffer.subarray(0, offset)); }
    catch { fail(422, '只支持 UTF-8 Markdown 文件'); }
    return { stat, version, content, title: titleOf(content.slice(0, headBytes), file).slice(0, 256) };
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ELOOP' || e.code === 'ENOTDIR') fail(404, '找不到这条记忆');
    throw e;
  } finally { await fd?.close(); }
}

function meta(entry, note, project) {
  return {
    id: entry.id, project, title: note.title, path: entry.groups.get(project),
    updatedAt: new Date(Number(note.stat.mtimeMs)).toISOString(), version: note.version,
    readOnly: entry.readOnly, ...(entry.readOnly ? { readOnlyReason: readOnly } : {}),
  };
}

function snippet(content, query) {
  let line = '';
  for (const [text] of content.matchAll(/[^\r\n]+/g)) {
    const trimmed = text.trim();
    if (!trimmed) continue;
    line ||= trimmed;
    if (!query || trimmed.toLowerCase().includes(query)) { line = trimmed; break; }
  }
  const start = Math.max(0, line.toLowerCase().indexOf(query) - 40);
  return (start ? '…' : '') + line.slice(start, start + 160) + (start + 160 < line.length ? '…' : '');
}

function assertCurrent(file, version) {
  let current;
  try {
    if (realpathSync(file) === file) {
      const stat = lstatSync(file, { bigint: true });
      if (stat.isFile()) current = versionOf(stat);
    }
  } catch (e) {
    if (!['ENOENT', 'ELOOP', 'ENOTDIR'].includes(e.code)) throw e;
  }
  if (current !== version) fail(409, conflict);
}

async function atomicWrite(file, data, mode, commit = rename) {
  const tmp = path.join(path.dirname(file), `.wb-memory-${randomUUID()}.tmp`);
  const fd = await open(tmp, 'wx', mode);
  try {
    try { await fd.writeFile(data); await fd.chmod(mode); await fd.sync(); } finally { await fd.close(); }
    await commit(tmp, file);
  } finally {
    await unlink(tmp).catch(e => { if (e.code !== 'ENOENT') throw e; });
  }
}

async function macTrash(file) {
  if (process.platform !== 'darwin') fail(501, '此系统不支持移到 macOS 废纸篓，未删除文件');
  await exec('/usr/bin/trash', [file], { timeout: 15000 });
}

function serialize(key, fn) {
  const next = (queues.get(key) || Promise.resolve()).then(fn);
  const done = next.catch(() => {});
  queues.set(key, done);
  return next.finally(() => { if (queues.get(key) === done) queues.delete(key); });
}

export function routes({ home, trash = macTrash }) {
  const dir = path.resolve(home, 'workbench');
  const directories = new Map(), titles = new Map(), known = new Map();
  function route(method, name, fn) {
    return { method, path: api + name, handle: async (_req, url, body) => {
      try {
        async function run() {
          const config = await load(dir);
          if (name === 'source') return fn(config, null, url, body);
          let scope = config, target;
          if (name === 'file') {
            const id = method === 'GET' ? url.searchParams.get('id') : body?.id;
            if (typeof id !== 'string' || !idPattern.test(id)) fail(400, '记忆标识不合法');
            target = known.get(id);
          }
          if (name === 'search') {
            const project = url.searchParams.get('project')?.trim();
            scope = { ...config, sources: config.sources.filter(source =>
              !source.project || source.project.trim() === personal || source.project.trim() === project) };
          }
          const data = await catalog(dir, scope, directories, target);
          for (const { id, file } of data.files.values()) boundedSet(known, id, file, maxFiles * 4);
          return fn(config, data, url, body);
        }
        // Only writes share the config/exclusion transaction. Slow reads never hold it.
        return { status: 200, json: await (method === 'GET' ? run() : serialize(dir, run)) };
      } catch (e) {
        return { status: e.status || 500, json: { error: e.status ? e.message : '无法访问记忆文件，请检查来源和文件权限。' } };
      }
    } };
  }

  function lookup(files, id, changed = false) {
    if (typeof id !== 'string' || !idPattern.test(id)) fail(400, '记忆标识不合法');
    const entry = files.get(id);
    if (!entry) {
      if (changed) fail(409, conflict);
      fail(404, '找不到这条记忆');
    }
    return entry;
  }

  async function forWrite(files, body) {
    const entry = lookup(files, body?.id, true);
    if (entry.readOnly) fail(403, readOnly);
    if (typeof body.version !== 'string' || !body.version) fail(400, '缺少文件版本，请重新打开');
    assertCurrent(entry.file, body.version);
    const note = await readNote(entry);
    if (note.version !== body.version) fail(409, conflict);
    return { entry, note };
  }

  return [
    route('POST', 'source', async ({ sources }, _, _url, b) => {
      if (!path.isAbsolute(b?.path || '') || typeof b.readOnly !== 'boolean') fail(400, '请选择来源及访问方式');
      const file = await realpath(b.path), info = await lstat(b.path);
      if (!(info.isDirectory() && !broad(file) || info.isFile() && markdown.test(file))) fail(400, '请选择文件夹或 Markdown 文件');
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const projects = await configJSON(path.join(dir,'projects.json'), [], Array.isArray, '项目配置无效');
      const project = b.project && projects.find(p => p.id === b.project);
      if (b.project && !project) fail(400,'项目不存在');
      const source = { path: file, ...(project ? {project:project.id} : {}), readOnly:b.readOnly };
      const others = sources.filter(s => path.resolve(dir,s.path) !== file || (s.project || personal) !== (source.project || personal));
      await atomicWrite(path.join(dir,'memory.json'), JSON.stringify({sources:[...others,source]}), 0o600);
      return {ok:true};
    }),
    route('GET', 'list', async (_config, { files, warnings }) => {
      const groups = new Map(), entries = [...files.values()];
      for (let i = 0; i < entries.length; i += 16) {
        const batch = entries.slice(i, i + 16);
        const notes = await Promise.allSettled(batch.map(entry => summary(entry, titles)));
        for (const [j, entry] of batch.entries()) {
          const { value: note, reason: e } = notes[j];
          if (e) {
            warnings.push(`「${entry.groups.values().next().value}」：${e.status ? e.message : '无法读取文件。'}`);
            continue;
          }
          for (const project of entry.groups.keys()) {
            if (!groups.has(project)) groups.set(project, []);
            groups.get(project).push(meta(entry, note, project));
          }
        }
      }
      return { groups: [...groups].sort(([a], [b]) => ordered(a, b)).map(([name, items]) => ({ name, items })), warnings };
    }),
    route('GET', 'file', async (_config, { files }, url) => {
      const entry = lookup(files, url.searchParams.get('id'));
      const project = url.searchParams.get('project');
      const group = entry.groups.has(project) ? project : entry.groups.keys().next().value;
      const note = await readNote(entry);
      return { ...meta(entry, note, group), content: note.content };
    }),
    route('PUT', 'file', async (_config, { files }, _url, body) => {
      const { entry, note } = await forWrite(files, body);
      if (typeof body.content !== 'string') fail(400, '缺少 Markdown 正文');
      if (!body.content.isWellFormed()) fail(400, 'Markdown 正文包含无效字符');
      if (Buffer.byteLength(JSON.stringify(body)) > requestLimit) fail(413, '保存内容超过请求大小限制');
      if (body.content !== note.content) {
        try { await access(entry.file, constants.W_OK); } catch { fail(403, '原文件没有写入权限。'); }
        await atomicWrite(entry.file, body.content, Number(note.stat.mode & 0o777n), (tmp, file) => {
          assertCurrent(file, note.version);
          renameSync(tmp, file);
        });
      }
      const project = entry.groups.has(body.project) ? body.project : entry.groups.keys().next().value;
      let saved;
      try { saved = await readNote(entry); }
      catch { fail(409, '保存后无法核对文件，请重新打开确认内容。'); }
      if (saved.content !== body.content) fail(409, '保存后文件又被改动，请重新打开确认内容。');
      return meta(entry, saved, project);
    }),
    route('DELETE', 'file', async ({ excluded, exclusions }, { files }, _url, body) => {
      const { entry, note } = await forWrite(files, body);
      if (body.confirmed !== true) fail(400, '请先确认删除');
      const persist = () => atomicWrite(exclusions, JSON.stringify([...excluded].sort(), null, 2) + '\n', 0o600);
      excluded.add(entry.id);
      // 先落排除表：废纸篓成功后，即使工作台中断或原路径被恢复，也不会再被检索。
      await persist();
      try { assertCurrent(entry.file, note.version); }
      catch (e) { excluded.delete(entry.id); await persist(); throw e; }
      try { await trash(entry.file); }
      catch (e) {
        // 超时等情况可能已经移动文件；只有能确认原件未变时才撤销排除。
        let originalIsCurrent = false;
        try { assertCurrent(entry.file, note.version); originalIsCurrent = true; } catch { /* 无法确认 */ }
        if (originalIsCurrent) {
          excluded.delete(entry.id);
          await persist();
          fail(e.status || 500, e.status ? e.message : '无法移到 macOS 废纸篓，原件仍在。');
        }
        fail(500, '无法确认是否已移到废纸篓；此路径暂不参与检索，请检查原文件和废纸篓。');
      }
      return { ok: true };
    }),
    route('GET', 'search', async (_config, { files, warnings }, url) => {
      const project = url.searchParams.get('project')?.trim();
      const q = url.searchParams.get('q')?.trim().toLowerCase() || '';
      if (q.length > 256) fail(400, '搜索词过长');
      const results = [];
      let remaining = searchBytes;
      for (const entry of files.values()) {
        const group = entry.groups.has(project) ? project : personal;
        if (!entry.groups.has(group)) continue;
        let note;
        try { note = await readNote(entry, remaining); } catch { continue; }
        if (!note) { warnings.push('已达搜索上限。'); break; }
        remaining -= Number(note.stat.size);
        const relative = entry.groups.get(group);
        if (![note.title, relative, note.content].some(s => s.toLowerCase().includes(q))) continue;
        results.push({ title: note.title, path: relative, snippet: snippet(note.content, q) });
        if (results.length === 30) break;
      }
      return { results, ...(warnings.length ? { warnings } : {}) };
    }),
  ];
}
