import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { parseArgs, promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { mkdir, realpath, readdir, readFile, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { routes } from '../src/wb-assets.mjs';

const {values}=parseArgs({options:{home:{type:'string'},port:{type:'string'}}});
if(!values.home || !/^\d+$/.test(values.port||''))throw Error('使用 --home <空目录> --port <端口>');
const home=await realpath(values.home), realHome=await realpath(os.homedir());
if(home===realHome || home===path.join(realHome,'.autopub') || home.startsWith(path.join(realHome,'.autopub')+path.sep) || (await readdir(home)).length)throw Error('--home 必须是独立空目录');
const wb=path.join(home,'workbench'), sample=path.join(home,'样片'),staticRoot=fileURLToPath(new URL('../app/workbench/',import.meta.url));
await mkdir(wb);await mkdir(sample);const projects=[{id:'ridge',name:'山脊来信'},{id:'tide',name:'潮汐手记'}].map(p=>({...p,path:path.join(home,p.name)}));
for(const p of projects)await mkdir(p.path);await writeFile(path.join(wb,'projects.json'),JSON.stringify(projects));
// Synthetic woodcut-style landscapes, generated offline. No personal images in the preview.
function crc(b){let n=-1;for(const c of b){n^=c;for(let j=0;j<8;j++)n=(n>>>1)^((n&1)?0xedb88320:0);}return (n^-1)>>>0;}
function block(type,data){const h=Buffer.alloc(4),c=Buffer.alloc(4),p=Buffer.concat([Buffer.from(type),data]);h.writeUInt32BE(data.length);c.writeUInt32BE(crc(p));return Buffer.concat([h,p,c]);}
const palettes=[['#dedcd0','#edbe75','#bab7a2','#758879','#344746'],['#c3d6d6','#f4d3ad','#9aabaf','#637d89','#364d62'],['#d8c4ad','#e7764e','#c4a291','#9c766a','#554f53'],['#cac7b9','#e7da9c','#b0a484','#858963','#525c4a'],['#aeb7c3','#e9ddc7','#9a97a7','#706a82','#47465d']];
function illustration(i){const w=420,h=[232,285,216,305][i%4],ih=Buffer.alloc(13),bytes=Buffer.alloc(h*(1+w*3));ih.writeUInt32BE(w);ih.writeUInt32BE(h,4);ih[8]=8;ih[9]=2;
  const colors=palettes[i%5].map(c=>[1,3,5].map(k=>parseInt(c.slice(k,k+2),16)));let seed=31+i;
  for(let x=0;x<w;x++){const a=x/w;const ridge=(j)=>h*(.38+.16*j+.10*Math.sin(a*6+i+j*3)+.05*Math.cos(a*11+i*2+j)+.016*Math.sin(a*36+j*4+i));const heights=[ridge(0),ridge(1),ridge(2)];
    for(let y=0;y<h;y++){const p=y*(1+w*3)+1+x*3;seed=(Math.imul(1664525,seed)+1013904223)>>>0;let k=(x-w*(.18+.14*(i%5)))**2+(y-h*.26)**2<(h*.13)**2?1:0;
      for(let j=0;j<3;j++)if(y>heights[j])k=j+2;const noise=(seed/2**32-.5)*10+2*Math.sin(y/h*2);for(let c=0;c<3;c++)bytes[p+c]=Math.round(colors[k][c]+noise);}}
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),block('IHDR',ih),block('IDAT',deflateSync(bytes)),block('IEND',Buffer.alloc(0))]);}
const photo=path.join(sample,'拾取样片.png');await writeFile(photo,illustration(21));
// Preview links have deterministic offline responses. No request leaves localhost.
const table=routes({home,async download(raw){const u=new URL(raw);if(u.hostname==='media.example'&&u.pathname==='/山.png'.replace('山',encodeURIComponent('山')))return {stream:createReadStream(photo),mime:'image/png'};
  if(/\.(png|mp4)$/i.test(u.pathname))throw Error('演示源未提供此原件');return {stream:Readable.from([]),mime:'text/html'};}});
async function add(body){const r=await table.find(x=>x.path.endsWith('/collect')).handle(null,null,body);if(r.status!==200)throw Error(r.json.error);}
await add({kind:'link',url:'https://archive.example/field-notes.html',name:'海湾的手绘地图',author:'山野资料室'});
const doc=path.join(sample,'取景清单.md');await writeFile(doc,'# 河谷取景\n溪边、回廊、山径。\n');await add({kind:'file',path:doc,author:'外景组',project:'ridge'});
function wave(){const n=16000,b=Buffer.alloc(44+n*2);b.write('RIFF');b.writeUInt32LE(36+n*2,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(8000,24);b.writeUInt32LE(16000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(n*2,40);for(let i=0;i<n;i++)b.writeInt16LE(Math.round(800*Math.sin(i*.12)),44+2*i);return b;}
const wav=path.join(sample,'山谷和声.wav');await writeFile(wav,wave());await add({kind:'file',path:wav,name:'山谷和声',project:'ridge',author:'声音组'});
for(let i=0;i<2;i++){const mp4=path.join(sample,`转场${i+1}.mp4`);try{await promisify(execFile)('ffmpeg',['-v','error','-loop','1','-i',photo,'-t','1','-vf',`scale=320:180,eq=contrast=${1+.1*i}`,'-pix_fmt','yuv420p','-y',mp4],{timeout:10000});}catch{continue;}await add({kind:'file',path:mp4,name:['山脊转场','山脊转场 · 逆光'][i],author:'外景组',project:'ridge'});}
const names=['晨雾退去','群青海岬','落日留白','青峰横岭','夜色将至','漫过堤岸','回望远山','赤土高地','苍翠山径','风过南坡','林间晴昼','雨后青屿','晚霞入谷','云下平原','薄暮山口'];
for(let i=names.length-1;i>=0;i--){const f=path.join(sample,`${names[i]}.png`);await writeFile(f,illustration(i));await add({kind:'file',path:f,name:names[i],author:['版画小组','外景组','投稿人 · 岛屿'][i%3],source:`https://archive.example/print/${i+1}`,project:i%6===4?null:projects[i%2].id,reference:i===3,description:`层叠的远山与日光，${names[i]}`,tags:['远山','版画']});}
const files=new Map([['/',['dev/assets.html','text/html']],['/dev/assets.html',['dev/assets.html','text/html']],['/mod-assets.js',['mod-assets.js','text/javascript']],['/mod-assets.css',['mod-assets.css','text/css']]]);
let origin;
const server=http.createServer(async(req,res)=>{function json(status,x){res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(x));}
  try{if(req.headers.host!==origin?.host || (req.headers.origin&&req.headers.origin!==origin.origin))return json(403,{error:'只接受本机同源预览'});
    const u=new URL(req.url,origin);res.setHeader('X-Content-Type-Options','nosniff');if(req.method==='GET' && files.has(u.pathname)){const [f,m]=files.get(u.pathname);res.setHeader('Content-Type',m+'; charset=utf-8');res.end(await readFile(path.join(staticRoot,f)));return;}
    if(req.method==='GET'&&u.pathname==='/demo/pick')return json(200,{path:photo});const route=table.find(x=>x.method===req.method && x.path===u.pathname);if(!route)return json(404,{error:'不存在'});
    let b;if(req.method==='POST'){if(!/^application\/json\b/.test(req.headers['content-type']||''))return json(415,{error:'需要 JSON'});let size=0;const parts=[];for await(const c of req){if((size+=c.length)>131072)return json(413,{error:'请求太大'});parts.push(c);}b=JSON.parse(Buffer.concat(parts));if(b.kind==='file'&&b.path!==photo)return json(403,{error:'预览只能选择样片'});}
    const r=await route.handle(req,u,b);if(!r.file)return json(r.status,r.json);res.setHeader('Content-Type',r.mime);res.end(await readFile(r.file));
  }catch(e){return json(400,{error:e.message});}});
server.listen(Number(values.port),'127.0.0.1',()=>{origin=new URL(`http://127.0.0.1:${server.address().port}`);console.log(origin.origin);});
