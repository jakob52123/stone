import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { routes } from '../src/wb-memory.mjs';

const base = '/api/wb/memory/';
async function fixture(t, trash) {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), 'wb-memory-test-')));
  t.after(() => rm(home, { force: true, recursive: true }));
  const dir = path.join(home, 'workbench');
  const basket = path.join(home, 'simulated-trash');
  await mkdir(basket);
  await mkdir(dir);
  const fp = file => path.join(dir, file);
  const put = async (file, body, options) => {
    await mkdir(path.dirname(fp(file)), { recursive: true });
    await writeFile(fp(file), body, options);
  };
  const config = sources => put('memory.json', JSON.stringify({ sources }));
  const installed = () => routes({ home, trash: trash || (file => rename(file, path.join(basket, path.basename(file)))) });
  const call = (defs, method, name, body) => {
    const url = new URL(base + name, 'http://localhost');
    return defs.find(route => route.method === method && route.path === url.pathname).handle(null, url, body);
  };
  const defs = installed();
  const req = (...args) => call(defs, ...args);
  const list = async () => {
    const response = await req('GET', 'list');
    assert.equal(response.status, 200);
    return response.json;
  };
  const open = item => req('GET', 'file?' + new URLSearchParams({ id: item.id, project: item.project }));
  const search = (q, project = '') => req('GET', 'search?' + new URLSearchParams({ q, project }));
  const save = (item, content) => req('PUT', 'file', { id: item.id, project: item.project, version: item.version, content });
  const remove = (item, confirmed = true) => req('DELETE', 'file', { id: item.id, version: item.version, confirmed });
  const first = async () => (await list()).groups[0].items[0];
  return { dir, basket, fp, put, config, installed, call, req, list, open, search, save, remove, first };
}

test('只列所配置的 Markdown，按分组给相对路径、文件版本、时间与标题', async t => {
  const f = await fixture(t);
  assert.deepEqual(await f.list(), { groups: [], warnings: [] });
  await f.put('notes/nested/first.MD', '---\n# 元数据注释\n---\n```md\n# 忽略示例\n```\n## 第一标题 ##\n# 后一标题\n');
  await f.put('notes/no-heading.markdown', '没有标题');
  await f.put('notes/raw.txt', '# 不是 Markdown');
  await f.put('notes/.hidden/secret.md', '# 隐藏资料');
  await f.put('projects/AGENTS.md', '项目便笺\n========\n');
  await f.config([{ path: f.fp('projects/AGENTS.md'), project: '春风片' }, { path: 'notes' }]);
  const { groups, warnings } = await f.list();
  assert.deepEqual(warnings, []);
  assert.deepEqual(groups.map(g => g.name), ['个人', '春风片']);
  assert.deepEqual(groups[0].items.map(i => [i.title, i.path]).sort(), [
    ['no-heading.markdown', 'notes/no-heading.markdown'], ['第一标题', 'notes/nested/first.MD'],
  ]);
  assert.equal(groups[1].items[0].title, '项目便笺');
  assert.equal(groups[1].items[0].path, 'AGENTS.md');
  const note = await f.open(groups[1].items[0]);
  assert.equal(note.status, 200);
  assert.equal(note.json.content, '项目便笺\n========\n');
  assert.equal(note.json.version, groups[1].items[0].version);
  assert.ok(Number.isFinite(Date.parse(note.json.updatedAt)));
});

test('保存修改原 Markdown 文件并更新标题和版本，保留模式位', async t => {
  const f = await fixture(t);
  await f.put('rules.md', '# 旧标题\n旧正文', { mode: 0o640 });
  await f.config([{ path: 'rules.md' }]);
  const item = await f.first(), note = await f.open(item);
  const body = '# 新标题\r\n新正文\r\n';
  const saved = await f.save(note.json, body);
  assert.equal(saved.status, 200);
  assert.equal(saved.json.title, '新标题');
  assert.notEqual(saved.json.version, note.json.version);
  assert.equal((await stat(f.fp('rules.md'))).mode & 0o777, 0o640);
  assert.equal(await readFile(f.fp('rules.md'), 'utf8'), body);
  assert.equal((await f.open(item)).json.content, body);
  assert.equal((await f.search('新正文')).json.results.length, 1);
});

test('外部改文件或替换同名文件后发生冲突，不覆盖、不移走原件', async t => {
  let attempts = 0;
  const f = await fixture(t, () => { attempts++; });
  await f.put('note.md', '# 旧稿');
  await utimes(f.fp('note.md'), 1000000, 1000000);
  await f.config([{ path: 'note.md' }]);
  const note = await f.first();
  await f.put('outside.md', '# 他改');
  await utimes(f.fp('outside.md'), 1000000, 1000000);
  await rename(f.fp('outside.md'), f.fp('note.md'));
  assert.equal((await f.save(note, '# 我的改动')).status, 409);
  assert.equal((await f.remove(note)).status, 409);
  assert.equal(attempts, 0);
  assert.equal(await readFile(f.fp('note.md'), 'utf8'), '# 他改');
});

test('多个 routes 实例并发保存同一版本只允许一个成功', async t => {
  const f = await fixture(t);
  await f.put('note.md', '# 草稿');
  await f.config([{ path: 'note.md' }]);
  const item = await f.first();
  const [a, b] = await Promise.all([
    f.save(item, '# 甲'),
    f.call(f.installed(), 'PUT', 'file', { id: item.id, version: item.version, content: '# 乙' }),
  ]);
  assert.deepEqual([a.status, b.status], [200, 409]);
  assert.equal(await readFile(f.fp('note.md'), 'utf8'), '# 甲');
});

test('只读来源可打开，不可保存或删除，重叠来源不可绕过只读', async t => {
  let attempts = 0;
  const f = await fixture(t, () => { attempts++; });
  await f.put('notes/rules.md', '# 规则');
  await f.config([{ path: 'notes' }, { path: 'notes/rules.md', readOnly: true, project: '梅花片' }]);
  for (const group of (await f.list()).groups) {
    const item = group.items[0];
    const response = await f.open(item);
    assert.equal(response.status, 200);
    assert.equal(response.json.readOnly, true);
    assert.match(response.json.readOnlyReason, /只读来源/);
    assert.equal((await f.save(item, '# 新规则')).status, 403);
    assert.equal((await f.remove(item)).status, 403);
  }
  assert.equal(attempts, 0);
});

test('只在确认后移到废纸篓；重开和从废纸篓还原后该路径仍不返回', async t => {
  const f = await fixture(t);
  await f.put('notes/a.md', '# 临时便笺\n关键字：剪辑');
  await f.put('notes/b.md', '# 并行便笺\n关键字：场记');
  await f.config([{ path: 'notes' }, { path: 'notes/a.md', project: '梅花片' }]);
  const item = (await f.list()).groups[0].items.find(i => i.title === '临时便笺');
  assert.equal((await f.remove(item, false)).status, 400);
  assert.match(await readFile(f.fp('notes/a.md'), 'utf8'), /剪辑/);
  assert.equal((await f.remove(item)).status, 200);
  await assert.rejects(stat(f.fp('notes/a.md')), { code: 'ENOENT' });
  const trashed = path.join(f.basket, 'a.md');
  assert.match(await readFile(trashed, 'utf8'), /剪辑/);
  assert.deepEqual(JSON.parse(await readFile(f.fp('memory-excluded.json'), 'utf8')), [item.id]);
  assert.deepEqual((await f.list()).warnings, []);
  await rename(trashed, f.fp('notes/a.md'));
  const reopened = f.installed();
  assert.deepEqual((await f.call(reopened, 'GET', 'search?q=剪辑&project=梅花片')).json.results, []);
  assert.equal((await f.open(item)).status, 404);
  assert.deepEqual((await f.list()).groups[0].items.map(i => i.title), ['并行便笺']);
});

test('废纸篓操作失败且原件仍在时，撤回排除、可再次查到原件', async t => {
  const f = await fixture(t, () => { throw new Error('mock trash error'); });
  await f.put('note.md', '# 保留我');
  await f.config([{ path: 'note.md' }]);
  const item = await f.first();
  const response = await f.remove(item);
  assert.equal(response.status, 500);
  assert.match(response.json.error, /原件仍在/);
  assert.equal(await readFile(f.fp('note.md'), 'utf8'), '# 保留我');
  assert.deepEqual((await f.search('保留我')).json.results.map(i => i.title), ['保留我']);
});

test('移动后命令异常时保留排除，即使同路径出现新文件也不返回', async t => {
  const f = await fixture(t, async file => {
    await rename(file, path.join(f.basket, 'note.md'));
    await writeFile(file, '# 另一个程序写了同名文件');
    throw new Error('mock timeout');
  });
  await f.put('note.md', '# 可能已经移走');
  await f.config([{ path: 'note.md' }]);
  const result = await f.remove(await f.first());
  assert.equal(result.status, 500);
  assert.match(result.json.error, /暂不参与检索/);
  assert.equal(await readFile(path.join(f.basket, 'note.md'), 'utf8'), '# 可能已经移走');
  assert.deepEqual((await f.search('')).json.results, []);
});

test('按需搜索只返回个人与指定项目，返回标题、相对路径、正文中命中的片段', async t => {
  const f = await fixture(t);
  await f.put('personal.md', '# 习惯\n若无要求，片尾留 2 秒 room tone。');
  await f.put('west/note.md', '# 春\n' + '旁白很长。'.repeat(70) + 'room tone 是环境声。');
  await f.put('east/note.md', '# 秋\nroom tone 不对外。');
  await f.config([{ path: 'personal.md' }, { path: 'west', project: '春' }, { path: 'east', project: '秋' }]);
  assert.deepEqual((await f.search('Room Tone')).json.results.map(i => i.title), ['习惯']);
  const result = await f.search('Room Tone', '春');
  assert.equal(result.status, 200);
  assert.deepEqual(result.json.results.map(i => i.title), ['习惯', '春']);
  assert.equal(result.json.results[1].path, 'west/note.md');
  assert.match(result.json.results[1].snippet, /^….*room tone 是环境声。$/);
  assert.ok(result.json.results[1].snippet.length <= 162);
  assert.deepEqual(Object.keys(result.json.results[0]), ['title', 'path', 'snippet']);
});

test('忽略符号链接，拒绝用户传入路径，不因排除表损坏返回已排除内容', async t => {
  const f = await fixture(t);
  await f.put('notes/visible.md', '# 已配置');
  await f.put('outside/hidden.md', '# 未配置');
  await symlink(f.fp('outside/hidden.md'), f.fp('notes/leak.md'));
  await symlink(f.fp('outside'), f.fp('notes/sub'));
  await f.config([{ path: 'notes' }, { path: 'notes/leak.md' }]);
  assert.deepEqual((await f.search('')).json.results.map(i => i.title), ['已配置']);
  assert.equal((await f.req('GET', 'file?id=../outside/hidden.md')).status, 400);
  const item = await f.first();
  await rename(f.fp('notes/visible.md'), f.fp('notes/removed.md'));
  await symlink(f.fp('outside/hidden.md'), f.fp('notes/visible.md'));
  assert.equal((await f.save(item, '# 不该写入')).status, 409);
  assert.equal(await readFile(f.fp('outside/hidden.md'), 'utf8'), '# 未配置');
  await f.put('memory-excluded.json', '损坏');
  assert.equal((await f.search('')).status, 500);
});

test('无效 UTF-8、超大文件和错误配置有提示，不能写入超大请求', async t => {
  const f = await fixture(t);
  await f.put('notes/big.md', Buffer.alloc(1024 * 1024 + 1, 97));
  await f.put('notes/bad.md', Buffer.from([0xff]));
  await f.put('notes/good.md', '# 正文');
  await f.config([{ path: 'notes' }, { path: 'missing.md' }]);
  const { warnings, groups } = await f.list();
  assert.equal(warnings.length, 3);
  assert.match(warnings.join(' '), /UTF-8/);
  assert.match(warnings.join(' '), /1 MiB/);
  assert.equal((await f.save(groups[0].items[0], 'a'.repeat(131072))).status, 413);
  await f.config([{ path: 'notes', readOnly: 'yes' }]);
  const invalid = await f.req('GET', 'list');
  assert.equal(invalid.status, 500);
  assert.match(invalid.json.error, /memory\.json/);
});
