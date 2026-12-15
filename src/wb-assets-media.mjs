import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import { isIPv4 } from 'node:net';
import { extname } from 'node:path';
import { open, stat, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);

export function kind(name) {
  const ext = extname(name).toLowerCase().slice(1);
  if (/^(png|jpe?g|gif|webp|bmp|tiff?|heic|heif|avif|svg)$/.test(ext)) return 'image';
  if (/^(mp4|m4v|mov|mkv|webm|avi)$/.test(ext)) return 'video';
  if (/^(mp3|aac|m4a|wav|flac|ogg|aiff)$/.test(ext)) return 'audio';
  return 'doc';
}
export function signature(b) {
  const s = b.toString('latin1');
  if (s.startsWith('\x89PNG\r\n\x1a\n')) return 'png';
  if (s.startsWith('\xff\xd8\xff')) return 'jpg';
  if (/^GIF8[79]a/.test(s)) return 'gif';
  if (/^RIFF[\s\S]{4}WEBP/.test(s)) return 'webp';
  if (/^(II\x2a\x00|MM\x00\x2a)/.test(s)) return 'tif';
  if (s.startsWith('BM')) return 'bmp';
  if (s.slice(4,8)==='ftyp') return /^avi[fs]/.test(s.slice(8))?'avif':/^(hei[cf]|mif1|heix)/.test(s.slice(8))?'heic':'mp4';
  if (s.startsWith('\x1a\x45\xdf\xa3')) return 'webm';
  if (/^RIFF[\s\S]{4}AVI /.test(s)) return 'avi';
  return '';
}
export async function fileSignature(file) {
  const f = await open(file,'r');
  try { const b = Buffer.alloc(32); const { bytesRead } = await f.read(b); return signature(b.subarray(0,bytesRead)); }
  finally { await f.close(); }
}

// Reject a broken transfer even when a CDN omits Content-Length. Check the
// first complete container record; for PNG also require its terminal chunk.
export async function usableFormat(file, size) {
  const sig=await fileSignature(file); if(!sig || size<16)return '';
  const fd=await open(file,'r');
  try {
    const header=Buffer.alloc(32), tail=Buffer.alloc(12);await fd.read(header,0,32,0);await fd.read(tail,0,12,size-12);
    if(sig==='png' && (size<45 || header.toString('ascii',12,16)!=='IHDR' || tail.toString('hex')!=='0000000049454e44ae426082'))return '';
    if(sig==='jpg' && (size<32 || !tail.includes(Buffer.from([255,217]))))return '';
    if(sig==='gif' && tail.at(-1)!==0x3b)return '';
    if(['avi','webp'].includes(sig) && header.readUInt32LE(4)+8!==size)return '';
    if(['mp4','heic','avif'].includes(sig) && size<=header.readUInt32BE(0))return '';
    return sig;
  } finally {await fd.close();}
}

// Download public media, never the machine's loopback/LAN services. Use the
// validated DNS answer for the socket itself, including on each redirect.
function publicIP(ip) {
  if (!isIPv4(ip)) return false;
  const [a,b,c] = ip.split('.').map(Number);
  return !(a===0 || a===10 || a===127 || a>=224 || (a===100 && b>=64 && b<=127) ||
    (a===169 && b===254) || (a===172 && b>=16 && b<=31) || (a===192 && (b===168 || b===0 || (b===88 && c===99))) ||
    (a===198 && (b===18 || b===19 || (b===51 && c===100))) || (a===203 && b===0 && c===113));
}
export function webURL(value) {
  const u = new URL(value);
  if (!['https:','http:'].includes(u.protocol) || u.username || u.password) throw Error('只接受不含凭据的 http(s) 来源页');
  return u;
}
export async function remoteMedia(raw, signal = AbortSignal.timeout(90000)) {
  let u = webURL(raw);
  for (let i=0; i<5; i++) {
    if (u.port || u.hostname.includes(':') || (isIPv4(u.hostname) && !publicIP(u.hostname))) throw Error('不下载非公网或非标准端口的地址');
    const res = await new Promise((resolve,reject) => {
      const req = (u.protocol==='https:'?https:http).get(u, {signal, agent:false, family:4,
        lookup(host, opts, cb) { dns.lookup(host,{family:4},(err,ip) => {
          if (err || !publicIP(ip)) return cb(Error('来源不是可访问的公网地址'));
          if (opts.all) cb(null,[{address:ip,family:4}]); else cb(null,ip,4);
        }); }, headers:{Accept:'image/*, video/*, text/html;q=0.5'} },resolve);
      req.on('error',reject);
    });
    if ([301,302,303,307,308].includes(res.statusCode) && res.headers.location) {
      res.destroy(); u=webURL(new URL(res.headers.location,u)); continue;
    }
    if (res.statusCode!==200) { res.destroy(); throw Error(`来源返回 HTTP ${res.statusCode}`); }
    return { stream:res, mime:String(res.headers['content-type']||'').split(';')[0].toLowerCase(), size:Number(res.headers['content-length']), url:u.href };
  }
  throw Error('来源重定向过多');
}

// Vision is local to macOS. Never send images to an agent or external model.
const classify = `ObjC.import('Vision'); function run(args) {
  const r=$.VNClassifyImageRequest.alloc.init;
  const h=$.VNImageRequestHandler.alloc.initWithURLOptions($.NSURL.fileURLWithPath(args[0]),$({}));
  if (!h.performRequestsError($([r]),null)) return '[]';
  const a=r.results, tags=[]; for(let i=0;i<Math.min(5,a.count);i++) {
    const x=a.objectAtIndex(i); if(x.confidence>=0.25) tags.push(ObjC.unwrap(x.identifier).replace(/_/g,' '));
  } return JSON.stringify(tags);
}`;
export async function inspectMedia(file, type, thumb) {
  const info = {hasThumb:false, duration:null, tags:[], description:''};
  const sig = await fileSignature(file);
  const demux = ({mp4:'mov',avi:'avi',webm:'matroska'})[sig] || ({'.wav':'wav','.mp3':'mp3','.m4a':'mov','.flac':'flac','.aac':'aac','.ogg':'ogg'})[extname(file).toLowerCase()];
  const args = demux && ['-protocol_whitelist','file','-f',demux,'-i',file];
  if (args && ['audio','video'].includes(type)) try {
    const {stdout}=await exec('ffprobe',['-v','error',...args,'-show_entries','format=duration','-of','csv=p=0'],{timeout:7000});
    if (Number(stdout)>0) info.duration=Number(stdout);
  } catch { /* No duration is better than a guessed one. */ }
  try {
    if (type==='image' && sig) await exec('/usr/bin/sips',['-s','format','jpeg','-Z','560',file,'--out',thumb],{timeout:12000});
    else if (type==='video' && args) await exec('ffmpeg',['-v','error','-nostdin',...args,'-frames:v','1','-vf',"scale='min(iw,560)':-2",'-y',thumb],{timeout:16000});
    else return info;
    info.hasThumb=(await stat(thumb)).size>0 && (await fileSignature(thumb))==='jpg';
    if (!info.hasThumb) throw Error('无缩略图');
  } catch { await rm(thumb,{force:true}); return info; }
  try {
    const {stdout}=await exec('/usr/bin/osascript',['-l','JavaScript','-e',classify,thumb],{timeout:5000});
    const zh={outdoor:'户外',sky:'天空','blue sky':'蓝天',cloud:'云',mountain:'山',landscape:'风景',water:'水面',sea:'海',ocean:'海洋',coast:'海岸',beach:'沙滩',tree:'树木',forest:'森林',flower:'花',sunset:'日落',person:'人物',building:'建筑',table:'桌子',food:'食物',animal:'动物',material:'材质',textile:'织物'};
    info.tags=JSON.parse(stdout).map(label=>zh[label]||label);
    if (info.tags.length) info.description=`画面识别：${info.tags.join('、')}`;
  } catch { /* Vision unavailable: leave editable fields empty. */ }
  return info;
}
