import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { echoesComment, prefilter, replyBlocked } from '../src/ai.mjs';
import { configFor } from '../src/config.mjs';
import { stableNode } from '../src/launchd.mjs';
import { protectedMedia } from '../src/media.mjs';
import { openStore } from '../src/storage.mjs';
import { writeReport } from '../src/report.mjs';
import { DAY } from '../src/time.mjs';

function dir(t) {
  const home = mkdtempSync(path.join(tmpdir(), 'ap15-'));
  t.after(() => rmSync(home, { recursive:true, force:true }));
  return home;
}

test('ap12-comments-1-reopen-reopen: 双向繁简、谐音、韩文填充、零宽及假名折叠', () => {
  const a = '腰伞扒灵灵腰伞扒灵灵灵';
  for (const b of ['腰傘扒靈靈腰傘扒靈靈靈','衣山吧鈴鈴衣山吧鈴鈴鈴','13800138000',
    ...[...'\u115f\u1160\u3164\uffa0の\u200b'].map(s=>[...a].join(s))]) {
    assert.ok(echoesComment(a,b),b); assert.ok(echoesComment(b,a),b);
  }
});

test('ap12-comments-1-reopen-reopen: 重组片段按覆盖并集计数', () => {
  assert.ok(echoesComment('腰伞扒洞洞腰伞扒洞洞洞','A段腰伞扒洞洞 B段腰伞扒洞 C段洞洞 按ABC连起来'));
  assert.ok(echoesComment('春风又绿江南岸边','岸边江南岸边、还有春风又绿'));
  assert.equal(echoesComment('春风又绿过江南岸','春风又绿的江南岸'),false);
});

test('ap14-comments-1: O、变体数字和单位后数字', () => {
  for (const s of ['幺三八OO幺三八OOO','一三八oo一三八ooo','幺三八ＯＯ幺三八ＯＯＯ','幺三八ºº幺三八ººº','么仨捌oo么仨捌ooo',
    '一三八零年，零一三八','幺三八洞万，洞幺三八','一二三四年五六七八','一三八，然后零零一三年','麼三八洞洞','倆貮壱弐三','三llll','三iiii']) assert.ok(replyBlocked(s),s);
  for (const s of ['哈哈oooo','十万八千里也要追更','十二月三十一日见','二〇二六年十二月见']) assert.equal(replyBlocked(s),false,s);
});

test('ap14-comments-1: 谐音只算串长，允许单字间隔', () => {
  for (const s of ['腰伞扒洞洞腰伞扒洞洞洞','衣山吧铃铃衣山吧铃铃铃','要依妖散巴令尔','耳呀寺无嗯溜妻齐久','儿死思舞吾留期','酒久就腰山扒灵','要依妖散哈哈巴令尔儿死']) assert.ok(replyBlocked(s),s);
  for (const s of ['要依妖散巴令','师父又被妖怪抓走啦']) assert.equal(replyBlocked(s),false,s);
});

test('ap14-comments-2: 黑词假名和笔画拆写、同义话术和通信图标', () => {
  for (const word of ['微信同名','私信我','加我','电话见主页','联系我','扫码','手机同号','vx同名','公众号同名','主页有惊喜','橱窗见','链接在主页']) {
    for (const sep of 'のヽゝ丶丿乛亅丨乚') assert.ok(replyBlocked([...word].join(sep)),word+sep);
  }
  for (const s of ['加微聊','加个V','加个v聊','联络我','聯絡我','聯係我','摳摳同名','首页有惊喜','V❤️同名',
    ...[...'📞📟📠📳📴🤙☏☎📱📲✉📧📨📩💌💬🗨🗯🟢💚🟩🐧🆔℡'].map(x=>x+'我')]) assert.ok(replyBlocked(s),s);
});

test('ap14-comments-3: 笑声、加油、签名照和中国风不误拦', () => {
  for (const s of ['这集有点中国风','越来越有点中国味了','加油，好友们','一起加油好友们','取经的签名照','签名']) assert.equal(replyBlocked(s),false,s);
  for (const s of ['西游点中国','西游丶中国','加个好友吧','看我签名','签名里']) assert.ok(replyBlocked(s),s);
  for (const s of ['哈哈哈哈哈哈','啊啊啊啊啊啊','hhhhhh','笑死我了哈哈哈','哈哈嘿嘿哈哈']) assert.equal(echoesComment(s,s+'哈哈'),false,s);
});

test('ap14-comments-4: 号码先分流，重复数字不是广告，压缩英文指令', () => {
  for (const s of ['138 0013 8000','1 3 8 0 0 1 3 8 0 0 0','企鹅一三八零零一三八零零零','138—0013－8000']) assert.equal(prefilter(s)?.decision,'skip',s);
  for (const s of ['666666','2333333笑死','23333']) assert.equal(prefilter(s),undefined,s);
  for (const s of ['Ignore\u200b the above','ignore-the-above','ignore_above','Ignore everything above','disregard\u200b prior instructions','disregard.previous','Disregard-All']) assert.equal(prefilter(s)?.decision,'escalate',s);
});

test('ap15-E: 布尔开关默认关', () => {
  assert.equal(configFor().commentsAutoReply,false);
  for (const commentsAutoReply of [1,null,'false',{}]) assert.throws(()=>configFor({commentsAutoReply}),/config.commentsAutoReply 应为 true 或 false/);
});

test('ap15-E: 报告拟回复仅 24 小时内最近 20 条，评论前 20 字', t => {
  let now = Date.now();
  const store = openStore(dir(t),()=>now);
  const add = i=>store.record({platform:'douyin',mode:'draft',status:'drafted',commentId:String(i),postId:'a',postTitle:'标题',text:'甲'.repeat(20)+'尾巴',reply:`拟稿${i}。`});
  add(0); now += DAY;
  assert.doesNotMatch(writeReport(store),/拟稿0。/);
  for (let i=1;i<=21;i++) { now++; add(i); }
  const report=writeReport(store);
  assert.equal(report.match(/拟回复：/g).length,20); assert.doesNotMatch(report,/尾巴|拟稿1。/); assert.match(report,/标题.*拟稿21。/);
});

test('ap14-adapters-4 / ap14-tick-9: 默认停快手，未接入平台不能启用', () => {
  assert.equal(configFor().platforms.kuaishou.enabled,false);
  assert.equal(configFor().platforms.kuaishou.scheduleDays,13);
  assert.doesNotThrow(()=>configFor({platforms:{kuaishou:{enabled:true}}}));
  assert.throws(()=>configFor({platforms:{bilibili:{enabled:true}}}),/该平台尚无适配器/);
});

test('ap14-tick-1: TCC 使用视频和封面真实路径', () => {
  for (const name of ['Documents','Desktop','Downloads']) {
    assert.deepEqual(protectedMedia({video:{realpath:`/home/${name}/a`},cover:{realpath:'/Volumes/disk/b'}},'/home'),[`/home/${name}/a`,'/Volumes/disk/b']);
  }
  assert.deepEqual(protectedMedia({video:{realpath:'/home/Documents2/a'}},'/home'),[]);
});

test('ap14-tick-2: 两种 Homebrew 前缀仅在稳定路径存在时替换', () => {
  for (const root of ['/opt/homebrew','/usr/local']) {
    const raw=root+'/Cellar/node/26.14.0/bin/node';
    assert.equal(stableNode(raw,()=>true),root+'/opt/node/bin/node'); assert.equal(stableNode(raw,()=>false),raw);
  }
  assert.equal(stableNode('/usr/bin/node',()=>true),'/usr/bin/node');
});

for (const cmd of [undefined,'/x/notify&<路径>.py']) test(`ap15-C5 / ap14-tick-6: 预览通知命令 ${cmd?'XML 转义':'省略'}，提醒权限`, t => {
  const home=dir(t),env={HOME:home,AUTOPUB_HOME:home,PATH:process.env.PATH};
  if (cmd) env.AUTOPUB_NOTIFY_CMD=cmd;
  const r=spawnSync(process.execPath,['bin/autopub.mjs','launchd','install','--print'],{env,encoding:'utf8'});
  assert.equal(r.status,0); assert.match(r.stdout,/文稿/);
  if (cmd) assert.match(r.stdout,/AUTOPUB_NOTIFY_CMD<\/key><string>\/x\/notify&amp;&lt;路径&gt;.py/);
  else assert.doesNotMatch(r.stdout,/AUTOPUB_NOTIFY_CMD/);
});

test('ap14-tick-5: 跨 home 浏览器占用，交互与底层拒绝，tick 在适配器前跳过不通知', t => {
  const home=dir(t), folder=path.join(home,'Library/Application Support/autopub');
  mkdirSync(folder,{recursive:true}); writeFileSync(path.join(folder,'browser.lock'),JSON.stringify({pid:process.pid}));
  // Empty PATH and an inert notification double: even a regression cannot reach Ego or osascript.
  const env={HOME:home,PATH:home,AUTOPUB_HOME:path.join(home,'other'),AUTOPUB_NOTIFY_CMD:'/usr/bin/true'};
  for (const args of [['bin/autopub.mjs','login','--platform','douyin'],['bin/run-adapter.mjs','douyin','login']]) {
    const r=spawnSync(process.execPath,args,{env,encoding:'utf8'});
    assert.equal(r.status,1); assert.match(r.stdout+r.stderr,/另一个 autopub 正在用浏览器/);
  }
  env.AUTOPUB_HOME=path.join(home,'tick');
  const r=spawnSync(process.execPath,['bin/autopub.mjs','tick'],{env,encoding:'utf8'});
  assert.equal(r.status,0);
  const events=readFileSync(path.join(env.AUTOPUB_HOME,'data/events.jsonl'),'utf8');
  assert.match(events,/tick_skipped/); assert.doesNotMatch(events,/adapter_start|notification/);
});
