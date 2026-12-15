import { randomUUID } from 'node:crypto';
import { constants, closeSync, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomic } from './storage.mjs';
import { routes as assetRoutes } from './wb-assets.mjs';
import { parseBoard, splitRefs } from './wb-boards-parse.mjs';
export { parseBoard };

const root = '/api/wb/boards/';
const fail = (message, status = 400) => { throw Object.assign(Error(message), { status }); };
const number = x => {
  if (!/^[1-9]\d*$/.test(String(x)) || !Number.isSafeInteger(+x) || !['number', 'string'].includes(typeof x)) fail('镜号或版本号无效');
  return +x;
};
function text(x, field) {
  if (typeof x !== 'string' || !x.trim()) fail(`缺少${field}`);
  return x.trim();
}
function source(b) {
  // Only the ordered receipt from wb-skills. Never persist bodies or prompt history.
  if (!Array.isArray(b.skills)) fail('缺少本次 Skill 选择记录');
  const skills = b.skills.map(s => {
    const row = {};
    for (const key of ['id', 'name', 'version']) if (s?.[key] != null) row[key] = text(s[key], 'Skill 信息');
    if (!row.id && !row.name) fail('Skill 信息无效');
    return row;
  });
  return { sessionId: text(b.sessionId, '来源会话'), agent: text(b.agent, 'Agent'), skills };
}
function read(file, fallback) {
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    if (!fstatSync(fd).isFile()) fail('分镜文件无效', 409);
    return JSON.parse(readFileSync(fd, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return fallback;
    throw e;
  } finally { if (fd !== undefined) closeSync(fd); }
}
function folder(home, projectId, create) {
  if (typeof projectId !== 'string' || !/^[\p{L}\p{N}_-]{1,128}$/u.test(projectId)) fail('项目编号无效');
  let dir = home;
  for (const part of ['workbench', 'boards', projectId]) {
    dir = join(dir, part);
    if (create) mkdirSync(dir, { recursive: true, mode: 0o700 });
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) fail('分镜目录无效', 409);
  }
  return dir;
}
function versions(dir) {
  let files;
  try { files = readdirSync(dir); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  return files.filter(s => /^v[1-9]\d*\.json$/.test(s)).map(s => number(s.slice(1, -5))).sort((a,b) => a - b);
}
const file = (dir, v) => join(dir, `v${v}.json`);
const selected = dir => read(join(dir, 'final.json'), { version: null });
function record(dir, version) {
  const data = read(file(dir, number(version)));
  if (!data) fail('找不到这版分镜', 404);
  if (data.version !== +version) fail('分镜版本不匹配', 409);
  return data;
}
function put(dir, data) {
  // Publish a fully-written file without replacing a concurrent writer's version.
  const temp = join(dir, randomUUID() + '.tmp');
  try {
    const version = (versions(dir).at(-1) || 0) + 1;
    const row = { version, createdAt: new Date().toISOString(), ...data };
    writeFileSync(temp, JSON.stringify(row, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    linkSync(temp, file(dir, version));
    return { version, structured: row.structured, needsSkillPick: false };
  } catch (e) {
    if (e.code === 'EEXIST') fail('有新版本，请刷新再试', 409);
    throw e;
  } finally { rmSync(temp, { force: true }); }
}
function findShot(board, n) {
  const shot = board.shots.find(r => r.n === n);
  if (!shot) fail(`这版没有第 ${n} 镜`, 422);
  return shot;
}
function expand(dir, version) {
  const head = record(dir, version), chain = [];
  let base = head;
  while (base.diff) {
    if (!(base.baseVersion < base.version)) fail('无法还原分镜', 409);
    chain.push(base);
    base = record(dir, base.baseVersion);
  }
  const board = { ...head, shots: base.shots };
  for (const { diff: [patch] } of chain.reverse()) {
    const target = findShot(board, patch.n);
    if (patch === head.diff[0]) board.before = { ...target };
    Object.assign(target, patch);
  }
  return board;
}
const keys = ['duration', 'picture', 'line', 'refs'];
function difference(old, patch) {
  if (!patch || Object.keys(patch).some(k => !keys.includes(k))) fail('只能修改这一镜的画面、台词、时长和引用素材');
  const diff = { n: old.n };
  for (const key of keys) if (Object.hasOwn(patch, key)) {
    let v = patch[key];
    if (key === 'refs' && Array.isArray(v) && v.every(s => typeof s === 'string')) v = splitRefs(v);
    else if (typeof v !== 'string') fail('镜头字段格式错误');
    else v = key === 'refs' ? splitRefs(v) : v.trim();
    if (key === 'picture' && !v) fail('画面不能为空');
    if (JSON.stringify(v) !== JSON.stringify(old[key])) diff[key] = v;
  }
  if (Object.keys(diff).length === 1) fail('这一镜没有变化', 422);
  return [diff];
}
// Persist completed turns here (not from SSE subscribers, which may reconnect
// or be open in several windows). Use exactly the same validation as /result.
export function boardTurn(home, projectId, { baseVersion, shotNo }, handoff) {
  const dir = folder(home, projectId, false);
  const board = baseVersion == null ? null : expand(dir, baseVersion);
  if (shotNo != null && !board) fail('缺少基版');
  const shot = shotNo == null ? null : findShot(board, number(shotNo));
  // After a handoff the composer is the entire approved package. The base
  // remains a local merge target, not implicit material sent to the new CLI.
  const context = handoff ? null : shot ?? (board?.structured ? board.shots : board?.raw);
  const instruction = `只返回${shot ? `第 ${shot.n} 镜，保留镜号` : '整版分镜'}的 Markdown 表格（镜号、画面、台词、时长、引用素材）。不要写文件。`;
  return {
    prompt: instruction + (context ? '\n原稿：' + JSON.stringify(context) : '') + '\n',
    save: result => saveResult(folder(home, projectId, true), { ...result, baseVersion, shotNo }),
  };
}
function saveResult(dir, b) {
  text(b.text, '分镜原文');
  const meta = { source: source(b) };
  if (b.baseVersion != null) {
    meta.baseVersion = number(b.baseVersion);
    record(dir, meta.baseVersion);
  }
  if (b.shotNo == null) return put(dir, { ...meta, ...parseBoard(b.text) });
  const n = number(b.shotNo), old = findShot(expand(dir, meta.baseVersion), n);
  const parsed = parseBoard(b.text, old);
  if (!parsed.structured) return put(dir, { ...meta, shotNo: n, ...parsed });
  if (parsed.shots.length !== 1 || parsed.shots[0].n !== n) fail(`只能提交第 ${n} 镜`, 422);
  const { n: ignored, ...patch } = parsed.shots[0];
  return put(dir, { ...meta, structured: true, diff: difference(old, patch) });
}

function reference(ref, assets) {
  const link = ref.match(/^!?\[([^\]]*)\]\(([^)]+)\)$/);
  const key = (link?.[2] || ref).replace(/^(?:asset:|@)/, '');
  const same = assets.filter(a => a.name === key || a.path === key || a.origins.some(o => o.source === key));
  const asset = assets.find(a => a.id === key) || (same.length === 1 && same[0]);
  if (!asset) return { title: link?.[1] || ref, path: null, source: /^https?:\/\//i.test(key) ? key : null,
    status: same.length > 1 ? '同名素材，待确认' : /^https?:\/\//i.test(key) ? '仅存出处' : '未找到素材', authors: [] };
  const sources = [...new Set(asset.origins.map(o => o.source || (!asset.path && o.originalPath)).filter(Boolean))];
  const authors = [...new Set(asset.origins.map(o => o.author).filter(Boolean))];
  return { id: asset.id, title: asset.name, authors, path: asset.path, source: sources.join('、') || null,
    status: asset.status, thumbnail: asset.thumbnail };
}
function manifest(board, assets) {
  const byKey = new Map();
  for (const shot of board.shots) for (const ref of shot.refs) {
    const data = reference(ref, assets), key = data.id || ref;
    if (!byKey.has(key)) byKey.set(key, { ...data, refs: [], shots: [] });
    const row = byKey.get(key);
    if (!row.refs.includes(ref)) row.refs.push(ref);
    if (!row.shots.includes(shot.n)) row.shots.push(shot.n);
  }
  return [...byKey.values()];
}
const esc = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/([\\|`*[\]])/g, '\\$1').replace(/\r?\n/g, '<br>');
const row = cells => `| ${cells.map(esc).join(' | ')} |`;
function markdown(board, includeManifest = true) {
  const { version, final, structured, shots, assets, raw } = board;
  const lines = [`# 分镜（${final ? '定稿 ' : ''}v${version}）`, ''];
  if (structured) lines.push('| 镜号 | 画面 | 台词 | 时长 | 引用素材 |', '|---|---|---|---|---|',
    ...shots.map(s => row([s.n, s.picture, s.line, s.duration, s.refs.join('、') || '还没有图'])));
  else lines.push('未结构化', '', raw);
  if (!includeManifest) return lines.join('\n') + '\n';
  lines.push('', '## 引用素材清单', '', '| 素材 | 用在 | 状态 | 位置或出处 | 作者 |', '|---|---|---|---|---|',
    ...assets.map(a => row([a.title, a.shots.map(n => `第 ${n} 镜`).join('、'), a.status,
      [a.path, a.source].filter(Boolean).join(' · '), a.authors.join('、')])), '');
  return lines.join('\n');
}
function changed(left, right) {
  const a = new Map(left.shots.map(s => [s.n, JSON.stringify(s)]));
  const b = new Map(right.shots.map(s => [s.n, JSON.stringify(s)]));
  return [...new Set([...a.keys(), ...b.keys()])].filter(n => a.get(n) !== b.get(n));
}

const deciding = new Set();
async function finalize(home, dir, b) {
  if (deciding.has(dir)) fail('正在更换定稿，请刷新', 409);
  deciding.add(dir);
  try {
    const current = selected(dir), board = expand(dir, b.version);
    if (current.version !== b.expectedFinal) fail('定稿已变化，请重新比较', 409);
    if (!board.structured && board.shotNo) fail('未结构化的单镜结果不能替换整版', 422);
    const progress = await syncWork(home, b.projectId, board, current);
    atomic(join(dir, 'final.json'), JSON.stringify({ version: board.version, ...progress }));
    return { finalVersion: board.version, ...progress };
  } finally { deciding.delete(dir); }
}
async function syncWork(home, projectId, board, current) {
  const works = await import('./wb-works.mjs').catch(e => {
    if (e.code === 'ERR_MODULE_NOT_FOUND' && e.url === new URL('./wb-works.mjs', import.meta.url).href) return null;
    throw e;
  });
  if (!works) return { progressSynced: false };
  // WB-09 owns the project file and compares its hash inside its write lock.
  // Never overwrite an unrelated draft or put the asset paths / Skill receipt in a handoff.
  const { baseHash } = works.commitWork({ home, projectId, path: '分镜.md', baseHash: current.workHash ?? null,
    content: markdown({ ...board, final: true }, false) });
  return { progressSynced: true, workHash: baseHash };
}

export function routes({ home }) {
  const listAssets = assetRoutes({ home }).find(r => r.path === '/api/wb/assets/list');
  async function catalog(id) {
    const { status, json } = await listAssets.handle();
    if (status !== 200) fail('无法读取素材清单', status);
    return json.assets.filter(a => !a.project || a.project === id);
  }
  function view(dir, version, assets) {
    const board = expand(dir, version);
    return { ...board, final: selected(dir).version === board.version, file: file(dir, version), assets: manifest(board, assets) };
  }
  const route = (method, suffix, action) => ({ method, path: root + suffix, async handle(req, url, body) {
    try {
      const b = method === 'GET' ? Object.fromEntries(url.searchParams) : body || {};
      const dir = folder(home, b.projectId, suffix === 'result');
      return { status: 200, json: await action(dir, b) };
    } catch (e) {
      return { status: e.status || 500, json: { error: e.status ? e.message : '分镜读写失败', diff: e.details?.diff } };
    }
  } });
  return [
    route('GET', 'list', dir => ({ versions: versions(dir), finalVersion: selected(dir).version })),
    route('GET', 'get', async (dir, b) => view(dir, b.version, await catalog(b.projectId))),
    route('GET', 'compare', async (dir, b) => {
      if (number(b.left) === number(b.right)) fail('请选择不同版本');
      const assets = await catalog(b.projectId), left = view(dir, b.left, assets), right = view(dir, b.right, assets);
      return { left, right, changed: changed(left, right) };
    }),
    route('POST', 'result', saveResult),
    route('POST', 'rewrite', (dir, b) => {
      const request = { projectId: b.projectId, needsSkillPick: true };
      if (b.baseVersion != null) { request.baseVersion = number(b.baseVersion); record(dir, request.baseVersion); }
      if (b.shotNo != null) {
        request.shotNo = number(b.shotNo);
        findShot(expand(dir, request.baseVersion), request.shotNo);
      }
      return request;
    }),
    route('POST', 'edit', (dir, b) => {
      const baseVersion = number(b.baseVersion), old = findShot(expand(dir, baseVersion), number(b.shotNo));
      const diff = difference(old, b.patch);
      return put(dir, { baseVersion, diff, structured: true, source: { manual: true } });
    }),
    route('POST', 'finalize', (dir, b) => finalize(home, dir, b)),
    route('GET', 'export', async (dir, b) => {
      const { file, before, ...json } = view(dir, b.version, await catalog(b.projectId));
      return { markdown: markdown(json), json };
    }),
  ];
}
