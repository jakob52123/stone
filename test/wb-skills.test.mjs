import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { routes } from '../src/wb-skills.mjs';

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(),'wb-skills-')), home = join(dir,'state'), project = join(dir,'project'), personal = join(dir,'personal');
  const env = ['AUTOPUB_PERSONAL_SKILLS_DIR','AUTOPUB_PROJECT_SKILLS_DIR'].map(k => [k, process.env[k]]);
  process.env.AUTOPUB_PERSONAL_SKILLS_DIR = personal; delete process.env.AUTOPUB_PROJECT_SKILLS_DIR;
  t.after(async () => { for (const [k,v] of env) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } await rm(dir,{recursive:true,force:true}); });
  const root = join(project,'.claude/skills');
  const register = path => call('POST','register',{path,project});
  async function add(folder, key, content) {
    const path = join(folder,key,'SKILL.md');
    await mkdir(join(folder,key),{recursive:true}); await writeFile(path,content);
    if (folder === root || folder === personal) assert.equal((await register(path)).status,200);
  }
  const a = 'SKILL-MARK-A\n🎞️段落\n', c = 'SKILL-MARK-C\r\n';
  await add(personal,'same',`---\nname: '节奏'\ndescription: >-\n  看镜头\n  与对白\nversion: "v3"\n---\n${a}`);
  await add(root,'b','---\nname: B\n---\nSKILL-MARK-B');
  await add(root,'same',`---\r\nname: 节奏\r\ndescription: C\r\n---\r\n${c}`);
  async function call(method,path,body) {
    const url = new URL(`/api/wb/skills/${path}`,'http://localhost'), route = routes({home}).find(r => r.method === method && r.path === url.pathname);
    return route.handle(null,url,body);
  }
  const list = async (p = project) => (await call('GET','list?project='+encodeURIComponent(p))).json.skills;
  return { dir,home,project,personal,root,add,a,c,call,list,register };
}

test('列表只给元数据；A、C 同名仍可按勾选顺序装配；空选无残留', async t => {
  const {project,a,c,call,list} = await setup(t), rows = await list();
  assert.equal(rows.length,3); assert.doesNotMatch(JSON.stringify(rows),/SKILL-MARK|SKILL\.md|\/personal|body/);
  const A = rows.find(s => s.source === 'personal'), C = rows.find(s => s.description === 'C');
  assert.equal(A.name,'节奏'); assert.equal(A.description,'看镜头 与对白'); assert.equal(A.version,'v3'); assert.ok(!('version' in C)); assert.notEqual(A.id,C.id);
  const ids = [C.id,A.id]; const {status,json} = await call('POST','assemble',{project,ids:[...ids,C.id]});
  assert.equal(status,200); assert.deepEqual(json.skills,[{id:C.id,name:'节奏'},{id:A.id,name:'节奏',version:'v3'}]);
  assert.deepEqual(json.bodies,{[C.id]:c,[A.id]:a}); assert.equal(json.tokens,Math.ceil([...c].length/4)+Math.ceil([...a].length/4)); assert.equal(json.tokens,A.tokens+C.tokens);
  assert.deepEqual((await call('POST','assemble',{project,ids:[]})).json,{skills:[],bodies:{},tokens:0});
  assert.deepEqual(await list(''),[A]);
});

test('确认时再读选中正文；未知、跨项目、已失效或路径型 id 整批拒绝', async t => {
  const {dir,project,personal,root,call,list,add} = await setup(t), rows = await list(), id = rows[0].id;
  await writeFile(join(personal,'same','SKILL.md'),'新正文');
  assert.deepEqual((await call('POST','assemble',{ids:[id]})).json.bodies,{[id]:'新正文'});
  const other = join(dir,'other'); await add(join(other,'.claude/skills'),'same','另一个项目');
  const C = rows.find(s => s.description === 'C');
  for (const body of [{project:other,ids:[id,C.id]},{project,ids:['../SKILL.md']},{ids:null},{project:'relative',ids:[]}]) {
    const r = await call('POST','assemble',body); assert.equal(r.status,400); assert.ok(!('bodies' in r.json));
  }
  await rename(join(root,'same'),join(root,'renamed')); assert.equal((await call('POST','assemble',{project,ids:[id,C.id]})).status,400);
});

test('不跟项目目录/Skill 文件外链；个人可链接整个安装包；支持覆盖项目目录', async t => {
  const {dir,root,personal,list,register} = await setup(t);
  await symlink(join(personal,'same'),join(root,'linked-dir')); await mkdir(join(root,'linked-file'));
  await symlink(join(personal,'same/SKILL.md'),join(root,'linked-file/SKILL.md'));
  await symlink(join(root,'b'),join(personal,'linked-install'));
  for (const key of ['linked-dir','linked-file']) assert.equal((await register(join(root,key,'SKILL.md'))).status,400);
  assert.equal((await register(join(personal,'linked-install','SKILL.md'))).status,200);
  const rows = await list(); assert.equal(rows.length,4); assert.equal(rows.filter(s => s.source === 'personal').length,2);
  const other = join(dir,'other'); await mkdir(other); await symlink(join(root,'..'),join(other,'.claude')); assert.equal((await list(other)).length,2);
  process.env.AUTOPUB_PROJECT_SKILLS_DIR = root; assert.deepEqual(await list(''),rows);
});

test('跨缓冲区正文按 Unicode 字符估算；空正文和无版本不会被补造', async t => {
  const { personal, add, list, call } = await setup(t);
  const body = '镜🎬\n'.repeat(50000);
  await add(personal,'long',`---\nname: 多段\n---\n${body}`);
  await add(personal,'empty','---\nname: 空白\n---');
  const rows = await list(''), long = rows.find(s => s.name === '多段'), empty = rows.find(s => s.name === '空白');
  assert.equal(long.tokens,37500); assert.equal(empty.tokens,0); assert.ok(!('version' in empty));
  const {json} = await call('POST','assemble',{ids:[long.id,empty.id]});
  assert.equal(json.tokens,37500); assert.deepEqual(json.bodies,{[long.id]:body,[empty.id]:''});
});

test('上次仅持久化各格 ids；并发更新、重开、空选和损坏时不覆盖', async t => {
  const {home,list,call} = await setup(t), rows = await list(), ids = rows.map(s => s.id), file = join(home,'workbench/skills-last.json');
  assert.deepEqual((await call('GET','last?pane=alpha')).json,{ids:[]});
  await Promise.all([call('POST','last?pane=alpha',{ids}), call('POST','last?pane=__proto__',{ids:[ids[0]]})]);
  assert.deepEqual((await call('GET','last?pane=alpha')).json,{ids}); assert.deepEqual((await call('GET','last?pane=__proto__')).json,{ids:[ids[0]]});
  assert.doesNotMatch(await readFile(file,'utf8'),/SKILL-MARK|节奏|bodies/);
  assert.equal((await call('POST','last',{ids})).status,400); assert.equal((await call('POST','last?pane=alpha',{ids:['../']})).status,400);
  assert.deepEqual((await call('POST','last?pane=alpha',{ids:[]})).json,{ids:[]});
  await writeFile(file,'broken'); assert.equal((await call('POST','last?pane=alpha',{ids})).status,500); assert.equal(await readFile(file,'utf8'),'broken');
});
