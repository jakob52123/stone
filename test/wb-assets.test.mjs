import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp,mkdir,realpath,readFile,writeFile,rm,readdir,symlink,stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { routes } from '../src/wb-assets.mjs';
import { remoteMedia } from '../src/wb-assets-media.mjs';
// A 20 × 16 RGB swatch, not a personal image.
const base64='iVBORw0KGgoAAAANSUhEUgAAABQAAAAQCAIAAACZeshMAAAAGElEQVR4nGOYuWwL2YhhVPOo5lHNg0kzAC27b9/Nc2OsAAAAAElFTkSuQmCC';
const png=Buffer.from(base64,'base64');
async function setup(t,options={}){const home=await realpath(await mkdtemp(path.join(os.tmpdir(),'wb-assets-test-')));t.after(()=>rm(home,{recursive:true,force:true}));
  const project=path.join(home,'project'),wb=path.join(home,'workbench');await mkdir(project);await mkdir(wb);await writeFile(path.join(wb,'projects.json'),JSON.stringify([{id:'p',name:'样片',path:project}]));
  const table=routes({home,inspect:async()=>({hasThumb:false,tags:[],description:'',duration:null}),download:async()=>{throw Error('离线');},...options});
  const call=async(action,b,url='')=>{const r=table.find(x=>x.path.endsWith('/'+action));return r.handle({},new URL(`http://localhost${r.path}${url}`),b);};
  const ok=async(...args)=>{const r=await call(...args);assert.equal(r.status,200,JSON.stringify(r.json));return r.json;};return {home,project,wb,call,ok,add:b=>ok('collect',b)};}

test('项目内 SHA 合并保留每条署名、原文件位置与来源；重开后可读，收件箱独立',async t=>{
  const {home,wb,project,add,ok}=await setup(t);const f=path.join(home,'原图.png');await writeFile(f,png);
  const [a,b]=await Promise.all(['海湾','外景'].map(author=>add({kind:'file',path:f,source:'https://source.example/print',author,project:'p',license:'待确认',clip:'0:02',description:'云海与圆桌',tags:['远山']})));
  assert.equal(a.asset.id,b.asset.id);assert.ok(a.merged!==b.merged);const list=await ok('list');assert.equal(list.assets.length,1);const asset=list.assets[0];assert.deepEqual(new Set(asset.origins.map(x=>x.author)),new Set(['海湾','外景']));assert.equal(asset.origins[0].originalPath,f);assert.equal(asset.origins[0].license,'待确认');assert.equal(asset.origins[0].clip,'0:02');assert.equal(asset.status,'已保存原件');assert.equal(path.dirname(asset.path),path.join(project,'素材'));assert.deepEqual(await readFile(asset.path),png);assert.equal((await readdir(path.join(project,'素材'))).length,1);
  const inbox=await add({kind:'image',base64});assert.equal(inbox.asset.project,null);assert.equal(path.dirname(inbox.asset.path),path.join(wb,'收件箱','素材'));assert.equal(inbox.asset.sha256,asset.sha256);
  await ok('update',{id:asset.id,description:'云海和层岭',tags:['短片','云海','短片']});const fresh=routes({home}).find(r=>r.path.endsWith('/list'));const saved=(await fresh.handle()).json.assets.find(x=>x.id===asset.id);assert.deepEqual(saved.tags,['短片','云海']);assert.equal(saved.description,'云海和层岭');assert.equal(JSON.parse(await readFile(path.join(wb,'assets.json'),'utf8')).length,2);
});

test('本地引用不复制；同尺寸内容替换不再冒称原件；重新收录可升级为原件',async t=>{
  const {home,wb,add,ok}=await setup(t);const f=path.join(home,'脚本.md');await writeFile(f,'aaa');const a=(await add({kind:'file',reference:true,path:f})).asset;assert.equal(a.status,'引用本地文件');assert.equal(a.path,f);assert.ok(!(await readdir(wb)).includes('收件箱'));await writeFile(f,'bbb');let list=await ok('list');assert.equal(list.assets[0].status,'仅存出处');assert.equal(list.assets[0].path,null);assert.equal(JSON.parse(await readFile(path.join(wb,'assets.json')))[0].status,'仅存出处');await writeFile(f,'aaa');const r=await add({kind:'file',path:f});assert.ok(r.merged);assert.equal(r.asset.status,'已保存原件');await rm(r.asset.path);list=await ok('list');assert.equal(list.assets[0].status,'引用本地文件');
});

test('截图分片按顺序；参考图不冒称原件，也不会降级已有原件',async t=>{
  const {ok,call,add,project}=await setup(t);const opts={project:'p',preview:true};assert.equal((await call('image-chunk',{...opts,seq:4,base64})).status,400);const first=await ok('image-chunk',{...opts,seq:0,base64:png.subarray(0,42).toString('base64')});assert.ok(first.upload);const got=await ok('image-chunk',{...opts,seq:1,last:true,upload:first.upload,base64:png.subarray(42).toString('base64')});assert.equal(got.asset.status,'仅参考图');assert.deepEqual(await readFile(got.asset.path),png);await add({...opts,kind:'image',base64});assert.equal((await readdir(path.join(project,'素材'))).length,1);const saved=await add({project:'p',kind:'image',base64});assert.equal(saved.asset.status,'已保存原件');assert.equal(saved.asset.id,got.asset.id);assert.equal((await readdir(path.join(project,'素材'))).length,1);const again=await add({...opts,kind:'image',base64});assert.equal(again.asset.status,'已保存原件');assert.equal((await call('collect',{kind:'image',base64:'YUFBQQ=='})).status,400);assert.equal((await call('image-chunk',{...opts,seq:1,last:true,upload:first.upload,base64})).status,400);
});

test('直链按响应内容取原件；网页、拒绝、伪装和截断只留出处',async t=>{
  const {add}=await setup(t,{async download(url){const leaf=new URL(url).pathname;if(leaf==='/private.jpg')throw Error('HTTP 403');return {stream:Readable.from([leaf==='/wrong.jpg'?Buffer.from('<html>'):png]),mime:leaf==='/article'?'text/html':'image/png',size:leaf==='/short.png'?png.length+500:undefined};}});
  const orig=await add({kind:'link',url:'https://media.example/opaque?id=2',author:'图集',name:'远山'});assert.equal(orig.warning,'');assert.equal(orig.asset.type,'image');assert.equal(orig.asset.status,'已保存原件');assert.deepEqual(await readFile(orig.asset.path),png);
  for(const leaf of ['notes.html','article','wrong.jpg','private.jpg','short.png']){const r=await add({kind:'link',url:'https://media.example/'+leaf,name:'页标题'});assert.equal(r.asset.status,'仅存出处');assert.equal(r.asset.name,'页标题');assert.equal(r.asset.origins[0].source,'https://media.example/'+leaf);assert.equal(r.asset.path,null);assert.equal(!!r.warning,/jpg|png/.test(leaf));}
});

test('实际 sips 生成 JPEG；缓存/原件消失均可区分，缩略图路由只接受素材 id',async t=>{
  if(process.platform!=='darwin')return t.skip('sips 是 macOS 工具');const {wb,ok,add,call}=await setup(t,{inspect:undefined});const a=(await add({kind:'image',base64})).asset;assert.ok(a.thumbnail);const r=await call('thumb',null,`?id=${a.id}`);assert.equal(r.mime,'image/jpeg');assert.equal((await readFile(r.file))[0],255);await rm(a.path);assert.equal((await ok('list')).assets[0].status,'仅参考图');await rm(r.file);assert.equal((await ok('list')).assets[0].status,'仅存出处');assert.equal((await call('thumb',null,'?id=../assets.json')).status,404);assert.ok((await stat(path.join(wb,'assets.json'))).isFile());
});

test('无扩展名的视频直链可取原件，ffmpeg 解出封面和时长',async t=>{
  let bytes;const {home,add,call}=await setup(t,{inspect:undefined,download:async()=>({stream:Readable.from([bytes]),size:bytes.length,mime:'video/mp4'})});
  const movie=path.join(home,'短片.mp4');try{await promisify(execFile)('ffmpeg',['-v','error','-f','lavfi','-i','color=c=blue:s=64x32:d=1','-an','-c:v','mpeg4',movie],{timeout:8000});}catch(e){if(e.code==='ENOENT')return t.skip('ffmpeg 未安装');throw e;}
  bytes=await readFile(movie);const r=await add({kind:'link',url:'https://media.example/clip?id=123'});assert.equal(r.asset.status,'已保存原件');assert.equal(r.asset.type,'video');assert.ok(r.asset.duration>=1);assert.equal((await call('thumb',null,`?id=${r.asset.id}`)).mime,'image/jpeg');
});

test('拒绝越界项目、软链素材目录、目录文件、不可信协议；坏索引不覆盖',async t=>{
  const {home,project,wb,call}=await setup(t);assert.equal((await call('collect',{kind:'image',base64,project:'../../escape'})).status,404);await symlink(home,path.join(project,'素材'));assert.notEqual((await call('collect',{kind:'image',base64,project:'p'})).status,200);
  assert.notEqual((await call('collect',{kind:'file',path:project})).status,200);assert.notEqual((await call('collect',{kind:'link',url:'file:///tmp/image.jpg'})).status,200);await writeFile(path.join(wb,'assets.json'),'bad');assert.notEqual((await call('collect',{kind:'image',base64})).status,200);assert.equal(await readFile(path.join(wb,'assets.json'),'utf8'),'bad');
  for(const u of ['http://127.0.0.1/a','http://169.254.169.254/x','http://10.3.2.1/x','http://[::1]/','https://example.org:8080/'])await assert.rejects(remoteMedia(u));
});
