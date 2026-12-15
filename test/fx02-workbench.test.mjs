import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { routes as memory } from '../src/wb-memory.mjs';
import { routes as skills } from '../src/wb-skills.mjs';
import { routes as assets } from '../src/wb-assets.mjs';
import { launchSpec, registry } from '../src/wb-acp-agents.mjs';
import { probeAgents } from '../src/wb-acp.mjs';

async function fixture(t) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'fx02-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  async function put(name, data, mode) {
    const file = join(home, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, data, { mode });
    return file;
  }
  function client(module, options) {
    const table = module({ home, ...options });
    return (name, body, method = body ? 'POST' : 'GET') => {
      const url = new URL(name, 'http://localhost/');
      const route = table.find(r => r.path.endsWith(url.pathname) && r.method === method);
      return route.handle(null, url, body);
    };
  }
  return { home, put, client };
}

test('记忆：限制目录规模和层级，列表只读文件头；同路径更新及撤销来源即时生效', async t => {
  const { home, put, client } = await fixture(t), api = client(memory);
  const root = join(home, 'notes');
  assert.equal((await api('source', { path: '/', readOnly: true })).status, 400);
  const file = await put('notes/n.md', 'a'.repeat(4095) + '字\n# 文件尾');
  for (const dir of ['Library', 'node_modules', '.private', 'a/b/c/d/e/f/g/h/i']) await put(`notes/${dir}/skip.md`, '# skip');
  assert.equal((await api('source', { path: root, readOnly: false })).status, 200);
  const { groups, warnings } = (await api('list')).json;
  assert.equal(warnings.length, 1);
  assert.deepEqual(groups[0].items.map(row => row.title), ['n.md']);
  const { id } = groups[0].items[0];
  assert.match((await api(`file?id=${id}`)).json.content, /文件尾/);
  await writeFile(file, '# 新标题');
  assert.equal((await api('list')).json.groups[0].items[0].title, '新标题');
  await put('workbench/memory.json', '{"sources":[]}');
  assert.equal((await api(`file?id=${id}`)).status, 404);
  for (let i = 0; i < 544; i += 16) await Promise.all(Array.from({ length: 16 }, (_, j) => put(`more/${i+j}.md`, '# test')));
  await api('source', { path: join(home, 'more'), readOnly: true });
  const limited = (await api('list')).json;
  assert.equal(limited.groups[0].items.length, 512);
  assert.match(limited.warnings.join(), /上限/);
});

test('记忆：废纸篓事务未结束时仍能打开另一条，且排除表已经生效', { timeout: 5000 }, async t => {
  const { home, put, client } = await fixture(t), started = Promise.withResolvers(), release = Promise.withResolvers();
  const api = client(memory, { async trash(file) { started.resolve(); await release.promise; await rename(file, join(home, 'trash')); } });
  await put('notes/a.md', '# A'); await put('notes/b.md', '# B');
  await api('source', { path: join(home, 'notes'), readOnly: false });
  const [a, b] = (await api('list')).json.groups[0].items;
  const deleting = api('file', { ...a, confirmed: true }, 'DELETE');
  await started.promise;
  try {
    assert.equal((await api('file?id=' + b.id)).status, 200);
    assert.equal((await api('file?id=' + a.id)).status, 404);
  } finally { release.resolve(); await deleting; }
});

test('Skill：空表不发现个人或项目包；并发登记、重开、去重、整批拒绝未登记 id', async t => {
  const { home, put, client } = await fixture(t), project = join(home, 'project'), personalDir = join(home, 'personal');
  const api = client(skills, { personalDir });
  const a = await put('personal/a/SKILL.md', '---\nname: A\ndescription: 用途\nversion: v2\n---\nMARK-A');
  const b = await put('project/.claude/skills/b/SKILL.md', 'MARK-B');
  const c = await put('personal/c/SKILL.md', 'MARK-C');
  const list = 'list?project=' + encodeURIComponent(project);
  assert.deepEqual((await api(list)).json.skills, []);
  assert.equal((await api('register', { path: join(home, 'README.md') })).status, 400);
  const added = await Promise.all([a,b,a].map(path => api('register', { project, path })));
  assert.ok(added.every(r => r.status === 200));
  const data = await readFile(join(home, 'workbench/skills.json'), 'utf8');
  assert.doesNotMatch(data, /MARK-/);
  const row = JSON.parse(data).find(s => s.name === 'A');
  assert.deepEqual([row.description, row.version], ['用途','v2']);
  const fresh = client(skills, { personalDir });
  assert.equal((await fresh(list)).json.skills.length, 2);
  assert.deepEqual((await fresh('list')).json.skills.map(s => s.name), ['A']);
  const guessed = 'personal:' + createHash('sha256').update(dirname(c)).digest('hex').slice(0,32);
  const rejected = await fresh('assemble', { ids: [row.id, guessed], project });
  assert.equal(rejected.status, 400); assert.ok(!rejected.json.bodies);
  await put('workbench/skills.json', 'broken');
  assert.equal((await fresh('register', { path: a })).status, 500);
  assert.equal(await readFile(join(home, 'workbench/skills.json'), 'utf8'), 'broken');
});

test('Skill：装配总量封顶；已登记文件膨胀到 300 MiB 后不显示、不读取正文', async t => {
  const { put, client } = await fixture(t), api = client(skills), ids = [];
  for (const name of ['a','b','c']) {
    const path = await put(`${name}/SKILL.md`, 'x'.repeat(360 * 1024));
    ids.push((await api('register', { path })).json.skill.id);
  }
  assert.equal((await api('assemble', { ids })).status, 400);
  const path = await put('c/SKILL.md', '---\nname: Huge\n---\n');
  await truncate(path, 300 * 1024 ** 2);
  assert.equal((await api('list')).json.skills.length, 2);
  assert.equal((await api('register', { path })).status, 400);
  assert.equal((await api('assemble', { ids: [ids[2]] })).status, 400);
});

test('素材：同尺寸改写只重算一次；锁外验证、不覆盖并发编辑，重启沿用不匹配结果', { timeout: 5000 }, async t => {
  const { put, client } = await fixture(t), started = Promise.withResolvers(), release = Promise.withResolvers();
  const file = await put('clip.mov', 'abc'); let reads = 0;
  const options = { inspect: async () => ({ hasThumb: false }), async hashFile(path) {
    if (++reads === 2) { started.resolve(); await release.promise; }
    return createHash('sha256').update(await readFile(path)).digest('hex');
  } };
  const api = client(assets, options), collect = () => api('collect', { kind: 'file', path: file, reference: true });
  await collect(); await collect(); assert.equal(reads, 1);
  const other = (await api('collect', { kind: 'link', url: 'https://example.org/page.html' })).json.asset;
  await writeFile(file, 'xyz');
  const first = api('list'); await started.promise;
  const second = api('list');
  try { assert.equal((await api('update', { id: other.id, description: '并发编辑' })).status, 200); }
  finally { release.resolve(); }
  await Promise.all([first, second]);
  const fresh = client(assets, options), rows = (await fresh('list')).json.assets;
  assert.equal(rows.find(a => a.id === other.id).description, '并发编辑');
  assert.equal(rows.find(a => a.id !== other.id).status, '仅存出处');
  assert.equal(reads, 2);
  await rename(await put('restored', 'abc'), file);
  assert.equal((await fresh('list')).json.assets.find(a => a.id !== other.id).status, '引用本地文件');
  assert.equal(reads, 3);
});

test('ACP：PATH、用户目录和 npm 前缀，未安装时不启动 npx', async t => {
  const { home, put } = await fixture(t);
  const entry = { id: 'fixture', name: 'Fixture', bin: 'fx02-fixture-acp', args: ['--acp'], pkg: 'fixture' };
  registry.push(entry); t.after(() => registry.splice(registry.indexOf(entry), 1));
  const env = { PATH: join(home, 'tools'), HOME: home, NPM_CONFIG_PREFIX: join(home, 'npm') };
  await put('tools/npx', '#!/bin/sh\nexit 1', 0o700);
  const [result] = await probeAgents({ home, entries: [entry], env });
  assert.equal(result.available, false); assert.equal(result.reason, 'not_installed'); assert.equal(result.fallback, null);
  await put('tools/npm', '#!/bin/sh\n[ "$*" = "prefix -g" ] && echo "$HOME/custom"', 0o700);
  const custom = await put(`custom/bin/${entry.bin}`, '#!/bin/sh\nexit 1', 0o700);
  assert.deepEqual(launchSpec(entry.id, { PATH: env.PATH, HOME: home }), [custom, '--acp']);
  for (const dir of ['npm/bin','.local/bin','tools']) {
    const bin = await put(`${dir}/${entry.bin}`, '#!/bin/sh\nexit 1', 0o700);
    assert.deepEqual(launchSpec(entry.id, env), [bin,'--acp']);
  }
});
