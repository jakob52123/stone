import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, constants } from 'node:fs';
import { readFile, writeFile, stat, lstat, mkdir, mkdtemp, copyFile, link, rm, rename, realpath } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';
import { usableFormat, inspectMedia, kind, remoteMedia, webURL } from './wb-assets-media.mjs';

const writers=new Map();
const ROOT='/api/wb/assets/', SAVED='已保存原件', LOCAL='引用本地文件', PREVIEW='仅参考图', SOURCE='仅存出处';
const IMG_LIMIT=12*1024**2, REMOTE_LIMIT=512*1024**2;
const bad=(message,status=400)=>{throw Object.assign(Error(message),{status});};
const text=(v,n=1000)=>typeof v==='string'?v.trim().slice(0,n):'';
const safeName=s=>path.basename(s).replace(/[\x00-\x1f\x7f/:\\]/g,'_').slice(0,100).replace(/^\.+/,'') || '素材';
const tags=v=>[...new Set((Array.isArray(v)?v:[]).map(s=>text(s,64)).filter(Boolean))].slice(0,32);
async function jsonFile(f) {try{return JSON.parse(await readFile(f,'utf8'));}catch(e){if(e.code==='ENOENT')return [];throw e;}}
async function regular(f) { try {const s=await lstat(f);return s.isFile()?s:null;}catch(e){if(e.code==='ENOENT'||e.code==='ENOTDIR')return null;throw e;} }
async function digest(f) {const h=createHash('sha256');for await(const c of createReadStream(f,{flags:constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK}))h.update(c);return h.digest('hex');}
const fingerprint=s=>s && [s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join(':');
function location(path,status,s,sha256){return {path,status,mtimeMs:s.mtimeMs,ctimeMs:s.ctimeMs,fingerprint:fingerprint(s),sha256};}
async function stage(input,file,limit) {
  let size=0; const hash=createHash('sha256');
  const meter=new Transform({transform(c,_,cb){size+=c.length;if(size>limit)return cb(Object.assign(Error('文件超过大小限制'),{status:413}));hash.update(c);cb(null,c);}});
  await pipeline(input,meter,createWriteStream(file,{flags:'wx',mode:0o600}));
  if (!size) bad('文件为空'); return {sha256:hash.digest('hex'),size};
}
function decode(s) {if(typeof s!=='string'||!s||s.length>Math.ceil(IMG_LIMIT/3)*4||!/^([A-Za-z0-9+/]+={0,2})$/.test(s)||s.length%4)bad('无效的剪贴板图片');return Buffer.from(s,'base64');}

// WB-01 owns projects.json. This module never changes it or accepts a project path from the client.
export function routes({home, download=remoteMedia, inspect=inspectMedia, hashFile=digest}) {
  const wb=path.join(home,'workbench'), index=path.join(wb,'assets.json'), thumbs=path.join(wb,'asset-thumbs');
  const projectList=()=>jsonFile(path.join(wb,'projects.json'));
  const thumb=id=>path.join(thumbs,`${id}.jpg`);
  const uploads=new Map();
  function locked(fn){
    const key=path.resolve(index),result=(writers.get(key)||Promise.resolve()).then(fn);
    const tail=result.catch(()=>{});writers.set(key,tail);tail.then(()=>{if(writers.get(key)===tail)writers.delete(key);});return result;
  }
  async function save(rows){await mkdir(wb,{recursive:true});const t=index+'.'+randomUUID();try{await writeFile(t,JSON.stringify(rows,null,2)+'\n',{mode:0o600});await rename(t,index);}finally{await rm(t,{force:true});}}
  // Share in-flight reads, but never cache a result if the file changed mid-read.
  const hashes=new Map();
  async function cachedHash(file,s){
    const key=fingerprint(s);
    if(hashes.has(key))return hashes.get(key);
    const pending=hashFile(file).then(async hash=>{
      if(fingerprint(await regular(file))!==key)bad('所选文件在收录过程中发生变化，请重选');
      return hash;
    });
    hashes.set(key,pending);
    if(hashes.size>512)hashes.delete(hashes.keys().next().value);
    try{return await pending;}catch(e){if(hashes.get(key)===pending)hashes.delete(key);throw e;}
  }
  // Read and hash against a snapshot outside the writer queue. Re-stat inside
  // the transaction; only an exact match can restore a location as an original.
  async function verify(rows){
    const checked=new Map();
    for(const a of rows){
      for(const l of a.locations){
        const s=await regular(l.path);if(!s||s.size!==a.size)continue;
        const key=fingerprint(s);
        const hash=l.fingerprint===key ? l.sha256 : await cachedHash(l.path,s);
        checked.set(key,hash);
        if(hash===a.sha256)break;
      }
    }
    return checked;
  }
  async function refresh(a,checked){
    const hasThumb=!!(await regular(thumb(a.id))); let selected;
    for(const l of a.locations){const s=await regular(l.path);if(!s||s.size!==a.size)continue;
      const key=fingerprint(s);
      if(l.fingerprint!==key){
        if(!checked.has(key))continue;
        // Persist mismatches too, so a restart doesn't trigger another full read.
        Object.assign(l,location(l.path,l.status,s,checked.get(key)));
      }
      if(l.sha256!==a.sha256)continue;
      selected=l;break;
    }
    a.status=selected?.status || (hasThumb?PREVIEW:SOURCE); a.path=selected?.path || (hasThumb?thumb(a.id):null);
    a.thumbnail=hasThumb?`${ROOT}thumb?id=${a.id}`:null;
  }
  async function list(){
    const checked=await verify(await jsonFile(index));
    return locked(async()=>{const rows=await jsonFile(index), before=JSON.stringify(rows);await Promise.all(rows.map(a=>refresh(a,checked)));if(JSON.stringify(rows)!==before)await save(rows);
    return {assets:rows.map(publicRow).reverse(),projects:(await projectList()).map(({id,name})=>({id,name}))};});}
  function publicRow({locations,...a}){return a;}
  async function directory(project){
    let root;
    if(project){const p=(await projectList()).find(p=>p.id===project);if(!p)bad('所属项目不存在',404);root=await realpath(p.path);}
    else {root=path.join(wb,'收件箱');await mkdir(root,{recursive:true});root=await realpath(root);}
    const dir=path.join(root,'素材');await mkdir(dir,{recursive:true});if(await realpath(dir)!==dir)bad('素材目录不可是软链接');return dir;
  }
  async function collect(b){
    const mode=b.kind, project=b.project || null;
    if(project && !(await projectList()).some(p=>p.id===project))bad('所属项目不存在',404);
    if(!['file','link','image'].includes(mode))bad('请选择文件、截图或链接');
    let source=text(b.source,4096), author=text(b.author,150), originalPath=null, name=text(b.name,160), warning='', status=SAVED, type='doc', sourceStream, limit=Infinity, advertisedSize, remoteFile=false;
    if(source)source=webURL(source).href;
    let ext='', initial;
    async function checkSource(){
      if(!initial)return;
      const now=await regular(originalPath);
      if(fingerprint(now)!==fingerprint(initial))bad('所选文件在收录过程中发生变化，请重选');
    }
    await mkdir(wb,{recursive:true});const temp=await mkdtemp(path.join(wb,'.asset-'));
    try {
      const snapshot=await jsonFile(index);
      if(mode==='file'){
        if(typeof b.path!=='string'||!path.isAbsolute(b.path))bad('需要选择本地文件');
        originalPath=await realpath(b.path);initial=await regular(originalPath);if(!initial)bad('不是普通文件');if(!initial.size)bad('文件为空');
        name ||= path.basename(originalPath);ext=path.extname(originalPath);type=kind(originalPath);
        status=b.reference===true?LOCAL:SAVED;
      } else if(mode==='image'){
        const bytes=b.bytes || decode(b.base64);if(bytes.length>IMG_LIMIT)bad('截图超过 12 MiB',413);
        sourceStream=Readable.from([bytes]);name ||= '剪贴板截图';type='image';status=b.preview===true?PREVIEW:SAVED;
      } else {
        const u=webURL(text(b.url,4096));source=u.href;let leaf;try{leaf=decodeURIComponent(path.basename(u.pathname));}catch{leaf=path.basename(u.pathname);}
        name ||= leaf || u.hostname;type=kind(u.pathname);status=SOURCE;
        // Known pages need no connection. For opaque CDN URLs inspect the response type, never scrape HTML.
        if(!/\.(?:html?|aspx?|php)\/?$/i.test(u.pathname))try {
          const r=await download(u.href);const isMedia=/^(image|video)\//.test(r.mime);
          if(isMedia || (['image','video'].includes(type) && ['application/octet-stream',''].includes(r.mime))){
            sourceStream=r.stream;advertisedSize=r.size;limit=REMOTE_LIMIT;remoteFile=true;
            if(advertisedSize>limit){sourceStream.destroy();sourceStream=null;throw Error('直链超过 512 MiB');}
          }else{r.stream.destroy();if(['image','video'].includes(type))throw Error('来源没有返回图片或视频原件');}
        } catch(e){warning=`未下载原件：${e.message}；仅存出处`;}
      }
      const staged=originalPath || path.join(temp,'source');let hash=null,size=0;
      // Existing locations can also satisfy a repeated pick after a restart.
      if(initial){
        const key=fingerprint(initial);
        const known=snapshot.flatMap(a=>a.locations).find(l=>l.fingerprint===key);
        hash=known?.sha256 || await cachedHash(originalPath,initial);
        size=initial.size;await checkSource();
      }
      if(sourceStream)try {
        ({sha256:hash,size}=await stage(sourceStream,staged,limit));
        if(mode!=='file'){
          const format=await usableFormat(staged,size);if(!format || (mode==='image'&&kind('x.'+format)!=='image'))bad('没有取得可识别的图片或视频');
          ext='.'+format;type=kind('x'+ext);if(remoteFile&&Number.isFinite(advertisedSize)&&advertisedSize!==size)bad('下载长度不符');
          if(remoteFile)status=SAVED;
        }
      }catch(e){if(!remoteFile)throw e;warning=`未下载原件：${e.message}；仅存出处`;hash=null;size=0;status=SOURCE;}
      const origin={source,author,originalPath,name,license:text(b.license),clip:text(b.clip,100),addedAt:new Date().toISOString()};
      const checked=await verify(snapshot.filter(a=>hash && a.project===project && a.sha256===hash));
      return await locked(async()=>{
        const created=[];
        try {
        const rows=await jsonFile(index);let a=hash && rows.find(x=>x.project===project && x.sha256===hash);
        const merged=!!a;
        a ||= {id:randomUUID(),project,name,type,sha256:hash,size,addedAt:origin.addedAt,locations:[],origins:[],description:'',tags:[],duration:null};
        await refresh(a,checked);
        if(hash){
          if(!a.thumbnail){await mkdir(thumbs,{recursive:true});const t=path.join(temp,'thumb.jpg'), meta=await inspect(staged,type,t);
            if(meta.hasThumb){await rename(t,thumb(a.id));created.push(thumb(a.id));}
            if(!merged){a.tags=meta.tags;a.description=meta.description;a.duration=meta.duration;}
          }
          if(status===LOCAL || (status===SAVED && a.status!==SAVED) || (status===PREVIEW && (a.status===SOURCE || a.path===thumb(a.id)))){
            let loc=null;
            if(status===LOCAL)loc=originalPath;
            else if(status===SAVED && a.status===PREVIEW && a.locations.some(l=>l.status===PREVIEW && l.path===a.path)){
              // Same bytes, now verified as an original. Reuse the project file, not the JPEG thumbnail.
              a.locations.find(l=>l.path===a.path).status=SAVED;
            } else if(status===PREVIEW || status===SAVED){const dir=await directory(project);
              const fname=safeName(name), suffix=path.extname(fname).toLowerCase()===ext.toLowerCase()?'':ext;
              loc=path.join(dir,`${randomUUID().slice(0,8)}-${fname}${suffix}`);
              const tmp=path.join(dir,'.asset-'+randomUUID());
              try{await copyFile(staged,tmp,constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);await link(tmp,loc);created.push(loc);}finally{await rm(tmp,{force:true});}
            }
            if(loc){const s=await stat(loc);
              const l=location(loc,status,s,hash);
              if(!a.locations.some(x=>x.path===loc && x.status===status))a.locations.push(l);
              a.locations.sort((x,y)=>[SAVED,LOCAL,PREVIEW].indexOf(x.status)-[SAVED,LOCAL,PREVIEW].indexOf(y.status));
            }
          }
        }
        await checkSource();
        if(initial && !a.locations.some(l=>l.path===originalPath))a.locations.push(location(originalPath,LOCAL,initial,hash));
        a.origins.push(origin);if(!merged){if(text(b.description))a.description=text(b.description);if(tags(b.tags).length)a.tags=tags(b.tags);rows.push(a);}
        await refresh(a,checked);await save(rows);return {asset:publicRow(a),merged,warning};
        } catch(e){await Promise.all(created.map(f=>rm(f,{force:true})));throw e;}
      });
    } finally {await rm(temp,{recursive:true,force:true});}
  }
  // Keep each JSON request below the host's existing 128 KiB limit.
  function chunk(b){
    const now=Date.now();for(const [id,x] of uploads)if(x.until<now)uploads.delete(id);
    const bytes=decode(b.base64);if(bytes.length>72*1024)bad('图片分片过大',413);
    let id=b.upload,x=uploads.get(id);
    if(!id){if(uploads.size>=4)bad('正在收取其他截图',429);id=randomUUID();x={size:0,parts:[],until:now+120000};}
    if(!x||x.parts.length!==b.seq)bad('截图分片已过期或顺序不符');
    x.size+=bytes.length;if(x.size>IMG_LIMIT||x.parts.length>=200){uploads.delete(id);bad('截图超过限制',413);}
    x.parts.push(bytes);x.until=now+120000;
    if(!b.last){uploads.set(id,x);return {upload:id};}uploads.delete(id);return collect({...b,kind:'image',bytes:Buffer.concat(x.parts)});
  }
  async function update(b){
    const checked=await verify((await jsonFile(index)).filter(a=>a.id===b.id));
    return locked(async()=>{const rows=await jsonFile(index),a=rows.find(x=>x.id===b.id);if(!a)bad('找不到素材',404);
    if('description' in b)a.description=text(b.description);if('tags' in b)a.tags=tags(b.tags);
    await refresh(a,checked);await save(rows);return {asset:publicRow(a)};});}
  const wrap=(method,path,fn)=>({method,path:ROOT+path,async handle(req,url,body){try{return {status:200,...await fn(body||{},url)};}catch(e){return {status:e.status||400,json:{error:e.message}};}}});
  return [wrap('GET','list',async()=>({json:await list()})),wrap('POST','collect',async b=>{const {bytes,...input}=b;return {json:await collect(input)};}),
    wrap('POST','image-chunk',async b=>({json:await chunk(b)})),wrap('POST','update',async b=>({json:await update(b)})),
    wrap('GET','thumb',async(_,u)=>{const id=u.searchParams.get('id');if(!/^[a-f\d-]{36}$/.test(id||'')||!await regular(thumb(id)))bad('没有缩略图',404);return {file:thumb(id),mime:'image/jpeg'};})];
}
