import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const source = name => readFileSync(new URL(`../adapters/${name}.js`, import.meta.url), 'utf8');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const noop = () => {};
const nickname = '示例账号';
const fields = { title:'测试标题', aiDeclared:true, desc:'', tags:[], visibility:'public', scheduleAt:null };

// Execute the entire prelude and adapter, including the real gate, catch and emit. Only this
// local fake page has simulated click controls; no browser, runner or environment grant.
async function simulatePublish(platform, { late = false, takeover = false, blocked = false, expired = false, account = nickname, sync = '不同时发布', city = false, dry = false, cleanupFails = false,
  failHome = false, timeout = false, resume = false, verifyUpload = false, copy = false, slowCleanup = false, slowGoto = false } = {}) {
  let uploads = 0, checks = 0, discarded = false, clicks = 0, handed = false, result, now = Date.now();
  const clock = class extends Date { static now() { return now; } };
  const trace = [];
  let leaves = 0;
  const page = {
    cdp:noop, goto(url,options) {
      if (!slowGoto || !uploads) return;
      trace.push('slow-goto'); now += Math.min(40000,options.timeout);
      if (options.timeout < 40000) throw Error('navigation timeout');
    }, url:()=>'https://example.invalid/', close:noop, fill:noop, hover:noop, waitForFunction:noop,
    screenshot({path}) { trace.push('upload:' + path.split('/').pop()); },
    keyboard:{press:noop,insertText:noop}, setInputFiles() { uploads++; if (late) now += 60000; if (timeout) now += 780000; },
    click(sel) { if (sel.includes('give-up-')) trace.push('give-up'); if (sel.includes('name="发布"')) clicks++; if (sel.includes('内容管理')) { discarded = true; if (cleanupFails) throw Error('清理失败'); } },
    evaluate(fn, arg) {
      const code = String(fn);
      if (code.includes('captcha')) {
        trace.push('upload:check');
        if (uploads && verifyUpload) return true;
        if (copy) return fn(arg);
        if (clicks && takeover) throw new Error('EGO_USER_CONTROL');
        return (blocked || clicks > 0) && (platform === 'tencent' ? '安全验证' : true);
      }
      if (code.includes("endsWith('/content/manage')") && timeout) return ++leaves > 1;
      if (code.includes('已跳转内容管理') && copy) return { message:'发布成功' };
      if (code.includes('avatar-wrapper') || code.includes('names.length === 1') || code.includes('.user-info .name-box') || code.includes('.user-nickname')) return nickname;
      if (slowCleanup && uploads) {
        if (String(arg).includes('accept*="video"')) now += 30000;
        if (String(arg).includes('填写作品标题')) return params.title;
        if (arg?.draftHint) return trace.includes('give-up') ? 'empty' : 'resume';
      }
      if (arg?.draftHint) return resume ? 'resume' : 'empty';
      if (arg?.visibilityLabels) return { ...fields, title:params.title, desc:params.desc, time:null, location:'', sync };
      if (arg?.visibleTo) return { ...fields, title:params.title };
      if (fn.name === 'listDrafts') return { names:[] };
      if (code.includes('请选择声明类型')) return '内容由AI生成';
      if (code.includes('post-list-header')) return [];
      if (code.includes('lines.shift')) return { ...fields, shortTitle:'正式短标题示例', epoch:null, location:'不显示位置' };
      if (arg === 'submit' && fn.name === 'positionState') { if (city) return null; clicks++; return true; }
      if (code.includes('position-display')) return '不显示位置';
      if (code.includes('matches[0].click')) clicks++;
      return true;
    },
  };
  const task = { pages:()=>[page], newPage:()=>({
    ...page,
    goto() { trace.push('fresh:goto'); if (failHome) throw Error('net::ERR_TIMED_OUT'); },
    evaluate(fn,arg) {
      if (String(fn).includes('captcha')) { trace.push('fresh:check'); return false; }
      if (arg?.home || String(fn).includes('.user-info .name-box') || String(fn).includes('.user-nickname')) { checks++; return account; }
      return page.evaluate(fn,arg);
    },
    screenshot() { trace.push('fresh:shot'); },
    close() { trace.push('fresh:close'); },
  }), finish:noop, handOff() { handed = true; } };
  const params = { ...fields, mode:'live', allowLive:true, expectedNickname:nickname, platform,
    platformExtra:{ shortTitle:'正式短标题示例' }, video:fileURLToPath(import.meta.url), limits:{ titleMax:30,tagsMax:5 }, notAfter:now+10000 };
  if (slowGoto) params.killAt = now + 900000;
  if (expired) params.notAfter = now - 1;
  if (copy) params.desc = '看完测试标题 请注意身份验证';
  if (failHome || (platform === 'tencent' && account !== nickname)) Object.assign(params,{action:'publish',shotDir:fileURLToPath(new URL('.', import.meta.url))});
  const doc = {querySelectorAll:()=>[],body:{get innerText() { return uploads ? '看完测试标题\u00a0请注\u200b意身\ufeff份验证' : ''; }}};
  if (dry) Object.assign(params,{mode:'dry-run',allowLive:false,title:'autopub-dryrun-1234567890'});
  const run = new AsyncFunction('P','SPACE_NAME','taskSpace','console','Date','setTimeout','document','location',source('_lib/prelude')+'\n'+source(`${platform}/publish`));
  await run(params,'offline',()=>task,{ log:s=>{ result=JSON.parse(s.slice('AUTOPUB_RESULT '.length)); } },clock,(cb,ms)=>{now+=ms;cb();},doc,{pathname:'/'});
  return { clicks, handed, result, uploads, checks, discarded, trace, leaves, now, killAt:params.killAt }; 
}

for (const platform of ['douyin','xiaohongshu','tencent']) {
  test(`live-gate-1 / adapters-form-2 / tencent-publish-4: ${platform} 点击后核验，真实 emit 明确 attempted`, async () => {
    const { clicks, handed, result } = await simulatePublish(platform);
    assert.equal(clicks,1,JSON.stringify(result));
    assert.equal(result.status,'needs_user');
    assert.equal(handed,true);
    assert.equal(result.attempted,true);
    assert.doesNotMatch(result.reason,/勿再点发表/);
    const early = await simulatePublish(platform,{blocked:true});
    assert.equal(early.result.status,'needs_user');
    assert.equal(early.result.attempted,false);
  });
  test(`schedule-time-1: ${platform} 上传过程中超出截止时间，点击数为零`, async () => {
    const { clicks, result } = await simulatePublish(platform,{late:true});
    assert.equal(clicks,0);
    assert.equal(result.attempted,false);
    assert.equal(result.status,'failed');
    assert.match(result.error,/定时迟到超过 30 分钟，未点击发布/);
  });
}
for (const platform of ['douyin','xiaohongshu','tencent']) test(`adapters-form-2: ${platform} 发布一次后用户接管`, async () => {
  const { clicks, result } = await simulatePublish(platform,{takeover:true});
  assert.equal(clicks,1);
  assert.equal(result.status,'needs_user');
  assert.equal(result.attempted,true);
});

for (const platform of ['douyin','xiaohongshu','tencent']) test(`ap12-schedule-1: ${platform} 进入编辑器已超时不上传`, async () => {
  const r = await simulatePublish(platform,{expired:true});
  assert.equal(r.uploads,0);
  assert.match(r.result.error,/迟到/);
});
for (const cleanupFails of [true,false]) test(`ap12-schedule-1: 抖音超时放弃本次草稿，清理失败=${cleanupFails}`, async () => {
  const r = await simulatePublish('douyin',{late:true,cleanupFails});
  assert.equal(r.clicks,0);
  assert.ok(r.discarded);
  assert.equal(r.result.draftLeft,cleanupFails);
});
test('ap12-adapters-2: 同时发布回读不符不提交', async () => {
  const r = await simulatePublish('douyin',{sync:'同时发布到'});
  assert.equal(r.clicks,0);
  assert.match(r.result.error,/回读不一致：sync/);
});
for (const dry of [true,false]) test(`ap12-adapters-4: 新首页账号不符，dry=${dry}`, async () => {
  const r = await simulatePublish('douyin',{dry,account:'另一账号'});
  assert.equal(r.checks,1);
  assert.equal(r.clicks,0);
  assert.equal(r.result.accountMismatch,true);
  assert.equal(r.discarded,false);
  assert.equal(r.result.draftLeft,true);
  assert.equal(r.result.filled.account,'mismatch');
  assert.doesNotMatch(JSON.stringify(r.result),/另一账号/);
});
test('ap12-adapters-4: dry-run 也检查并回读账号',async () => {
  const r = await simulatePublish('douyin',{dry:true});
  assert.equal(r.checks,1);
  assert.equal(r.result.filled.account,'ok');
  assert.equal(r.result.status,'dry_run_filled');
});
test('ap12-adapters-3: 发表一刻出现城市拒点',async () => {
  const r = await simulatePublish('tencent',{city:true});
  assert.equal(r.clicks,0);
  assert.equal(r.result.attempted,false);
  assert.match(r.result.error,/位置未清空/);
});

test('ap12-adapters-1-reopen: 标题嵌在核验简介，含不换行空格和零宽字符，仍能提交', async () => {
  const r = await simulatePublish('douyin',{copy:true});
  assert.equal(r.result.status,'submitted',JSON.stringify(r.result)); assert.equal(r.clicks,1);
});

test('ap13-adapters-1: 首页加载失败仍关新页，清理检查与截图只在上传页', async () => {
  const r = await simulatePublish('douyin',{failHome:true});
  assert.equal(r.result.draftLeft,false); assert.equal(r.clicks,0); assert.ok(r.discarded);
  const closed = r.trace.indexOf('fresh:close'); assert.ok(closed > 0);
  const after = r.trace.slice(closed+1);
  assert.ok(after.includes('upload:check')); assert.ok(after.every(x=>x.startsWith('upload:')));
  for (const name of ['failed','after-leave']) assert.ok(after.includes(`upload:douyin-publish-${name}.png`));
});

test('ap13-adapters-2: 总超时后清理仍能轮询等待跳转', async () => {
  const r = await simulatePublish('douyin',{timeout:true});
  assert.match(r.result.error,/总超时/); assert.equal(r.result.draftLeft,false);
  assert.ok(r.discarded && r.leaves > 1); assert.equal(r.clicks,0);
});

for (const dry of [false,true]) test(`ap13-adapters-3: 小红书另开页核对，换号不点发布 dry=${dry}`, async () => {
  const r = await simulatePublish('xiaohongshu',{dry,account:'换号'});
  assert.equal(r.checks,1); assert.equal(r.clicks,0); assert.equal(r.result.accountMismatch,true);
  assert.equal(r.result.filled.account,'mismatch'); assert.ok(r.trace.includes('fresh:close'));
  if (dry) {
    const ok = await simulatePublish('xiaohongshu',{dry});
    assert.equal(ok.result.status,'dry_run_filled'); assert.equal(ok.result.filled.account,'ok');
  }
});

test('ap13-schedule-1: 续编拒绝上传，上传后核验明确留下本次草稿', async () => {
  const old = await simulatePublish('douyin',{resume:true});
  assert.equal(old.uploads,0); assert.equal(old.result.draftBlocked,true); assert.equal(old.discarded,false);
  const blocked = await simulatePublish('douyin',{verifyUpload:true});
  assert.equal(blocked.result.status,'needs_user'); assert.equal(blocked.result.draftLeft,true);
  assert.ok(blocked.handed); assert.equal(blocked.discarded,false);
});

async function coverFixture(platform, document, onUpload, click, step) {
  const defs = source(`${platform}/publish`).split('\nlet result')[0];
  const page = { evaluate:(fn,arg)=>fn(arg), setInputFiles:onUpload, click };
  let now = Date.now();
  const clock = class extends Date { static now() { return now; } };
  const run = new AsyncFunction('document','location','Date','taskSpace','SPACE_NAME','sleep','P','MutationObserver',
    `${defs}\nawait ${platform === 'douyin' ? 'setCover' : 'cover'}(); return savedCover;`);
  return run(document,{pathname:'/'},clock,()=>({pages:()=>[page]}),'offline',ms=>{now+=ms;step();},
    {mode:'dry-run',cover:'/fake/cover.jpg'},class {
      constructor(cb) { this.cb = cb; }
      observe(el) { el.mutated = this.cb; }
      disconnect() {}
    });
}

for (const mode of ['上传中提示','预览加载完成','无关图片加载']) test(`adapters-form-1-reopen: 未识别的单图编辑器不点完成：${mode}`, async () => {
  let tick = 0, open = false, uploaded = false, clickedAt = -1;
  const label = (text, src) => ({ innerText:text,offsetWidth:100,querySelectorAll:()=>[{src,offsetWidth:90,offsetHeight:120}] });
  const modal = {
    addEventListener(name, fn) { if (name === 'load') this.load = fn; },
    removeEventListener:noop,
    get innerText() { return '竖封面预览\n完成' + (mode === '上传中提示' && tick === 1 ? '上传中' : ''); },
    querySelectorAll(s) {
      if (s.startsWith('button')) return [{innerText:'完成',offsetWidth:100,getAttribute:()=>null}];
      if (s.startsWith('span')) return [label('竖封面预览（3:4）',tick>=3?'new':'old')];
      return [];
    },
  };
  const input = { closest:()=>modal };
  const doc = { body:{innerText:''},querySelector:s=>s.includes('input')?input:open?modal:null,
    querySelectorAll:s=>s.startsWith('span')?[label('竖封面3:4',clickedAt<0?'old':'saved')]:s.includes('upload-hidden')?[input]:[] };
  const img = { tagName:'IMG', src:mode === '预览加载完成' ? 'new' : 'suggestion', naturalWidth:0 };
  const promise = coverFixture('douyin',doc,()=>{uploaded=true;},sel=>{
    if (sel.includes('选择封面')) open=true;
    else { clickedAt=tick; open=false; }
  },()=>{
    if (!uploaded) return;
    tick++;
    if (tick === 3) modal.mutated([{target:img, attributeName:'src', addedNodes:[]}]);
    if (tick === 5) { img.naturalWidth = 720; modal.load({target:img}); }
  });
  await assert.rejects(promise,/未识别的封面编辑器，未点完成/);
  assert.equal(clickedAt,-1);
  assert.equal(uploaded,false);
});

// The canvas editor has eight fixed 3:4 background cards, two hidden source
// images and 160px video frames. Its 完成 button is enabled even before input.
for (const mode of ['loaded','one-old','decode-error','slider','disabled','横封面引导延迟出现','引导未出现但页面有暂不设置','弹窗和页面都有暂不设置','其他弹窗有暂不设置']) {
  test(`adapters-form-1: 抖音实站裁剪源图 1280→720，无忙碌文字，${mode}`, async () => {
    let tick = 0, open = false, clickedAt = -1, decodes = 0;
    const image = (id, width) => ({src:`data:image/jpeg;base64,${id}`, naturalWidth:width,
      naturalHeight:width===720?960:720, offsetWidth:0, complete:true, async decode() {
        decodes++;
        if (mode==='decode-error') throw Error('not decoded');
      }});
    const old = image('original',1280), custom = image('custom',720), frame = image('frame',160);
    const grid = Array.from({length:8},(_,i)=>({className:'profileCover-WRX3lM',offsetWidth:63,offsetHeight:84,
      style:{backgroundImage:`url("https://example.invalid/fixed/${i}")`}}));
    const modal = {
      innerText:'设置竖封面\n竖封面预览（3:4）\n完成\n设置横封面',addEventListener:noop,removeEventListener:noop,
      querySelectorAll(s) {
        if (s.startsWith('[class^="profileCover-')) return grid;
        if (s==='img') return [tick>=2?custom:old,frame,{src:'https://example.invalid/ai',naturalWidth:720},
          tick>=3 && mode!=='one-old'?custom:old];
        if (s.startsWith('span')) return [{innerText:'竖封面预览（3:4）',offsetWidth:100,querySelectorAll:()=>grid}];
        if (s.startsWith('[class^="slider-preview-')) return mode==='slider'||tick<2?[{offsetWidth:36,offsetHeight:48}]:[];
        if (s.startsWith('[class^="bg-')) return tick>=2?[{offsetWidth:77,offsetHeight:48}]:[];
        if (s.startsWith('button')) return ['AI生成封面','完成','设置横封面'].map(innerText=>({innerText,offsetWidth:100,
          getAttribute:()=>mode==='disabled'?'true':null}));
        return [];
      },
    };
    const input = {closest:()=>modal};
    const hasGuide = ['横封面引导延迟出现','弹窗和页面都有暂不设置'].includes(mode);
    const outside = mode.includes('页面');
    const clicks = [];
    const visible = {offsetWidth:90,offsetHeight:32,checkVisibility:()=>true};
    const outsideButton = { ...visible, innerText:'暂不设置',click:()=>assert.fail('clicked outside dialog') };
    const dialog = { ...visible, querySelectorAll(selector) {
      if (selector.startsWith('h1')) return [{...visible,
        innerText:hasGuide?'设置横封面获得更多流量':'其他设置', matches:()=>true,
        closest:s=>s.startsWith('dialog')?dialog:null}];
      if (!selector.startsWith('button')) return [];
      return ['暂不设置','设置横封面','×'].map(innerText=>({...visible,innerText,
        closest:()=>dialog,matches:()=>false,click(){ clicks.push(innerText); open=false; }}));
    }};
    const doc = {body:{innerText:outside?'暂不设置':''},querySelector:s=>s.includes('input')?input:open?modal:null,
      querySelectorAll(s) {
        if (s.startsWith('dialog')) return tick>=6 && (hasGuide && open || mode==='其他弹窗有暂不设置') ? [dialog] : [];
        if (s.startsWith('button')) return outside?[outsideButton]:[];
        if (s.startsWith('span')) return [{innerText:'竖封面3:4',offsetWidth:90,querySelectorAll:()=>[
          {src:clickedAt<0 || open?'old':'saved',offsetWidth:90,offsetHeight:120}]}];
        return s.includes('upload-hidden')?[input]:[];
      }};
    const result = coverFixture('douyin',doc,noop,sel=>{
      if (sel.includes('选择封面')) open = true;
      else { assert.match(sel,/完成/); clickedAt=tick; open=hasGuide; }
    },()=>{tick++;});
    if (mode==='loaded' || hasGuide || outside || mode==='其他弹窗有暂不设置') {
      assert.equal(await result,'saved');
      assert.equal(clickedAt,4);
      assert.equal(decodes,2);
      assert.deepEqual(clicks,hasGuide?['暂不设置']:[]);
    } else {
      await assert.rejects(result,/封面处理/);
      assert.equal(clickedAt,-1);
    }
  });
}

for (const unchanged of [false,true]) test(`adapters-form-1: 视频号等延迟裁剪，不提前确认；主表单${unchanged?'未变化拒绝':'回读新图'}`, async () => {
  let tick = 0, uploaded = false;
  const clicks = [];
  const dialog = innerText => ({ innerText,offsetWidth:100,querySelector:noop,querySelectorAll() {
    return [{innerText:'确认',offsetWidth:0,closest:()=>this,click:()=>assert.fail('hidden button')},
      {innerText:'确认',offsetWidth:80,closest:()=>this,click:()=>clicks.push(innerText)}];
  } });
  const root = { querySelector(s) {
    if (s === '.vertical-cover-wrap') return {innerText:'3:4',click:noop};
    if (s.includes('vertical-img-wrap')) return {querySelector:()=>({src:!unchanged && clicks.includes('编辑个人主页卡片')?'new':'old'})};
    if (s.includes('input[type=file]')) return {};
    if (s.includes('finish-wrap')) return {querySelector:()=>({src:uploaded?'upload':'initial'})};
  }, querySelectorAll(s) {
    if (s !== '.weui-desktop-dialog' || clicks.includes('编辑个人主页卡片')) return [];
    return [dialog('编辑个人主页卡片'), ...((tick >= 2 && !clicks.length)?[dialog('裁剪封面图')]:[])];
  } };
  const doc = {body:{innerText:''},querySelectorAll:()=>[],querySelector:s=>s==='wujie-app'?{shadowRoot:root}:null};
  const promise = coverFixture('tencent',doc,()=>{uploaded=true;},noop,()=>{if(uploaded) tick++;});
  if (unchanged) await assert.rejects(promise,/自定义竖封面回读/);
  else assert.equal(await promise,'new');
  assert.deepEqual(clicks,['裁剪封面图','编辑个人主页卡片']);
  assert.ok(tick >= 8);
});

test('ap14-adapters-2: 抖音清理续编三次各 30s 不缩短原主预算', async () => {
  const r=await simulatePublish('douyin',{slowCleanup:true,sync:'同时发布到'});
  assert.equal(r.clicks,0); assert.ok(r.trace.includes('give-up'),JSON.stringify(r.result)); assert.equal(r.result.draftLeft,false);
});

test('ap14-adapters-5: 视频号首页昵称错误，关闭后在编辑页 guard 并截图', async () => {
  const r=await simulatePublish('tencent',{account:'错误账号'});
  assert.equal(r.result.accountMismatch,true); assert.equal(r.clicks,0);
  const i=r.trace.indexOf('fresh:close'); assert.ok(i>=0);
  assert.deepEqual(r.trace.slice(i+1),['upload:check','upload:tencent-publish-error.png']);
});

for (const [size,delay,expected,pos=0,flaky=false,scenario=''] of [[2000,200,'failed'],[2000,550,'failed'],[1200,300,'replied'],
  [1400,300,'failed',700],[1400,300,'failed',1300],[1400,50,'replied',700],[30,300,'replied',0,true],
  ...['HTTP 429','评论查询失败 8',"Unexpected token '<'",'评论分页不完整','signal timed out'].map(e=>[30,300,'replied',0,e,'ap13-comments-2-reopen-reopen']),
  [30,300,'replied',0,false,'ap13-comments-2-reopen-reopen 72h'],[600,300,'failed',450,false,'ap13-comments-2-reopen-reopen shift'],
  [30,300,'needs_user',0,false,'ap15-adapters-3 hover'],[30,300,'needs_user',0,false,'ap15-adapters-3 after']]) {
  test(`ap13-comments-2 / ap13-comments-2-reopen: ${size} 条每页延迟 ${delay}ms，目标 ${pos}，回读错误=${flaky} ${scenario}`, async () => {
    let now = Date.now(), pages = 0, sent = 0, value = '', failedOnce = false;
    const cursors=[];
    const clock = class extends Date { static now() { return now; } };
    const row = {id:'11',postId:'9',author:'读者',uid:'2',body:'打卡',created:now/1000,replies:[]};
    let verified=false;
    if (scenario.endsWith('72h')) row.created -= 72*3600-3;
    const document={body:{get innerText(){return verified?'安全验证':'';}},querySelectorAll:()=>[]};
    const page = {
      cdp:noop, goto:noop, url:noop, click:noop, waitForFunction:noop,
      // End the pre-send check just inside 120 s; the reply needs a fresh readback budget.
      hover() { if (size === 1200) now += 81000; if(scenario.endsWith('hover')) verified=true; },
      keyboard:{insertText(text) { value=text; }},
      evaluate(fn,arg) {
        if (fn.name==='locateRow') return {found:true,titleSeen:true,rows:1,authorHits:1,bodyHits:1};
        if (arg?.works) return {rows:[{id:'9',owner:'1',title:'作品'}]};
        if (arg?.works === false) {
          pages++; now += delay;
          const offset = Number(arg.cursor);
          cursors.push(offset);
          if (sent && flaky && !failedOnce) { failedOnce=true; throw Error(flaky===true?'评论查询 HTTP 502':flaky); }
          const rows = Array.from({length:10},(_,i)=>i+offset === pos + (value && scenario.endsWith('shift') ? 260 : 0) ? row : {...row,id:String(100+i+offset),body:String(i+offset)});
          return {rows,more:offset+10<size+(value && scenario.endsWith('shift') ? 260 : 0),cursor:String(offset+10)};
        }
        if (arg?.editor && arg.text && verified) return fn(arg);
        if (String(fn).includes('captcha') && !arg?.text) return verified;
        if (String(fn).includes('names.length === 1')) return nickname;
        if (typeof arg === 'string' && arg.includes('contenteditable')) return value;
        if (arg?.editor && arg.text) {
          sent++; if(scenario.endsWith('after')) verified=true; row.replies.push({uid:'1',text:value});
        }
        return true;
      },
    };
    const task = {pages:()=>[page],finish:noop,handOff:noop};
    let result;
    const run = new AsyncFunction('P','SPACE_NAME','taskSpace','console','Date','setTimeout','document','location',source('_lib/prelude')+'\n'+source('douyin/reply'));
    await run({mode:'live',allowLive:true,expectedNickname:nickname,postId:'9',commentId:'11',text:'谢谢'},'offline',()=>task,
      {log:s=>{result=JSON.parse(s.slice('AUTOPUB_RESULT '.length));}},clock,(cb,ms)=>{now+=ms;cb();},document,{pathname:'/'});
    assert.equal(result.status,expected, JSON.stringify(result));
    if(expected==='needs_user') {
      assert.equal(result.attempted,scenario.endsWith('after')); assert.equal(sent,Number(result.attempted));
      if(sent) assert.match(result.reason,/勿再点发送/);
    } else if (expected === 'failed') {
      assert.equal(result.error,scenario.endsWith('shift')?'目标评论位置变化，未发送':pos?'目标评论太靠后，未发送':'评论过多，未发送'); assert.equal(sent,0); assert.ok(pages<=150);
      if (delay>500) assert.ok(pages<120);
    } else {
      assert.equal(sent,1);
      if (pos) assert.deepEqual(cursors.slice(size/10),[670,680,690,700,670,680,690,700]);
      else assert.equal(pages,size/10+2+Number(!!flaky));
    }
  });
}

async function commentFixture({ duplicate, props, age = 0, multiline = false, scroll=false, missing=false, verify=false, stuck=false, spaced=false, depth=0 }) {
  const clicks = [];
  const row = {id:'11',postId:'9',author:'读者',uid:'2',body:'打卡',created:Date.now()/1000,replies:[]};
  const parentElement = { ...props, scrollHeight:500,clientHeight:100,scrollTop:0,querySelector:()=>({innerText:row.author.trim()}),
    querySelectorAll:()=>[{innerText:'回复',click:()=>clicks.push('回复')}] };
  if (multiline) row.body = '第一行\r\n第二行';
  if (scroll) row.author=' 读者 ';
  let scrolls=0;
  if (depth) Object.defineProperty(parentElement,'scrollTop',{get:()=>scrolls,set(value){assert.equal(value,parentElement.scrollHeight);scrolls++;}});
  const text = {parentElement,cloneNode() {
    let br = '';
    return {
      get textContent() { if (scroll) return '第一行\u200b第二行'; return multiline ? `第一行${br}第二行` : row.body; },
      querySelectorAll: s => multiline && s==='br' ? [{replaceWith(value) { br=value; }}] : [],
    };
  }};
  const document = {body:{get innerText(){return '选择作品 测试作品'+(verify && value?'安全验证':'');}},querySelectorAll(s) {
    if (s.startsWith('button')) return [{getAttribute:()=> '选择作品 测试作品',getClientRects:()=>[{}],click:noop}];
    return s.includes('comment-content') && !missing && (!scroll || parentElement.scrollTop >= (depth || 1)) ? [text] : [];
  }};
  let value = '', handed=false;
  document.querySelector=()=>parentElement;
  const page = {click(sel) { clicks.push(sel); if (sel === 'text="取消"') value = null; },
    keyboard:{insertText(s) { value = s; }}, fill(sel,s) { if (!stuck) value = s; }, evaluate(fn,arg) {
    if (arg?.editor) return value === '';
    if (typeof arg === 'string' && arg.includes('contenteditable')) return value;
    if (arg?.works) return {rows:[{id:'9',owner:'1',title:scroll?' 测试\n作品 ':'测试作品'}]};
    if (depth && arg?.works===false) { const i=Number(arg.cursor); return {rows:[i===depth?row:{...row,id:'x'+i,body:'其他'+i}],more:i<depth,cursor:String(i+1)}; }
    if (arg?.works === false) return arg.cursor === '0' ? {rows:[row],more:duplicate,cursor:'10'} : {rows:[{...row,id:'12',body:spaced?'打 \n卡':row.body,created:row.created-age*3600}],more:false};
    return fn(arg);
  }};
  const task = {pages:()=>[page],finish:noop,handOff(){handed=true;}};
  let result;
  let now = Date.now();
  const clock = class extends Date { static now() { return now; } };
  const run = new AsyncFunction('P','SPACE_NAME','taskSpace','document','location','console','Date','setTimeout','getComputedStyle',source('_lib/prelude')+'\n'+source('douyin/reply'));
  Object.assign(page,{goto:noop,url:noop});
  await run({mode:'dry-run',postId:'9',commentId:'11',text:'谢谢'},'offline',()=>task,document,{pathname:'/'},
    {log:s=>{result=JSON.parse(s.slice('AUTOPUB_RESULT '.length));}},clock,(cb,ms)=>{now+=ms;cb();},()=>({overflowY:'auto'}));
  return {result, clicks, value, handed};
}
const props={__reactProps$test:{levelOneCid:'11',id:'11'}};
test('ap15-adapters-2: 第 51 页懒加载，滚动超过 15 秒仍按 cid 预填',async()=>{
  const r=await commentFixture({props,depth:50,scroll:true,multiline:true}); assert.equal(r.result.status,'dry_run_filled',JSON.stringify(r.result)); assert.equal(r.result.diagnostics.scrolls,50);
});
test('ap15-adapters-6: 接口正文只差内部空白也不打开回复框',async()=>{
  const r=await commentFixture({props,duplicate:true,spaced:true}); assert.match(r.result.error,/同名同文/); assert.deepEqual(r.clicks,[]);
});
test('ap15-adapters-4: 临近硬截止时每次导航 40 秒，先返回清理结果',async()=>{
  const r=await simulatePublish('douyin',{timeout:true,slowGoto:true,slowCleanup:true});
  assert.ok(r.trace.includes('slow-goto')); assert.ok(r.now<r.killAt); assert.equal(typeof r.result.draftLeft,'boolean'); assert.equal(r.result.attempted,false);
});
test('ap14-adapters-1: 滚动后匹配块元素多行、零宽、标题空格及昵称空白', async()=>{
  const r=await commentFixture({props,scroll:true,multiline:true});
  assert.equal(r.result.status,'dry_run_filled',JSON.stringify(r.result));
  assert.deepEqual(r.result.diagnostics,{titleSeen:true,rows:1,authorHits:1,bodyHits:1,scrolls:1});
  assert.equal(r.value,null);
});
test('ap14-adapters-1: 超时带诊断，不点发送',async()=>{
  const r=await commentFixture({props,missing:true});
  assert.match(r.result.error,/目标评论.*titleSeen.*rows.*authorHits.*bodyHits.*scrolls/); assert.deepEqual(r.clicks,['loc=role:button[name="选择作品"]']);
});
for (const stuck of [false,true]) test(`ap14-adapters-3: 抖音交接前清空回读，失败警告 ${stuck}`,async()=>{
  const r=await commentFixture({props,verify:true,stuck});
  assert.ok(r.handed); assert.equal(r.result.attempted,false); assert.equal(r.value,stuck?'谢谢':'');
  assert.equal(r.result.reason.includes('勿点发送'),stuck);
});
for(const scenario of ['重新加载','昵称变化','按钮不唯一','回执丢失']) test(`ap15-adapters-5: 视频号发送回调 ${scenario}`,async()=>{
  let result;
  const feed={objectId:'p',exportId:'e',commentList:[{commentId:'c',isAuthor:0,replyList:[]}]};
  const row={offsetWidth:1,contains:()=>false,getAttribute:()=> 'c',querySelectorAll:s=>s.startsWith('textarea')?[{offsetWidth:1,value:'谢谢'}]:[]};
  const list={__vue__:{},querySelectorAll:()=>[row]};
  const vm={loading:scenario==='重新加载',$parent:{commentFeeds:[feed],$parent:{$parent:{currentExportId:'e'}}}};
  const shadow={querySelector(s){
    if(s==='.feeds-container') return {__vue__:vm,querySelectorAll:()=>[{classList:{contains:()=>true}}]};
    if(s.includes('scroll-list')) return list;
    if(s==='.user-nickname') return {innerText:scenario==='昵称变化'?'另一个':nickname};
  },querySelectorAll:()=>[]};
  const doc={body:{innerText:''},querySelector:s=>s==='wujie-app'?{shadowRoot:shadow}:null,querySelectorAll:()=>[]};
  const page={goto:noop,url:noop,keyboard:{insertText:noop},evaluate(fn,arg){
    if(arg.step==='account') return nickname;
    if(arg.step!=='send') return true;
    if(scenario==='回执丢失') throw Error('transport');
    return fn(arg);
  }};
  const run=new AsyncFunction('P','SPACE_NAME','taskSpace','console','setTimeout','document','location',source('_lib/prelude')+'\n'+source('tencent/reply'));
  await run({mode:'live',allowLive:true,expectedNickname:nickname,postId:'p',commentId:'c',text:'谢谢'},'offline',()=>({pages:()=>[page],finish:noop}),
    {log:s=>{result=JSON.parse(s.slice('AUTOPUB_RESULT '.length));}},cb=>cb(),doc,{pathname:'/'});
  assert.equal(result.attempted,scenario==='回执丢失'); assert.equal(result.status,result.attempted?'unknown':'failed');
  assert.equal(!!result.accountMismatch,scenario==='昵称变化');
});
test('ap14-adapters-3: 视频号交接前全选删除、回读再取消',async()=>{
  const steps=[]; let value='',result;
  const page={goto:noop,url:noop,keyboard:{insertText(s){value=s;},press(key){steps.push(key);value='';}},
    evaluate(fn,{step}){steps.push(step); return step==='filled'?{reason:'安全验证'}:step==='empty'?!value:true;}};
  const task={pages:()=>[page],handOff(){steps.push('handOff');}};
  const run=new AsyncFunction('P','SPACE_NAME','taskSpace','console','setTimeout',source('_lib/prelude')+'\n'+source('tencent/reply'));
  await run({mode:'dry-run',postId:'p',commentId:'c',text:'谢谢'},'offline',()=>task,{log:s=>{result=JSON.parse(s.slice('AUTOPUB_RESULT '.length));}},cb=>cb());
  assert.deepEqual(steps,['open','focus','filled','clear','Backspace','empty','cancel','handOff']);
  assert.equal(result.attempted,false); assert.equal(value,'');
});
test('ap13-comments-2: 多行正文 br 与 API 换行一致，仍校验 cid，预填后清空退出', async () => {
  const r = await commentFixture({multiline:true,props:{__reactProps$test:{levelOneCid:'11',id:'11'}}});
  assert.equal(r.result.status,'dry_run_filled',JSON.stringify(r.result));
  assert.ok(r.clicks.includes('回复')); assert.equal(r.clicks.at(-1),'text="取消"'); assert.equal(r.value,null);
});
test('ap12-comments-4: 超过 72 小时的重复评论仍禁止回复', async () => {
  const {result,clicks} = await commentFixture({duplicate:true,age:120});
  assert.match(result.error,/同名同文/);
  assert.deepEqual(clicks,[]);
});
test('ap12-comments-4: 缺失 cid、父级相同但行 id 不符均不点', async () => {
  for (const props of [{},{__reactProps$test:{levelOneCid:'11',id:'12'}}]) {
    const {result,clicks} = await commentFixture({props});
    assert.match(result.error,/cid/);
    assert.ok(!clicks.includes('回复'));
  }
});
test('comments-reply-5: 抖音命中首页仍翻下一页，同名同文不点任何按钮', async () => {
  const {result,clicks} = await commentFixture({duplicate:true});
  assert.equal(result.status,'failed');
  assert.match(result.error,/同名同文评论/);
  assert.deepEqual(clicks,[]);
});
test('comments-reply-5: 抖音行 React props 或 fiber cid 错位不点回复', async () => {
  for (const props of [{__reactProps$test:{comment:{cid:'12'}}},{__reactFiber$test:{return:{memoizedProps:{cid:'12'}}}}]) {
    const {result,clicks} = await commentFixture({props});
    assert.equal(result.status,'failed');
    assert.match(result.error,/cid 不一致/);
    assert.equal(clicks.includes('回复'),false);
  }
});
