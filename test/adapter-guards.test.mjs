import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseSchedule } from '../src/time.mjs';

// Evaluate the adapter's actual page callbacks against a small, offline Wujie DOM.
// No Ego instance, gate grant, browser network, or send control is available here.
const source = path => readFileSync(new URL(`../adapters/${path}.js`, import.meta.url), 'utf8');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const helpers = new AsyncFunction('P', source('_lib/prelude') + '\nreturn { resolveBilibiliTid, requireNickname, checkNickname, assertLiveAllowed };');
const epoch = Date.parse('2027-03-14T09:00:00Z');
function pageFixture(rows, { me = '本人', noMore = true } = {}) {
  let now = epoch;
  const feed = { objectId:'post', exportId:1, desc:{description:'视频'}, commentList:rows };
  const detail = { currentExportId:1 };
  const container = {
    __vue__: { noMore:true, $parent:{commentFeeds:[feed], $parent:{$parent:detail}} },
    querySelectorAll: () => [{ classList: { contains: () => true } }],
  };
  const list = { __vue__:{ noMore }, scrollHeight:123, scrollTop:0, innerText:'暂无评论' };
  const root = {
    querySelectorAll: () => [],
    querySelector: s => ({ '.feeds-container':container, '.feed-comment__wrp .scroll-list__wrp':list,
      '.user-nickname': me ? {innerText:me} : null })[s],
  };
  const document = { body:{innerText:''}, querySelectorAll:()=>[], querySelector:s=>s==='wujie-app' ? {shadowRoot:root} : null };
  const page = { evaluate:(fn,arg)=>fn(arg) };
  const task = { pages:()=>[page] };
  const clock = class extends Date { static now() { return now; } };
  async function load(action, names, params = {}) {
    const defs = source(`tencent/${action}`).split('\nlet result;')[0];
    const fn = new AsyncFunction('document','location','Date','taskSpace','SPACE_NAME','gotoSafe','sleep','P',
      `${defs}\nreturn { ${names} };`);
    return fn(document,{pathname:'/platform/interaction/comment'},clock,()=>task,'test',()=>{},ms=>{ now+=ms; },
      { mode:'dry-run', postId:'post', commentId:'1', text:'你好', sinceHours:1, ...params });
  }
  return { load, list, root, elapsed:()=>now-epoch };
}
const row = (i, patch = {}) => ({ commentId:String(i), nickname:'路人', content:'有趣', createTime:epoch/1000 - i, ...patch });

test('copy-contract-1: type_list 按唯一精确中文名找 tid，缺省、模糊匹配、重名均拒绝', async () => {
  const {resolveBilibiliTid: tid} = await helpers({});
  const list = [{id:1,name:'小剧场'},{id:'2',name:'鬼畜'}];
  assert.equal(tid(list,{category:'鬼畜',tid:1}),2);
  assert.equal(tid(list,{tid:1}),1);
  for (const extra of [{}, {category:'剧场'}, {category:' 鬼畜'}, {tid:0}]) assert.throws(()=>tid(list,extra));
  assert.throws(()=>tid([...list,list[1]],{category:'鬼畜'}), /不唯一/);
});

test('tencent-publish-2: 三端均拒绝空期望昵称和页面不符，并在上传和提交前核对', async () => {
  const params = { mode:'live' }; // no permission, pure nickname predicates only
  const guard = await helpers(params);
  assert.throws(guard.assertLiveAllowed, /refused/);
  assert.throws(guard.requireNickname, /expectedNickname/);
  params.expectedNickname = '本人';
  for (const actual of [null, '别的账号', undefined]) assert.throws(()=>guard.checkNickname(actual), /昵称/);
  guard.checkNickname('本人');
  for (const p of ['douyin','tencent','xiaohongshu']) assert.match(source(`${p}/publish`), /async function run\(\) \{\s*assertLiveAllowed\(\);\s*requireNickname\(\);/);
  assert.match(source('tencent/publish'), /await verifyAccount\(page\)[^]*entry\.click\(\)[^]*await verifyAccount\(accountPage\)[^]*attempted = true/);
  assert.match(source('douyin/publish'), /await checkDouyinNickname\(page\)[^]*setInputFiles\(videoInput[^]*await verifyFreshAccount\(\)[^]*attempted = true/);
  assert.match(source('xiaohongshu/publish'), /await verifyAccount\(\)[^]*setInputFiles\('input.upload-input'[^]*await verifyAccount\(\)[^]*attempted = true/);
});

test('tencent-reply-1: reply 使用页面昵称和配置，无昵称默认值', async () => {
  for (const p of ['douyin','tencent','xiaohongshu']) {
    const body = source(`${p}/reply`);
    assert.match(body,/requireNickname\(\)/);
    assert.doesNotMatch(body,/expectedNickname\s*(?:\|\||\?\?)/);
  }
  assert.match(source('tencent/reply'), /account = await wait\('account'\);\s*checkNickname\(account\)/);
  const {inspect} = await pageFixture([],{me:'新账号'}).load('reply','inspect');
  assert.equal(await inspect('account'),'新账号');
});

test('tencent-schedule-1: 拒绝洛杉矶回拨的两次 01:30，正常时刻放行', async t => {
  const old = process.env.TZ;
  process.env.TZ = 'America/Los_Angeles';
  t.after(()=>{ if (old === undefined) delete process.env.TZ; else process.env.TZ = old; });
  const {checkPickerTime} = await pageFixture([]).load('publish','checkPickerTime');
  for (const hour of [16,17]) assert.throws(()=>checkPickerTime(parseSchedule(`2027-11-07 ${hour}:30`)), /夏令时/);
  for (const time of ['2027-11-07 18:30','2027-03-14 18:00','2028-01-01 00:00']) checkPickerTime(parseSchedule(time));
});

test('tencent-publish-1: 表单预填城市时只选择唯一的不显示位置', async () => {
  const f = pageFixture([]);
  let opened = false;
  const display = {offsetWidth:100, innerText:'深圳市', querySelector:()=>({})};
  f.root.querySelector = sel => sel.endsWith('.position-display') ? display : {click:()=>{opened=true;}};
  f.root.querySelectorAll = sel => sel.endsWith('.option-item') && opened ? [
    {offsetWidth:20,innerText:'深圳市',click:()=>assert.fail('should never select a city')},
    {offsetWidth:20,innerText:'不显示位置',click:()=>{display.innerText='不显示位置';}},
  ] : [];
  const {setLocation} = await f.load('publish','setLocation');
  await setLocation();
  assert.equal(display.innerText,'不显示位置');
});

test('tencent-comments-1: 未知回复状态、未知归属、本人评论及已有本人回复均不可回', async () => {
  const rows = [row(1),row(2,{isSelf:false,replyList:[{}]}),row(3,{isSelf:true,replyList:[]}),
    row(4,{replyList:[{nickname:'本人'}]}),row(5,{replyList:[]}),row(6,{nickname:'本人',replied:false})];
  const {run} = await pageFixture(rows).load('comments','run');
  const result = await run();
  assert.deepEqual(result.comments.map(c=>c.replyable), [false,false,false,false,true,false]);
  assert.equal(result.comments[3].replied,true);
  const unknown = await pageFixture([row(1,{replyList:[]})],{me:null}).load('comments','run');
  assert.equal((await unknown.run()).comments[0].replyable,false);
});

test('tencent-comments-1: 回复前再拒未知字段，confirm 支持本人昵称+精确正文', async () => {
  const rows = [row(1)];
  const {inspect} = await pageFixture(rows).load('reply','inspect');
  await assert.rejects(inspect('open'), /归属不明/);
  rows[0].replyList = [{nickname:'路人',content:'你好'}];
  assert.equal(await inspect('confirm'),false);
  rows[0].replyList = [{nickname:'本人',content:'你好'}];
  assert.equal(await inspect('confirm'),true);
});

test('comment-tencent-2: 倒序列表碰到 sinceHours 窗外行不再触发滚动', async () => {
  const f = pageFixture([row(1),row(2,{createTime:epoch/1000-3601})],{noMore:false});
  const {run} = await f.load('comments','run');
  const result = await run();
  assert.equal(result.partial,false);
  assert.equal(f.list.scrollTop,0);
  assert.deepEqual(result.comments.map(c=>c.commentId),['1']);
});

test('tencent-comments-2: 单作品后续翻页超时保留首批、标 partial，空超时不报成功', async () => {
  const f = pageFixture([row(1)],{noMore:false});
  const {run} = await f.load('comments','run');
  const result = await run();
  assert.equal(result.ok,true);
  assert.equal(result.partial,true);
  assert.deepEqual(result.comments.map(c=>c.commentId),['1']);
  assert.ok(f.elapsed() >= 30000 && f.elapsed() < 31000);
  const empty = await pageFixture([],{noMore:false}).load('comments','run');
  await assert.rejects(empty.run(), /超时/);
});
