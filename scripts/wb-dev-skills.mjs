import http from 'node:http';
import { mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { routes } from '../src/wb-skills.mjs';

const { values } = parseArgs({ options: { home: { type: 'string' }, port: { type: 'string', default: '4184' } } });
if (!values.home) throw Error('请指定 --home <已有空目录>');
const home = await realpath(values.home), live = join(homedir(), '.autopub');
if (home === live || home.startsWith(live + sep) || (await readdir(home)).length) throw Error('只接受临时空目录');
const port = Number(values.port);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('端口无效');
// Both roots are pinned even if a client passes an arbitrary project parameter.
process.env.AUTOPUB_PERSONAL_SKILLS_DIR = join(home, 'samples/personal');
process.env.AUTOPUB_PROJECT_SKILLS_DIR = join(home, 'samples/project/.claude/skills');
const sample = [
  ['personal','01-beats','节奏检查','检查停顿和镜头之间的节奏','v3',5200],
  ['personal','02-prompt','提示词复核','生成前检查动作与构图','v1',700],
  ['personal','03-sound','声音设计','为对白留出环境声的位置','',900],
  ['project','04-board','分镜草图','把台词拆成连续镜头','v2',2700],
  ['project','05-continuity','镜头连续性','核对光线、朝向和道具','v4',3000],
  ['project','06-cut','剪辑草稿','按镜头次序列出剪辑点','v1',1400]
];
for (const [source, dir, name, desc, version, tokens] of sample) {
  const root = source === 'project' ? process.env.AUTOPUB_PROJECT_SKILLS_DIR : process.env.AUTOPUB_PERSONAL_SKILLS_DIR;
  await mkdir(join(root,dir), { recursive: true });
  const text = `SKILL-MARK-${dir}\n${desc}。\n`;
  await writeFile(join(root,dir,'SKILL.md'), `---\nname: ${name}\ndescription: ${desc}\n${version ? `version: ${version}\n` : ''}---\n${text.repeat(Math.ceil(tokens*4/text.length)).slice(0,tokens*4)}`);
}
const api = routes({ home });
const files = new Map([
  ['/', ['dev/skills.html', 'text/html']], ['/dev/skills.html', ['dev/skills.html', 'text/html']],
  ['/mod-skills.js', ['mod-skills.js', 'text/javascript']], ['/mod-skills.css', ['mod-skills.css', 'text/css']]
]);
const server = http.createServer(async (req,res) => {
  const reply = (status, type, data) => { res.writeHead(status, { 'content-type': type+'; charset=utf-8', 'cache-control':'no-store', 'x-content-type-options':'nosniff' }); res.end(data); };
  try {
    const host = `127.0.0.1:${server.address().port}`, origin = 'http://'+host;
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== origin)) return reply(403,'text/plain','Forbidden');
    const url = new URL(req.url, origin), route = api.find(r => r.method === req.method && r.path === url.pathname);
    if (route) {
      let body;
      if (req.method === 'POST') {
        if (req.headers['content-type']?.split(';')[0] !== 'application/json') return reply(415,'text/plain','JSON required');
        const chunks = []; let bytes = 0;
        for await (const chunk of req) { bytes += chunk.length; if (bytes > 131072) return reply(413,'text/plain','Too large'); chunks.push(chunk); }
        try { body = JSON.parse(Buffer.concat(chunks)); } catch { return reply(400,'text/plain','Invalid JSON'); }
      }
      const { status, json } = await route.handle(req,url,body); return reply(status,'application/json',JSON.stringify(json));
    }
    const asset = files.get(url.pathname);
    if (req.method !== 'GET' || !asset) return reply(404,'text/plain','Not found');
    reply(200, asset[1], await readFile(new URL('../app/workbench/'+asset[0], import.meta.url)));
  } catch { reply(500,'text/plain','Preview failed'); }
});
server.listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${server.address().port}/`));
