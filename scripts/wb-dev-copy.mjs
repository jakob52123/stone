import http from 'node:http';
import path from 'node:path';
import { homedir } from 'node:os';
import { parseArgs } from 'node:util';
import { copyFile, mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { routes } from '../src/wb-copy.mjs';
import { routes as assets } from '../src/wb-assets.mjs';

const { values } = parseArgs({options:{home:{type:'string'},port:{type:'string',default:'47418'}}});
const port = Number(values.port);
if (!values.home || !Number.isInteger(port) || port < 1024 || port > 65535) throw Error('需要 --home <空目录> --port <端口>');
const home = await realpath(values.home), prod = path.join(homedir(),'.autopub');
if (home === prod || home.startsWith(prod + path.sep) || (await readdir(home)).length) throw Error('只能使用空的临时目录');
const projectId = 'coast', wb = path.join(home,'workbench');
await mkdir(wb);
await writeFile(path.join(wb,'projects.json'),JSON.stringify([{id:projectId,name:'海岸短片',path:home}]));
const videos = ['退潮以后-v1.mp4','退潮以后-v2.mp4'].map(name => path.join(home,name));
for (const file of videos) await writeFile(file, 'offline video placeholder: ' + path.basename(file));
const cover = path.join(home,'海边日落.png');
// Original 112×64 palette illustration; no network or media tools in the fixture.
const illustration = 'iVBORw0KGgoAAAANSUhEUgAAAHAAAABABAMAAAAwtO7VAAAAMFBMVEX/8r70rGf/qmDvm1VebXiXVEknMkEgJzMAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADXgtNgAAABlUlEQVR4nO2Wy22EMBCGx0ABoYPIFSDRwB5oIIctIV3mQAOWqAClAyiADZExfuGxGSztYZXMgZf9+R+b8YxZDXlWZHLwD/7xxanIPSdgbzmKE8A6Z4CruVwEZ+d6BVy92xXFwIjgfLi/VOQUzwFv+kEHmw069tFHsQ4AFtWso80mU3aHrzgGBp22ZyfM2d2M6lllvFTtStLJ3hKEQNTFpC39JunuKwX6okdM2tL7+7HbQUcUw45jVzetaBv0mqRQObYFN9EEZtHNJ/bp5oNzW/p98IrV+ieRrOrcLHeN9dNjDfDzDXl5teAAYw4ojdOEywbJ5AVH2VENu2OREpB0uj2pHfzgNLdiaRBcTbmpaiOWBkf3RUaJh0XBYHmsjykwXNXyyKEgsqANnIPYf2jhFETjpiUk5OI97FOSMnlIlg2tBATkQ9BARFPQQOSbGEig3j6OPQZamUNIQQIREgStsHKEHEgVmUN6ovFSzhFSkM4AHPkmSIcHjpHa3eSpAwl4M9EkiG0VPdH0OQcl1URPTlYRcgD4Bds0Zs6lSQwrAAAAAElFTkSuQmCC';
await writeFile(cover, Buffer.from(illustration,'base64'));
const library = assets({home,inspect:async (file,kind,thumb) => {
  await copyFile(file,thumb);
  return {hasThumb:true,description:'',tags:[]};
}});
const image = await library.find(r => r.path.endsWith('/collect')).handle(null,null,
  {project:projectId,kind:'file',path:cover,reference:true,author:'海盐画室'});
if (image.status !== 200) throw Error(image.json.error);
const api = routes({home});
const draft = (title,desc,tags,platformExtra={}) => ({title,desc,tags:tags.split(' '),cover,platformExtra});
const seed = await api.find(r => r.path.endsWith('/save')).handle(null,null,{
  projectId,revision:0,video:videos[0],drafts:{
    douyin:draft('退潮以后','退潮以后，礁石间多出了几百面小镜子。','海边 日落 潮汐'),
    kuaishou:draft('海水退了，太阳还在脚边','蹲下来才发现，每个水洼里都有一场日落。','看海 赶海 海边 日落'),
    tencent:draft('潮水退去后的海岸','风停的几秒里，水洼照出了整片晚霞。','海岸 海边 日落 潮汐 晚霞'),
    xiaohongshu:draft('原来退潮之后的海边还能看到这么多场橘色日落','找一片平坦的礁石，等风停下来。','日落 海边拍照 潮汐'),
    bilibili:draft('把落日留在潮池里','从潮水漫过礁石，拍到暮色吞没余晖。','日落 海岸 短片',{category:'小剧场'}),
  },
});
if (seed.status !== 200) throw Error(seed.json.error);
const files = new Map([['/',['dev/copy.html','text/html']],['/wb/mod-copy.js',['mod-copy.js','text/javascript']],['/wb/mod-copy.css',['mod-copy.css','text/css']]]);
const origin = `http://127.0.0.1:${port}`;
http.createServer(async (req,res) => {
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Frame-Options','DENY');
  const send = (status,data,mime='application/json') => {
    res.writeHead(status,{'Content-Type':mime + (mime.startsWith('image/') ? '' : '; charset=utf-8')});
    res.end(Buffer.isBuffer(data) ? data : JSON.stringify(data));
  };
  try {
    if ('http://' + req.headers.host !== origin || (req.headers.origin && req.headers.origin !== origin)) return send(403,{});
    const url = new URL(req.url,origin), route = api.find(r => r.path === url.pathname && r.method === req.method);
    if (req.method === 'GET') {
      if (files.has(url.pathname)) {
        const [file,type] = files.get(url.pathname);
        return send(200,await readFile(new URL('../app/workbench/' + file,import.meta.url)),type);
      }
      if (req.url === image.json.asset.thumbnail) return send(200,await readFile(cover),'image/png');
      if (url.pathname === '/demo') return send(200,{videos,cover});
    }
    if (!route) return send(404,{});
    let body;
    if (req.method === 'POST') {
      if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') return send(403,{});
      let text = '';
      req.setEncoding('utf8');
      for await (const chunk of req) { text += chunk; if (text.length > 131072) return send(413,{}); }
      body = JSON.parse(text);
      if (body.video !== undefined && !videos.includes(body.video) || Object.values(body.drafts ?? {}).some(p => p.cover != null && p.cover !== cover)) return send(403,{});
    }
    if ((body?.projectId ?? url.searchParams.get('projectId')) !== projectId) return send(403,{});
    const result = await route.handle(req,url,body);
    send(result.status,result.json);
  } catch (e) { send(400,{error:e.message}); }
}).listen(port,'127.0.0.1',() => console.log(origin));
