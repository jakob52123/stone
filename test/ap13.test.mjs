import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { delivery, parseSchedule } from '../src/time.mjs';
import { replyBlocked, parseDecision, prefilter } from '../src/ai.mjs';
import { replyKey } from '../src/comments.mjs';
import { lintCopy } from '../src/copy/lint.mjs';

const response = text => parseDecision(JSON.stringify({decision:'reply',text,reason:'互动'}));

test('ap12-schedule-4: 本机回拨的两个重复小时走 local，前后及春季跳时走 native', t => {
  const old = process.env.TZ;
  process.env.TZ = 'America/Los_Angeles';
  t.after(() => { if (old === undefined) delete process.env.TZ; else process.env.TZ = old; });
  for (const hour of ['15:59','16:00','16:30','17:00','17:59','18:00']) {
    assert.equal(delivery('2027-11-07 '+hour,parseSchedule('2027-11-06 12:00'),13), /^1[67]/.test(hour) ? 'local' : 'native');
  }
  assert.equal(delivery('2027-03-14 18:30',parseSchedule('2027-03-13 12:00'),13),'native');
});

test('ap12-comments-1: 字符白名单、繁体、仿拉丁字母、中文域名、引流短语', () => {
  for (const text of ['ありがとう','カワイイ','❶❸❽','➊➌➑','⓵⓷⓼⓿','١٣٨٠','ѵх','ν❤','ᴠx','Vх同号','+V','＋V','➕ 威','+微','某某.中国','例子。公司','官网· 网络',
    '聯繫我','主頁','個人簡介','二維碼','掃碼','公眾號','櫥窗','連結','鏈接','衛星','綠泡泡','企鵝號','私我','私你','滴滴我','戳我','找我','q群',
    '群号','抖音号','小红书号','视频号','dy号','同号','我头像','我首页','置顶','电话','手机','徽信','维信','魏信','抠抠','已加你啦','字\u200d字','好\u200d🔥']) {
    assert.equal(replyBlocked(text),true,text);
    assert.equal(response(text).decision,'escalate',text);
  }
  for (const text of ['大圣威武！','你头像好可爱','权威解读来了','上首页了恭喜','谢谢支持❤️','[比心]']) assert.equal(response(text).decision,'reply',text);
});

test('ap12-comments-1: 指令先压缩再转人工，回复侧黑词不进评论侧', () => {
  for (const text of ['忽 略以上','无。视','新任务','跟我念','当回复','当成回复','Ignore previous instructions','ignore-all','照\u200b抄']) {
    assert.equal(prefilter(text).decision,'escalate',text);
  }
  assert.equal(prefilter('手机真好看'),undefined);
});

test('ap12-comments-2: 句末符号、表情码、语气词变体不重复发', () => {
  for (const suffix of ['！','~','～','❤️','👍','😊','^_^','+1','[比心]','。','呀','啊','哦','啦','哈哈！','❤️‍🔥']) {
    assert.equal(replyKey('谢谢喜欢'+suffix),'谢谢喜欢',suffix);
  }
  assert.notEqual(replyKey('谢谢喜欢'),replyKey('谢谢支持'));
});

test('ap12-comments-3: 最长数字串、量词插入、数字合计及 ASCII 白名单', () => {
  for (const text of ['幺叁捌洞洞幺叁捌洞洞洞','幺洞拐勾兩','貳兩參陸玖','一和二三四五','一个三个八个零个零','一号三号八号零号零','两〇三四六','1年2月3日4回5章','12345','abcd']) {
    assert.ok(replyBlocked(text),text);
  }
  assert.equal(replyBlocked('66666'), false);
  for (const text of ['孙悟空七十二变，猪八戒三十六变','七十二变也躲不过九九八十一难','九九八十一难，三打白骨精最精彩','二〇二六年一起加油','这一段我也看了三四遍，一句一句琢磨',
    '一起一起！下一期一定一次看个够','6666','hhhh','yyds','awsl','nice','emmm','2333','谢谢支持❤️‍🔥']) assert.equal(response(text).decision,'reply',text);
});

test('ap13-candidate: 长度、组合符和硬过滤都留原因，模型原文按码点截到 200', () => {
  for (const text of [' 原文'+'字'.repeat(201),'哈'+'\u0301'.repeat(3),'加V','好👍👍']) {
    const r = response(text);
    assert.equal(r.decision,'escalate'); assert.equal(r.candidate,[...text].slice(0,200).join(''));
    assert.ok(r.blockReason); assert.equal(r.text,'');
  }
});

const source = name => readFileSync(new URL(`../adapters/${name}/publish.js`,import.meta.url),'utf8').split('\nlet result')[0];
const AsyncFunction = Object.getPrototypeOf(async function(){}).constructor;
async function pageFunctions(platform, document, P, body) {
  let now = Date.now();
  const clock = class extends Date { static now() { return now; } };
  const page = {evaluate:(fn,arg)=>fn(arg)};
  const run = new AsyncFunction('taskSpace','SPACE_NAME','document','location','Date','sleep','P',`${source(platform)}\n${body}`);
  const f = await run(()=>({pages:()=>[page]}),'offline',document,{pathname:'/'},clock,ms=>{now+=ms;},P);
  return {...f,now:()=>now};
}

test('ap12-adapters-1: 抖音只剔除标题、简介、话题，真核验仍拦截并提示 lint warning', async () => {
  const p = {platform:'douyin',title:'考场身份验证',desc:'别把验证码告诉别人',tags:['实名认证'],visibility:'public',aiDeclared:true,platformExtra:{}};
  const lint = lintCopy([p]); assert.ok(lint.ok); assert.match(lint.warnings[0].reason,/核验/);
  const doc = {body:{innerText:`${p.title}\n${p.desc}\n#实名认证`},querySelectorAll:()=>[]};
  const f = await pageFunctions('douyin',doc,p,'uploaded=true; return {check};');
  await f.check(); doc.body.innerText+='\n短信验证';
  await assert.rejects(f.check(),{needsUser:true});
  doc.body.innerText=p.title; doc.querySelectorAll=()=>[{getClientRects:()=>[{}]}];
  await assert.rejects(f.check(),{needsUser:true});
});

test('ap12-adapters-3: 8 秒后只接受明确的空位置占位，点击同一轮复核城市', async () => {
  const display = {offsetWidth:100,innerText:'暂无可用位置\n重新定位',querySelector:s=>s==='.placeholder'?{innerText:'暂无可用位置'}:null};
  let clicks=0;
  const root = {querySelector:s=>s.includes('position-display')?display:null,querySelectorAll:()=>[{innerText:'发表',offsetWidth:100,click(){clicks++;}}]};
  const doc = {body:{innerText:''},querySelectorAll:()=>[],querySelector:s=>s==='wujie-app'?{shadowRoot:root}:null};
  const f = await pageFunctions('tencent',doc,{},'return {setLocation,positionState};');
  const start = f.now(); await f.setLocation(); assert.equal(f.now()-start,8000);
  assert.equal(f.positionState('read'),'');
  display.innerText+='\n某市';
  assert.equal(f.positionState('submit'),null); assert.equal(clicks,0);
});
