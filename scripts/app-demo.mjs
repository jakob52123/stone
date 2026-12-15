#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { atomic, openStore } from '../src/storage.mjs';
import { fingerprint } from '../src/media.mjs';
import { bj, DAY } from '../src/time.mjs';
import { serve } from '../src/server.mjs';
import { createWorkbench } from '../src/workbench.mjs';

import { routes as assetRoutes } from '../src/wb-assets.mjs';
export function seed(home) {
  home = realpathSync(home);
  const production = path.resolve(homedir(), '.autopub');
  if (
    home === production || home.startsWith(production + path.sep) ||
    readdirSync(home).some((n) => n !== 'demo.out' || statSync(path.join(home, n)).size !== 0)
  ) throw Error('演示需要独立的空目录');
  const save = (name, data) => atomic(path.join(home, name), JSON.stringify(data));
  save('app-demo.json', { offline: true });
  save('config.json', {
    platforms: {
      douyin: { nickname: '山间放映室' },
      tencent: { nickname: '山间影集' },
      kuaishou: { enabled: true, nickname: '山间小记' },
    },
  });
  const s = openStore(home), now = s.timestamp();
  const join = (...parts) => path.join(home, ...parts);
  for (const dir of ['fixtures', '素材', 'bridge/logs']) {
    mkdirSync(join(dir), { recursive: true, mode: 0o700 });
  }
  for (const asset of ['山间清晨.mp4', '山间清晨.png', '示例预填.png']) {
    copyFileSync(
      new URL('demo-assets/' + asset, import.meta.url),
      join(asset === '示例预填.png' ? 'data/shots' : '素材', asset),
    );
  }
  const project = join('山间短片');
  mkdirSync(project, { mode: 0o700 });
  atomic(path.join(project, '拍摄提纲.md'), '开场拍晨雾，结尾回到石桥。\n');
  const wb = createWorkbench(home, true),
    p = wb.post('projects', { path: project }),
    session = wb.post('sessions', { project: p.id });
  wb.post('layout', { panes: [session.id], focus: session.id, zoom: null, bot: false, weights: [1] });
  atomic(join('素材', '制作卡.md'), '晨雾被风吹散，远山的轮廓逐渐清晰。\n');
  atomic(join('bridge/logs/bridge.log'), `${now} INFO received allowed message\n`);
  atomic(join('logs/tick.log'), `${now} 演示巡检完成\n`);
  const base = {
    platform: 'douyin',
    postId: 'sample-post',
    postTitle: '雨停后的石桥',
    postUrl: 'https://example.invalid/stone',
    author: '河岸旁的观众',
    commentId: 'sample-comment',
    text: '水里的倒影真清楚',
    time: now,
    replied: false,
    replyable: true,
  };
  for (const [platform, cfg] of Object.entries(s.config.platforms).filter(([, c]) => c.enabled)) {
    const ok = platform !== 'kuaishou';
    s.meta.logins[platform] = { ok, at: now, nickname: cfg.nickname, message: ok ? '' : '需要重新登录' };
    if (!ok) s.meta.paused[platform] = { at: now, message: '需要重新登录' };
    save(`fixtures/${platform}.login.json`, { ok: true, loggedIn: true, nickname: cfg.nickname });
    const fixture = JSON.parse(
      readFileSync(
        new URL(`../test/fixtures/fake-ok/${platform}.publish.json`, import.meta.url),
        'utf8',
      ),
    );
    fixture.live = { ok: true, status: 'submitted', evidence: { message: '演示已提交' }, shots: [] };
    fixture['dry-run'].shots = [join('data/shots/示例预填.png')];
    save(`fixtures/${platform}.publish.json`, fixture);
    save(`fixtures/${platform}.comments.json`, {
      ok: true,
      comments: platform === 'douyin'
        ? [base, { ...base, commentId: 'sample-new', author: '看晨光的观众', text: '清早会听到鸟叫吗' }]
        : [],
    });
    save(`fixtures/${platform}.reply.json`, {
      'dry-run': { ok: true, status: 'dry_run_filled', shots: [] },
      live: { ok: true, status: 'replied', shots: [] },
    });
    save(`fixtures/${platform}.readback.json`, { ok: true, posts: [], demoPosts: true });
  }
  s.meta.lastTick = { at: now, ok: true };
  s.saveMeta();
  s.record({
    ...base,
    commentAt: now,
    mode: 'draft',
    status: 'drafted',
    reply: '桥下的水刚好静下来了。',
  });
  s.record({
    ...base,
    commentAt: now,
    commentId: 'sample-done',
    author: '路过的观众',
    text: '喜欢最后那个镜头',
    mode: 'live',
    status: 'replied',
    reply: '谢谢你看到最后。',
    attempted: true,
  });
  for (
    const [i, title, state] of [[1, '石阶上的午后光影', 'planned'], [
      2,
      '雨停后的石桥',
      'verified_published',
    ], [3, '池塘边的芦苇', 'verified_reviewing']]
  ) {
    const id = `job-demo-${i}`, at = new Date(Date.now() - i * 3600000).toISOString();
    const t = {
      platform: 'douyin',
      title,
      desc: '',
      tags: ['山水'],
      visibility: 'public',
      platformExtra: {},
      scheduleAt: i === 1 ? bj(Date.now() + DAY) : null,
      state,
      shots: [],
    };
    if (i !== 1) {
      Object.assign(t, {
        attemptAt: at,
        attempted: true,
        post: {
          url: 'https://example.invalid/stone',
          publishAt: at,
          status: i === 2 ? 'published' : 'reviewing',
        },
      });
    }
    const video = join('素材', `往期短片${i}.mp4`);
    // Distinct exports of the example clip, each with a valid 9-byte MP4 free box.
    atomic(
      video,
      Buffer.concat([
        readFileSync(join('素材/山间清晨.mp4')),
        Buffer.from([0, 0, 0, 9, 102, 114, 101, 101, i]),
      ]),
    );
    const { realpath, sha256 } = fingerprint(video);
    s.saveJob({
      id,
      video,
      videoIdentity: { realpath, sha256 },
      cover: join('素材/山间清晨.png'),
      createdAt: at,
      aiDeclared: true,
      targets: [t],
    });
    s.event({ type: 'created', jobId: id, titles: { douyin: title } });
    if (i !== 1) {
      for (
        const [event, to] of [
          ['dry_ok', 'dry_run_ok'],
          ['authorize', 'queued'],
          ['begin', 'publishing'],
          ['evidence', 'submitted'],
          ['readback', state],
        ]
      ) s.event({ type: 'transition', jobId: id, platform: 'douyin', event, to });
    }
  }
}
if (import.meta.main) {
  try {
    const { values } = parseArgs({
      options: { home: { type: 'string' }, port: { type: 'string', default: '47321' } },
    });
    if (!values.home) throw Error('请用 --home 指定空目录');
    const home = realpathSync(values.home);
    seed(home);
    const collect=assetRoutes({home,inspect:async(_,type,thumb)=>{
      if (type==='image') copyFileSync(new URL('demo-assets/山间清晨.jpg',import.meta.url),thumb);
      return {hasThumb:type==='image',duration:null,tags:[],description:''};
    }}).find(r=>r.path.endsWith('/collect'));
    for (const name of ['山间清晨.png','山间清晨.mp4','制作卡.md']) {
      const r=await collect.handle(null,null,{kind:'file',path:path.join(home,'素材',name),author:'山间放映室',
        ...(name === '山间清晨.png' ? { tags:['选题池'], description:'晨雾散开后，石桥的倒影逐渐清晰。' } : {})});
      if(r.status!==200) throw Error(r.json.error);
    }
    for (const [name,desc] of [['镜头检查','检查镜头的动作与时长'],['字幕校对','检查字幕断句']]) {
      const folder=path.join(home,'demo-skills',name);mkdirSync(folder,{recursive:true});
      atomic(path.join(folder,'SKILL.md'),`---\nname: ${name}\ndescription: ${desc}\nversion: v1\n---\n${desc}，给出一句修改建议。`);
    }
    const server = await serve({ home, port: Number(values.port) });
    console.log(
      `演示服务：http://127.0.0.1:${server.port}/ （使用本次 home 的 app/token 鉴权，不在日志中输出）`,
    );
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
