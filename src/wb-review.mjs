import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { routes as assetRoutes } from './wb-assets.mjs';
import { usableFormat } from './wb-assets-media.mjs';
import { media, fail } from './app-files.mjs';

const ROOT = '/api/wb/review/';
const writers = new Map();
const sorted = (items) => items.sort((a, b) => a.t - b.t);
const validId = id => typeof id === 'string' && /^[\w-]{1,128}$/.test(id);

// Also serialize separate mounts of the module in the same workbench process.
async function serial(key, fn) {
  const work = (writers.get(key) || Promise.resolve()).then(fn);
  const tail = work.catch(() => {});
  writers.set(key, tail);
  try { return await work; } finally { if (writers.get(key) === tail) writers.delete(key); }
}

async function checkEntry(file, directory) {
  try {
    const s = await lstat(file);
    if (directory ? !s.isDirectory() : !s.isFile()) fail('审片目录或文件不安全', 403);
    return true;
  } catch (e) { if (e.code === 'ENOENT') return false; throw e; }
}

async function load(dir) {
  const file = path.join(dir, 'notes.json');
  if (!await checkEntry(path.dirname(dir), true) || !await checkEntry(dir, true) || !await checkEntry(file, false)) return [];
  const { versions } = JSON.parse(await readFile(file, 'utf8'));
  if (!Array.isArray(versions)) fail('无法读取审片记录', 500);
  return versions;
}

async function store(dir, versions) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, randomUUID());
  try {
    await writeFile(tmp, JSON.stringify({ versions }, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    await rename(tmp, path.join(dir, 'notes.json'));
  } finally { await rm(tmp, { force: true }); }
}

// Both the pin and a hand-typed timecode use the same tenth-of-a-second clock.
function timed(raw, duration) {
  let text = typeof raw === 'string' ? raw : raw?.text;
  if (typeof text !== 'string') fail('请填写时间点和内容');
  text = text.trim();
  let at = raw?.time;
  const prefix = text.match(/^(?:\[(\d{1,5}:[0-5]\d(?:\.\d)?)\]|(\d{1,5}:[0-5]\d(?:\.\d)?)(?![.\d]))\s*/);
  if (prefix) { at = prefix[1] || prefix[2]; text = text.slice(prefix[0].length).trim(); }
  else if (/^\[?\d+:/.test(text)) fail('时间码有误，例如 00:08 或 00:08.4');
  const m = typeof at === 'string' && /^(\d{1,5}):([0-5]\d)(?:\.(\d))?$/.exec(at);
  if (!m) fail('请填写时间点，例如 00:08 或 00:08.4');
  const t = +m[1] * 60 + +m[2] + Number(m[3] || 0) / 10;
  if (duration && t > Math.round(duration * 10) / 10) fail('时间点超出整片时长');
  if (!text || text.length > 4000) fail('请填写内容，最多 4000 字');
  return { t, text };
}

function note(input, version) {
  const kind = input?.kind ?? 'edit';
  if (!['edit', 'storyboard'].includes(kind)) fail('请选择纯剪辑或动到分镜内容');
  return { id: randomUUID(), v: version.v, kind, ...timed(input, version.duration) };
}

function decision(v) {
  const { app, external } = v.results;
  if (v.choice) return { result: v.results[v.choice], conflict: false };
  if (app && external) {
    const content = r => JSON.stringify([r.verdict, r.notes.map(({ t, text, kind }) => [t, text, kind])]);
    if (content(app) !== content(external)) return { result: null, conflict: true };
  }
  return { result: app || external || null, conflict: false };
}

function submit(v, b) {
  const { channel, verdict } = b;
  if (!['app', 'external'].includes(channel) || !['pass', 'revise'].includes(verdict)) fail('请选择渠道和审片结果');
  if (v.choice || v.results[channel]) fail('本轮该渠道已经提交', 409);
  let notes = v.notes;
  if (channel === 'app') {
    if (b.revision !== v.revision) fail('本轮意见有变化，请刷新后再确认', 409);
  } else {
    if (b.notes != null && !Array.isArray(b.notes)) fail('外部意见格式不正确');
    notes = sorted((b.notes || []).map(n => note(n, v)));
  }
  if (verdict === 'revise' && !notes.length) fail('请先记下要改的地方');
  v.results[channel] = { channel, verdict, notes, v: v.v, hash: v.hash, round: v.round, at: new Date().toISOString() };
}

function authors(asset) {
  return [...new Set(asset.origins.map(o => o.author).filter(Boolean))].join('、');
}

export function routes({ home }) {
  // Workbench owns projects; assets owns files, provenance and SHA-256. Its list
  // rechecks changed files and resolves alternate copies of the same bytes.
  const list = assetRoutes({ home }).find(r => r.path === '/api/wb/assets/list');
  const root = path.resolve(home, 'workbench', 'review');
  async function request(action, input) {
    const id = input.projectId;
    if (id != null && !validId(id)) fail('项目编号无效');
    const listed = await list.handle();
    if (listed.status !== 200) fail('读取素材失败', listed.status);
    const { projects, assets } = listed.json;
    if (!id && action === 'state') return { json: { projects } };
    const project = projects.find(p => p.id === id);
    if (!project) fail('找不到项目', 404);
    const dir = path.join(root, id);
    const versions = await load(dir), last = versions.at(-1);
    const videos = assets.filter(a => a.project === id && a.type === 'video' && a.sha256 && a.path &&
      ['已保存原件', '引用本地文件'].includes(a.status) && /\.(mp4|mov|webm|m4v)$/i.test(a.path));
    const source = v => videos.find(a => a.id === v.assetId && a.sha256 === v.hash);
    function view(v) {
      const { result, conflict } = decision(v), asset = source(v);
      const approved = !!asset && result?.verdict === 'pass' && result.hash === v.hash && result.v === v.v && result.round === v.round;
      const video = asset ? `${ROOT}video?projectId=${id}&v=${v.v}&hash=${v.hash}` : null;
      return { ...v, author: asset && authors(asset) || v.author, video, result, conflict, approved };
    }
    if (action === 'video') {
      const v = versions.find(v => String(v.v) === input.v);
      if (!v || input.hash !== v.hash) fail('版本不存在', 404);
      const a = source(v);
      if (!a) fail('视频已移动或内容已改变', 409);
      const f = await media('video', a.path);
      return { file: f.file, mime: f.type };
    }
    if (action === 'version') {
      if ((last?.round ?? null) !== (input.base ?? null)) fail('已有新版，请刷新后再登记', 409);
      if (last && decision(last).conflict) fail('请先选定本轮结果', 409);
      const a = videos.find(a => a.id === input.assetId);
      if (!a) fail('请选择本项目的整片', 404);
      const changes = input.changes ?? [];
      if (!Array.isArray(changes) || (last && !changes.length)) fail('请写清改了哪儿和对应时间点');
      if (a.sha256 === last?.hash) fail('视频和上一版相同');
      const f = await media('video', a.path);
      if (await usableFormat(f.file, a.size) !== (f.type === 'video/webm' ? 'webm' : 'mp4')) fail('不是可播放的视频文件');
      if (input.compressed !== undefined && typeof input.compressed !== 'boolean') fail('请确认是否为压缩预览');
      versions.push({ v: versions.length + 1, round: randomUUID(), assetId: a.id, hash: a.sha256,
        name: a.name, author: authors(a), duration: a.duration, compressed: input.compressed === true,
        changes: sorted(changes.map(c => timed(c, a.duration))), notes: [], revision: 0, results: {} });
    } else if (action !== 'state') {
      if (!last || last.v !== input.v || last.round !== input.round || last.hash !== input.hash) fail('不是当前审片版本，请刷新', 409);
      if (!source(last) && action !== 'resolve') fail('视频已移动或内容已改变', 409);
      if (action === 'note') {
        if (decision(last).result || decision(last).conflict) fail('本轮已提交，只读', 409);
        if (input.remove !== undefined) {
          const i = last.notes.findIndex(n => n.id === input.remove);
          if (i === -1) fail('没有这条意见', 404);
          last.notes.splice(i, 1);
        } else {
          last.notes.push(note(input, last));
          sorted(last.notes);
        }
        last.revision++;
      } else if (action === 'result') submit(last, input);
      else if (action === 'resolve') {
        if (!decision(last).conflict || !['app', 'external'].includes(input.channel)) fail('没有可选的冲突结果', 409);
        last.choice = input.channel;
      }
    }
    if (action !== 'state') await store(dir, versions);
    return { json: { project, versions: versions.map(view), videos: videos.map(a => ({ id: a.id, name: a.name, author: authors(a) })) } };
  }
  return ['state', 'video', 'version', 'note', 'result', 'resolve'].map(action => {
    const method = ['state', 'video'].includes(action) ? 'GET' : 'POST';
    return { method, path: ROOT + action, async handle(req, url, body) {
      try {
        const input = method === 'GET' ? Object.fromEntries(url.searchParams) : body || {};
        const result = await serial(path.join(root, validId(input.projectId) ? input.projectId : ''), () => request(action, input));
        return { status: 200, ...result };
      } catch (e) { return { status: e.status || 500, json: { error: e.status ? e.message : '读写审片记录失败' } }; }
    } };
  });
}
