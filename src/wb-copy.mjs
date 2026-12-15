import path from 'node:path';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { atomic } from './storage.mjs';
import { isObject, platforms, readConfig } from './config.mjs';
import { fail, media } from './app-files.mjs';
import { fingerprint } from './media.mjs';
import { validateSpec } from './jobs.mjs';
import { bj, nextPublishTime, parseSchedule } from './time.mjs';
import { categories, inspect, targetFor } from './wb-copy-rules.mjs';

const names = { douyin:'抖音', kuaishou:'快手', tencent:'视频号', xiaohongshu:'小红书', bilibili:'B 站' };
const manual = ['登录过期', '验证码', '结果未知'];
const pending = new Map();
const read = f => JSON.parse(readFileSync(f, 'utf8'));
const write = (f, value) => atomic(f, JSON.stringify(value, null, 2) + '\n');
const quote = s => "'" + s.replaceAll("'", "'\\''") + "'";
function only(value, fields) {
  if (!isObject(value) || Object.keys(value).some(key => !fields.includes(key))) fail(`仅接受 ${fields.join('、')}`);
}
const strings = v => Array.isArray(v) && v.every(s => typeof s === 'string');
function reset(p) {
  p.state = 'draft';
  p.approvedAt = null;
  p.readback = null;
}
function initial(projectId, config, now) {
  const scheduleAt = nextPublishTime(now, config.defaultPublishTime);
  const drafts = platforms.map(platform => {
    const p = { platform, version:1, title:'', desc:'', tags:[], cover:null, coverHash:null,
      visibility:'public', aiDeclared:true, manual, scheduleAt, platformExtra:{}, account:config.platforms[platform].nickname };
    reset(p);
    return [platform, p];
  });
  return { projectId, revision:0, video:null, videoHash:null, drafts:Object.fromEntries(drafts) };
}

// Store paths, never duplicate originals. Reuse the asset library's signed thumbnail and credits.
function assetInfo(home, state) {
  const dir = path.join(home, 'workbench'), index = path.join(dir, 'assets.json');
  const rows = existsSync(index) ? read(index).filter(a => a.project === state.projectId) : [];
  return hash => {
    const a = hash && rows.find(row => row.sha256 === hash);
    if (!a) return {};
    const authors = [...new Set(a.origins.map(o => o.author).filter(Boolean))];
    const thumbnail = /^[a-f\d-]{36}$/.test(a.id) && existsSync(path.join(dir, 'asset-thumbs', a.id + '.jpg'))
      ? `/api/wb/assets/thumb?id=${a.id}` : null;
    return { authors, thumbnail };
  };
}

// Avoid re-reading a multi-GB video on each keystroke-save. Never trust this
// shortcut at export. Inode and ctime also catch same-size, backdated edits.
const recent = new Map();
function hashReader(force) {
  const hashes = new Map();
  return file => {
    if (!file) return null;
    if (!hashes.has(file)) {
      try {
        const s = statSync(file, { bigint:true });
        if (!s.isFile() || !s.size) return null;
        const stamp = [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');
        const last = recent.get(file);
        const digest = !force && last?.stamp === stamp ? last.digest : fingerprint(file).sha256;
        hashes.set(file, digest);
        recent.set(file, {stamp,digest});
        if (recent.size > 64) recent.delete(recent.keys().next().value);
      } catch { hashes.set(file, null); }
    }
    return hashes.get(file);
  };
}

function refresh(state, config, hash) {
  const videoHash = hash(state.video);
  const changed = videoHash !== state.videoHash;
  state.videoHash = videoHash;
  let dirty = changed;
  for (const p of Object.values(state.drafts)) {
    const account = config.platforms[p.platform].nickname, coverHash = hash(p.cover);
    if (changed || account !== p.account || coverHash !== p.coverHash) {
      Object.assign(p, { account, coverHash });
      reset(p);
      dirty = true;
    }
  }
  return dirty;
}

async function patch(state, b, hash) {
  only(b, ['projectId', 'revision', 'video', 'drafts']);
  if ('video' in b) {
    state.video = (await media('video', b.video)).file;
    const digest = hash(state.video);
    if (!digest) fail('成片为空或不可用');
    if (digest !== state.videoHash) Object.values(state.drafts).forEach(reset);
    state.videoHash = digest;
  }
  if (!('drafts' in b)) return;
  only(b.drafts, platforms);
  for (const [platform, updates] of Object.entries(b.drafts)) {
    only(updates, ['title','desc','tags','cover','visibility','scheduleAt','platformExtra','aiDeclared']);
    const old = state.drafts[platform], p = { ...old, ...updates };
    if (typeof p.title !== 'string' || typeof p.desc !== 'string' || !strings(p.tags) ||
        !['public','private','friends'].includes(p.visibility) || p.aiDeclared !== true) fail('标题、正文、话题、可见性或 AI 声明无效');
    if (p.scheduleAt !== null) parseSchedule(p.scheduleAt);
    only(p.platformExtra, platform === 'bilibili' ? ['category','tid'] : platform === 'tencent' ? ['shortTitle'] : []);
    const { category, tid, shortTitle } = p.platformExtra;
    if (category !== undefined && (typeof category !== 'string' || tid !== undefined) ||
        tid !== undefined && !Number.isSafeInteger(tid) || shortTitle !== undefined && typeof shortTitle !== 'string') fail('分区或短标题无效');
    if ('cover' in updates) {
      p.cover = p.cover === null ? null : (await media('image', p.cover)).file;
      p.coverHash = hash(p.cover);
      if (p.cover && !p.coverHash) fail('封面为空或不可用');
    }
    if (!isDeepStrictEqual(p, old) || old.state === 'returned') {
      reset(p);
      if (state.revision && (old.title || old.desc || old.tags.length || old.state !== 'draft')) p.version++;
      state.drafts[platform] = p;
    }
  }
}

function handoff(dir, state, p, config, now) {
  const spec = { video:state.video, cover:p.cover, aiDeclared:p.aiDeclared, targets:[targetFor(p, config)] };
  validateSpec(spec, config, now); // includes checkPlatform; never enable an adapter here
  const folder = path.join(dir, 'specs');
  mkdirSync(folder, { recursive:true, mode:0o700 });
  const file = path.join(folder, `${state.projectId}-${p.platform}-${state.revision}.json`);
  write(file, spec);
  return { path:file, command:`autopub job create --spec ${quote(file)} --dry-run`,
    notice:'仅写入 spec，未创建任务。当前 CLI 的 job create 不接受 --dry-run，此命令仅供对照。' };
}

function view(home, state, config, now) {
  const asset = assetInfo(home, state);
  const drafts = Object.values(state.drafts).map(p => {
    const result = inspect(p, config, now);
    return [p.platform, { ...p, ...result, name:names[p.platform], enabled:config.platforms[p.platform].enabled,
      coverInfo:asset(p.coverHash) }];
  });
  return { ...state, videoInfo:asset(state.videoHash), categories, drafts:Object.fromEntries(drafts) };
}

async function transact(home, action, b) {
  const id = b?.projectId;
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,96}$/.test(id)) fail('项目编号无效');
  const dir = path.resolve(home, 'workbench', 'copy'), file = path.join(dir, `${id}.json`);
  // A second pane must not confirm a different version while media() is resolving a path.
  const work = async () => {
    const config = readConfig(home), now = Date.now(), hash = hashReader(action === 'spec');
    const state = existsSync(file) ? read(file) : initial(id, config, now);
    if (state.projectId !== id) fail('项目编号不匹配',409);
    const save = () => {
      mkdirSync(dir, { recursive:true, mode:0o700 });
      state.revision++;
      write(file, state);
    };
    if (refresh(state, config, hash)) save();
    if (action === 'state') return view(home, state, config, now);
    if (b.revision !== state.revision) fail('成片或稿件已变化，请重新查看后再操作',409);
    if (action === 'save') {
      await patch(state, b, hash);
    } else {
      only(b, ['projectId','revision','platform', ...(action === 'readback' ? ['filled'] : [])]);
      if (!platforms.includes(b.platform)) fail('请选择一个平台');
      const p = state.drafts[b.platform];
      if (action === 'readback') {
        const { title, desc, tags, shortTitle } = b.filled ?? {};
        if (typeof title !== 'string' || title.startsWith('autopub-dryrun-') || typeof desc !== 'string' ||
            !strings(tags) || (p.platform === 'tencent' && typeof shortTitle !== 'string')) fail('缺少正式稿的实际平台回读');
        p.readback = { title, desc, tags, ...(p.platform === 'tencent' ? {shortTitle} : {}) };
        if (inspect(p, config, now).checks.length) { p.state = 'draft'; p.approvedAt = null; }
      } else if (action === 'return') {
        p.state = 'returned';
        p.approvedAt = null;
      } else {
        if (!state.videoHash) fail('请先选择可用成片',409);
        const { checks } = inspect(p, config, now);
        if (checks.length) fail(checks.join('；'),409);
        if (action === 'spec') {
          if (p.state !== 'approved') fail('请先核准这一端',409);
          return handoff(dir, state, p, config, now);
        }
        if (action !== 'approve' || p.state !== 'draft') fail('只有待核准稿可核准',409);
        p.state = 'approved';
        p.approvedAt = bj(now);
      }
    }
    save();
    return view(home, state, config, now);
  };
  const job = (pending.get(file) ?? Promise.resolve()).then(work);
  const tail = job.catch(() => {});
  pending.set(file, tail);
  try { return await job; } finally { if (pending.get(file) === tail) pending.delete(file); }
}

// Trusted integration only: the browser cannot set its own platform verification result.
export function recordReadback({home, ...input}) { return transact(home, 'readback', input); }

export function routes({home}) {
  return ['state','save','approve','return','spec'].map(action => ({
    method:action === 'state' ? 'GET' : 'POST', path:'/api/wb/copy/' + action,
    async handle(req, url, body) {
      try {
        const input = action === 'state' ? { projectId:url.searchParams.get('projectId') } : body;
        return { status:200, json:await transact(home, action, input) };
      } catch (e) { return { status:e.status || 400, json:{error:e.message} }; }
    },
  }));
}
