// node scripts/wb-dev-acp.mjs --home <empty-directory> --port <loopback-port>
import http from 'node:http';
import {parseArgs} from 'node:util';
import {readFile,readdir} from 'node:fs/promises';
import path from 'node:path';
import {routes} from '../src/wb-acp.mjs';
import {registry,capabilities,describe} from '../src/wb-acp-agents.mjs';
const {values:{home,port}} = parseArgs({options:{home:{type:'string'},port:{type:'string',default:'0'}}});
if (!home || (await readdir(home)).length) throw Error('--home 需要空目录');
const root = new URL('../app/workbench/',import.meta.url);
const assets = new Map([['/',['dev/acp.html','text/html']],['/dev/acp.html',['dev/acp.html','text/html']],['/mod-acp.js',['mod-acp.js','text/javascript']],['/mod-acp.css',['mod-acp.css','text/css']]]);
const list = async()=>registry.map((e,i)=>describe(e,capabilities(i === 3 ? null : {promptCapabilities:{image:i !== 2}}),i !== 3,i === 3 ? '未安装 pi-acp' : null));
const [r] = routes({home:path.resolve(home),list});
const server = http.createServer(async(req,res)=>{
  const url = new URL(req.url,'http://127.0.0.1');
  try {
    if (req.method === r.method && url.pathname === r.path) {
      const out = await r.handle(req,url,null); res.writeHead(out.status,{'Content-Type':'application/json; charset=utf-8'});return res.end(JSON.stringify(out.json));
    }
    const asset = assets.get(url.pathname);
    if (req.method !== 'GET' || !asset){res.writeHead(404);return res.end();}
    const body = await readFile(new URL(asset[0],root));res.writeHead(200,{'Content-Type':asset[1]+'; charset=utf-8'});res.end(body);
  } catch {res.writeHead(500);res.end();}
});
server.listen(Number(port),'127.0.0.1',()=>console.log(`http://127.0.0.1:${server.address().port}/`));
