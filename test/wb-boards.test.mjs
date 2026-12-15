import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { routes, parseBoard } from '../src/wb-boards.mjs';
import { routes as assetRoutes } from '../src/wb-assets.mjs';

const projectId = 'demo';
const receipt = { sessionId: 'chat-2', agent: 'example', skills: [{ id: 's2', name:'对白', version:'v4' }, { id:'s1', name:'动作', version:'v1' }] };
const full = `# 外景
| 镜号 | 时长（秒） | 画面 | 台词 | 素材引用 |
|:--|--:|---|---|---|
| 01 | 2 | 推门 | 谁？ | 门 |
| 2 | 3.5s | 院子 |  | 远山、门 |
| 第 3 镜 | 6 秒 | 抬头 | 有人吗？ | 无 |
| 4 | 1 | 关门 | | 门 |`;
async function setup(t) {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'wb-boards-'));
  t.after(() => rm(home, { recursive:true, force:true }));
  const wb = join(home,'workbench'), project = join(home,'project');
  await mkdir(wb); await mkdir(project);
  await writeFile(join(wb,'projects.json'), JSON.stringify([{id:projectId, name:'外景', path:project}]));
  function connect() {
    const all = routes({home});
    return async (suffix, values = {}, status = 200) => {
      const route = all.find(r => r.path === '/api/wb/boards/'+suffix);
      assert.ok(route);
      const url = new URL(route.path,'http://localhost'), body = { projectId, ...values };
      if (route.method === 'GET') url.search = new URLSearchParams(body);
      const res = await route.handle({},url,route.method === 'POST' ? body : undefined);
      assert.equal(res.status, status, `${suffix}: ${res.json.error || res.status}`);
      return res.json;
    };
  }
  async function collect(input) {
    const collect = assetRoutes({ home, inspect:async () => ({ hasThumb:false, tags:[], description:'', duration:null }),
      download:async () => { throw Error('offline'); } }).find(r => r.path.endsWith('/collect'));
    const { status, json } = await collect.handle(null,null,{ project:projectId,...input });
    assert.equal(status,200,json.error); return json.asset;
  }
  const disk = async v => JSON.parse(await readFile(join(wb,'boards',projectId,`v${v}.json`),'utf8'));
  return { home, wb, project, disk, api:connect(), connect, collect };
}

test('Markdown 列顺序、转义、空字段、镜号和多个引用', () => {
  const b = parseBoard(full.replace('推门', '推\\|门<br>特写'));
  assert.equal(b.structured,true);
  assert.deepEqual(b.shots[0], { n:1, picture:'推|门\n特写', line:'谁？', duration:'2 秒', refs:['门'] });
  assert.deepEqual(b.shots[1], { n:2, picture:'院子', line:'', duration:'3.5 秒', refs:['远山','门'] });
  assert.deepEqual(b.shots[2].refs,[]);
  assert.equal(b.shots[2].n,3);
  const plain = parseBoard('画面 | 镜头 | 对白 | 素材 | 时长\n---|---|---|---|---\n穿过广场 | 9 | 好 | 夜景 | 2s');
  assert.equal(plain.shots[0].n,9);
});

test('编号列表：字段标注、换行、紧凑写法、中文镜号', () => {
  const b = parseBoard(`1. **时长**：2 秒；画面：出门；台词：走吧；素材引用：街、门
2、画面：坐下
  - 时长：3s
  - 台词：不用了
  - 素材：凳子
第 3 镜（4秒） 画面：回头 台词：等等 参考图：街
4. 2s | 脚步 | 别走 | 街`);
  assert.deepEqual(b.shots.map(s => [s.n,s.duration,s.picture,s.line,s.refs]), [
    [1,'2 秒','出门','走吧',['街','门']], [2,'3 秒','坐下','不用了',['凳子']],
    [3,'4 秒','回头','等等',['街']], [4,'2 秒','脚步','别走',['街']],
  ]);
});

test('两版并排 → v2 定稿 → 重开 → Agent 只重做第 3 镜 → 导出含出处、状态、署名', async t => {
  const {api,collect,connect,project,disk,wb} = await setup(t);
  const path = join(project,'door.txt'); await writeFile(path,'door');
  const door = await collect({ kind:'file', name:'门', path, reference:true, author:'画室甲' });
  const source = 'https://example.invalid/mountain.html';
  await collect({ kind:'link', name:'远山', url:source, author:'作者乙' });
  assert.equal((await api('result',{...receipt,text:full.replace('院子','花园')})).version,1);
  const b2 = await api('result',{ ...receipt, text:full, skills:receipt.skills.map(s=>({...s,body:'不存正文'})), bodies:{ s2:'不存正文' } });
  assert.equal(b2.version,2);
  const { left,right,changed } = await api('compare',{left:1,right:2});
  assert.deepEqual(changed,[2]); assert.equal(left.shots[1].picture,'花园');
  assert.deepEqual(right.source,receipt); assert.equal(right.raw,full);
  assert.ok(!JSON.stringify(await disk(2)).includes('不存正文'));
  const final = await api('finalize',{version:2,expectedFinal:null});
  assert.equal(final.finalVersion,2);
  assert.equal(final.progressSynced, existsSync(new URL('../src/wb-works.mjs', import.meta.url)));
  if (final.progressSynced) {
    const work = JSON.parse(await readFile(join(wb,'works',projectId+'.json'),'utf8'));
    assert.equal(work.current.hash,final.workHash);
    const draft = await readFile(work.current.path,'utf8');
    assert.match(draft,/定稿 v2/); assert.ok(!draft.includes(path)); assert.doesNotMatch(draft,/chat-2|s2|动作|花园/);
  }
  const again = connect();
  assert.deepEqual(await again('list'),{versions:[1,2],finalVersion:2});
  const scope = {baseVersion:2,shotNo:3};
  assert.deepEqual(await again('rewrite',scope),{projectId,...scope,needsSkillPick:true});
  assert.deepEqual(await again('list'),{versions:[1,2],finalVersion:2});
  const v3 = await again('result',{ ...receipt,...scope,skills:[],text:`3. 2 秒 | 回头 | 走吧 | ${door.id}` });
  assert.equal(v3.version,3);
  const stored = await disk(3);
  assert.deepEqual(stored.diff,[{n:3,duration:'2 秒',picture:'回头',line:'走吧',refs:[door.id]}]);
  assert.equal(stored.baseVersion,2); assert.deepEqual(stored.source.skills,[]);
  for (const k of ['shots','raw','before','assets']) assert.ok(!(k in stored));
  const {left:before,right:after,changed:delta} = await again('compare',{left:2,right:3});
  assert.deepEqual(delta,[3]);assert.equal(before.final,true); assert.equal(after.final,false);
  assert.deepEqual(before.shots,right.shots); assert.deepEqual(after.before,before.shots[2]);
  assert.deepEqual(after.shots.filter(s=>s.n!==3),right.shots.filter(s=>s.n!==3));
  const {markdown,json} = await again('export',{version:3});
  assert.deepEqual(json.shots,after.shots); assert.equal(json.assets.length,2);
  assert.deepEqual(json.assets[0].shots,[1,2,3,4]); assert.equal(json.assets[0].path,path);
  assert.equal(json.assets[1].source,source);
  for (const word of ['引用素材清单','回头','画室甲','作者乙','远山',path,source,'仅存出处','引用本地文件']) assert.ok(markdown.includes(word),word);
  await again('finalize',{version:3,expectedFinal:2});
  await again('finalize',{version:1,expectedFinal:2},409);
  assert.equal((await again('list')).finalVersion,3);
  if (final.progressSynced) {
    const target = join(project,'分镜.md');
    await writeFile(target,'另一会话的修改');
    await again('finalize',{version:2,expectedFinal:3},409);
    assert.equal((await again('list')).finalVersion,3);
    assert.equal(await readFile(target,'utf8'),'另一会话的修改');
  }
});

test('手改不装配，差异可连续继承或从旧版本另改；重写、重新生成每次都要求选择', async t => {
  const {api,disk} = await setup(t);
  assert.deepEqual(await api('rewrite'),{projectId,needsSkillPick:true});
  await api('result',{...receipt,text:full});
  for (let i=0;i<2;i++) assert.equal((await api('rewrite',{baseVersion:1,skills:receipt.skills})).needsSkillPick,true);
  const edit = {baseVersion:1,shotNo:3,patch:{line:'改一个字'}};
  const {needsSkillPick,version} = await api('edit',edit);
  assert.equal(needsSkillPick,false);assert.equal(version,2);
  assert.deepEqual((await disk(2)).diff,[{n:3,line:'改一个字'}]);
  assert.deepEqual((await disk(2)).source,{manual:true});
  await api('edit',{baseVersion:2,shotNo:1,patch:{picture:'换画面',refs:'门、窗'}});
  const v3 = await api('get',{version:3});
  assert.equal(v3.before.picture,'推门'); assert.equal(v3.shots[2].line,'改一个字');
  assert.deepEqual(v3.shots[0].refs,['门','窗']);
  await api('edit',{...edit,shotNo:4});
  assert.deepEqual((await api('compare',{left:1,right:4})).changed,[4]);
  await api('edit',{...edit,patch:{line:'有人吗？'}},422);
  await api('edit',{...edit,patch:{n:4}},400);
  await api('edit',{...edit,shotNo:10},422);
  await api('rewrite',{baseVersion:1,shotNo:10},422);
  await api('result',{...receipt,baseVersion:1,shotNo:3,text:full},422);
  await api('result',{...receipt,baseVersion:1,shotNo:3,text:'4. 2s | 飞鸟 | | '},422);
  await api('result',{text:full,sessionId:'x',agent:'x'},400);
  assert.deepEqual((await api('list')).versions,[1,2,3,4]);
});

test('单镜只回部分字段时保留原引用、时长；显式清空与遗漏不同', async t => {
  const {api,disk} = await setup(t);
  const text = '1. 镜头1（2秒）：画面：推门 | 台词：进来 | 素材：门\n2. 镜号：2，时长：3秒，画面：转身，台词：走，素材：无';
  await api('result',{...receipt,text});
  await api('result',{...receipt,shotNo:1,baseVersion:1,text:'第 1 镜 台词：请进'});
  assert.deepEqual((await disk(2)).diff,[{n:1,line:'请进'}]);
  const {shots} = await api('get',{version:2});
  assert.deepEqual(shots[0],{n:1,duration:'2 秒',picture:'推门',line:'请进',refs:['门']});
  await api('result',{...receipt,shotNo:1,baseVersion:2,text:'第 1 镜 台词： 素材：无'});
  assert.deepEqual((await disk(3)).diff,[{n:1,line:'',refs:[]}]);
});

test('无法可靠解析则原文往返，未结构化单镜不替代整版', async t => {
  const {api} = await setup(t);
  const texts = ['  这里不是分镜\r\n<script>原文</script>\n',full.replace('| 4 | 1','| 2 | 1'), full+'\n| 5 | 缺列 |', '1. 注意节奏\n2. 不用拍摄'];
  for (const text of texts) {
    const result = await api('result',{...receipt,text});
    assert.equal(result.structured,false);
    const {json,markdown} = await api('export',{version:result.version});
    assert.equal(json.raw,text); assert.deepEqual(json.shots,[]); assert.ok(markdown.includes(text)); assert.match(markdown,/未结构化/);
  }
  const {version:baseVersion} = await api('result',{...receipt,text:full});
  const {version} = await api('result',{...receipt,text:texts[0],baseVersion,shotNo:3});
  assert.equal((await api('get',{version})).raw,texts[0]);
  await api('finalize',{version,expectedFinal:null},422);
});

test('清单按导出时的真实状态生成，未命中、同名和跨项目素材不猜路径', async t => {
  const {api,collect,project} = await setup(t);
  const path = join(project,'ref.txt'); await writeFile(path,'scene');
  await collect({kind:'file',name:'门',path,reference:true});
  for (const id of [1,2]) await collect({kind:'link',name:'远山',url:`https://example.invalid/${id}.html`});
  await api('result',{...receipt,text:full}); await rm(path);
  const {json} = await api('export',{version:1});
  assert.equal(json.assets[0].path,null); assert.equal(json.assets[0].status,'仅存出处');
  assert.match(json.assets[1].status,/同名/);assert.equal(json.assets[1].source,null);
  await api('result',{...receipt,projectId:'other',text:full});
  const {assets} = await api('get',{projectId:'other',version:1});
  assert.ok(assets.every(a=>!a.path && !a.source && a.status==='未找到素材'));
});

test('阻止路径穿越和软链接；并行整版保存不相互覆盖', async t => {
  const {api,wb,project} = await setup(t);
  for (const id of ['../x','a/b','.','..','/abs','']) await api('result',{...receipt,projectId:id,text:full},400);
  await Promise.all([1,2,3].map(i=>api('result',{...receipt,text:full+'\n'+i})));
  assert.deepEqual((await api('list')).versions,[1,2,3]);
  await api('get',{version:'../x'},400); await api('get',{version:55},404);
  await symlink(project,join(wb,'boards','linked'));
  await api('result',{...receipt,projectId:'linked',text:full},409);
});
