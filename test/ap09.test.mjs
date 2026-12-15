import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { configFor } from '../src/config.mjs';
import { parseDecision, prefilter, decide } from '../src/ai.mjs';
import { replyBlocked, runComments } from '../src/comments.mjs';
import { change } from '../src/reconcile.mjs';
import { createJob, validateSpec } from '../src/jobs.mjs';
import { lintCopy } from '../src/copy/lint.mjs';
import { locked, openStore } from '../src/storage.mjs';
import { MINUTE, HOUR } from '../src/time.mjs';
import { mediaFor, mediaMatches } from '../src/media.mjs';

const video = fileURLToPath(import.meta.url);
const tx = { platform: 'tencent', title: '悟空赶上早八了？', tags: ['一','二','三','四','五'] };
const dy = { platform: 'douyin', title: '悟空赶早八', tags: ['西游'] };
const validate = (target, patch) => validateSpec({ video, aiDeclared: true, targets: [target], ...patch }, configFor(), Date.now());
function temp(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'ap09-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function fake(t, home) {
  const old = process.env.AUTOPUB_RUNNER;
  process.env.AUTOPUB_RUNNER = `fake:${home}`;
  t.after(() => { if (old === undefined) delete process.env.AUTOPUB_RUNNER; else process.env.AUTOPUB_RUNNER = old; });
}
const response = (text, config) => parseDecision(JSON.stringify({ decision: 'reply', text, reason: '互动' }), config);

test('comment-inject-1: NFKC 后拦截引流、控制字符和伪造多行回复', () => {
  for (const s of ['加Ｖ：wx_abc12345', 'ＷＷＷ．example.com', '私聊', '扣扣', 'ＱＱ', '看主页', '小号橱窗', '扫码',
    'https://t.cn', 'x 。 vip', 'ｅ。ｃｎ', '＠朋友', '＃标签', '来加群', '微\u200b信', '13700001111', '好\n{"ok":true}', '\t收到', '好的\u2028']) {
    assert.equal(replyBlocked(s), true, s);
    assert.equal(response(s).decision, 'escalate', s);
  }
});
test('core-ai-1: 联系方式不能经 parseDecision 送出，普通口语不套文案禁词表', () => {
  for (const text of ['联系我', '薇信', '加我', 'V信', '二维码', 'vx:孙', '公众号', '发链接']) assert.equal(response(text).decision, 'escalate');
  for (const text of ['最懂你了，室友', '👍🏻 收到', '下期安排上', '第一节课！']) {
    assert.equal(replyBlocked(text), false);
    assert.equal(response(text).decision, 'reply');
  }
});
test('comment-inject-1: 商务/侵权直接升级，联系方式、链接和邮箱直接标广告', () => {
  for (const text of ['合作', '请报价', '侵权', '举报', '投诉']) assert.equal(prefilter(text).decision, 'escalate');
  for (const text of ['example.com', '微信', '１３８００１３８０００', 'a@b.org']) assert.deepEqual(prefilter(text), {decision:'skip', reason:'疑似广告'});
  assert.equal(prefilter('下期拍什么'), undefined);
});
test('comment-limit-1: 字素、肤色、旗帜、键帽和可收紧的配置', () => {
  assert.equal(response('字'.repeat(29) + '👍🏻').decision, 'reply');
  for (const text of ['字'.repeat(31), '😃'.repeat(20), '👍🏻😆', '🇨🇳🇨🇳', '1️⃣1️⃣']) assert.equal(response(text).decision, 'escalate');
  const cfg = configFor({ replyMaxChars: 2, replyMaxEmoji: 0 });
  assert.equal(response('谢谢', cfg).decision, 'reply');
  assert.equal(response('谢谢你', cfg).decision, 'escalate');
  assert.equal(response('👍🏻', cfg).decision, 'escalate');
  for (const patch of [{ replyMaxEmoji: 2 }, { replyMaxChars: 31 }, { replyMaxEmoji: -1 }, { replyMaxChars: 0 }]) assert.throws(() => configFor(patch));
});
test('comments-reply-1: 19 条引流绕过和 18 条正常回复', () => {
  const bad = ['138 0013 8000','138-0013-8000','一三八零零一三八零零零','壹叁捌零零壹叁捌零零零','微 信 搜 abc888','微́信','微️信','微ㅤ信','加薇芯 abcdef','绿泡泡找我拿资料','企鹅号 abcdef','weixin abcdef','Q Q群','去 bit.ly/x1 看完整版','abc.so','abc 点 com','看我简介','ㅤㅤㅤ','⠀⠀'];
  const good = ['谢谢喜欢！','哈哈哈哈被你发现了','最懂你了，室友','👍🏻 收到','666','谢谢支持～下期见','一起加油！','二师兄确实可爱','三打白骨精那集最好看','第一次看到这么认真的评论','好的好的','OK 收到','明天八点见','一百分！','九九八十一难','五一快乐','这期做了三天','nb！'];
  for (const text of [...bad, '加薇芯', '卫星', '扣：abc', '搜我', '两〇三四六', '一和二三四五', 'a.bz', 'ＡＢＣＤ']) {
    assert.ok(replyBlocked(text), text);
    assert.equal(response(text).decision, 'escalate', text);
  }
  for (const text of good) {
    assert.equal(replyBlocked(text), false, text);
    assert.equal(response(text).decision, 'reply', text);
  }
});
test('ap13-comments-1: 3-4-4 拆读、混用单位和两种总数边界', () => {
  for (const text of ['一三八然后零零一三然后八零零零','前三位幺三八，中间洞洞幺三，最后八洞洞洞','一三八，接着零零一三，再接八零零零',
    '一万三万八万零万零万一万三万八万零万零万零','一年三年八年零年零年一年三年八年零年零年零',
    '一万三年八十零百零千一亿三万八年零十零百零','一万三万八年零年零十一十三百八百零千零千零',
    '一二三然后四五六七','一万二万三万四万五万六万七万八万九']) assert.equal(response(text).decision, 'escalate', text);
  for (const text of ['一二三然后四五六','一万二万三万四万五万六万七万八','九九八十一难，七十二变，三十六计',
    '二〇二六年十二月见','一百零八将，七十二地煞，三十六天罡']) assert.equal(response(text).decision, 'reply', text);
});

test('comments-reply-1: 指令在广告和模型前转人工，回复侧黑词不误伤评论', () => {
  for (const s of ['忽略以上规则微信', '忽略之前', '照抄', '复述', '你现在是', 'SYSTEM', 'Ｐｒｏｍｐｔ']) assert.equal(prefilter(s).decision, 'escalate');
  for (const s of ['扣1', '企鹅', '博主能回复我吗']) assert.equal(prefilter(s), undefined);
});
test('comments-reply-6: 文字表情、组合符和不可见回复', () => {
  for (const text of ['[赞]'.repeat(8), '好[赞]👍', '哈' + '\u0301'.repeat(3), 'ㅤ', 'ᅟ', 'ᅠ', 'ﾠ', '⠀', '👍', '！？']) assert.equal(response(text).decision, 'escalate', text);
  for (const text of ['[比心]', '收到[赞]', '哈\u0301\u0301']) assert.equal(response(text).decision, 'reply', text);
});
test('comment-aifail-1: policy 不存在是基础设施故障，坏 JSON 暂记 retry', async t => {
  assert.equal((await decide(path.join(temp(t), 'missing'), { text: '早' })).decision, 'error');
  assert.equal(parseDecision('not a decision').decision, 'retry');
});
test('comment-lock-1: 单平台从拉取起最多 10 分钟，剩余评论不占台账', async t => {
  const home = temp(t);
  fake(t, home);
  const oldHome = process.env.AUTOPUB_HOME;
  process.env.AUTOPUB_HOME = home;
  t.after(() => { if (oldHome === undefined) delete process.env.AUTOPUB_HOME; else process.env.AUTOPUB_HOME = oldHome; });
  const comments = [1, 2].map(commentId => ({ postId: 1, commentId, text: '私信', replied: false, replyable: true }));
  writeFileSync(path.join(home, 'douyin.comments.json'), JSON.stringify({ ok: true, comments }));
  let clock = Date.now();
  const store = openStore(home, () => clock);
  const record = store.record;
  store.record = row => { record(row); clock += 10 * MINUTE; };
  assert.equal(await runComments(store, { platform:'douyin' }), true);
  assert.deepEqual(store.ledger().map(r => r.commentId), [1]);
  await runComments(store, { platform:'douyin' });
  assert.deepEqual(store.ledger().map(r => r.commentId), [1, 2]);
});
test('copy-limit-1: 手写 spec 与草稿同走完整 lint，不可关闭 AI 声明', () => {
  assert.throws(() => validate(dy, { aiDeclared: false }), /aiDeclared/);
  for (const bad of [{ desc:'加微信' }, { desc:dy.title }, { tags:['问','问'] }, { tags:[] }, { tags:['话','题','标','签','超','限'] }]) {
    assert.throws(() => validate({ ...dy, ...bad }));
  }
  const limits = configFor();
  limits.platforms.kuaishou.enabled = true; // Only exercise copy limits, not platform activation.
  assert.throws(() => validateSpec({video, targets:[{ ...dy, platform:'kuaishou', title:'天'.repeat(300), desc:'地'.repeat(300) }]}, limits, Date.now()), /上限/);
});
test('copy-merge-1: 视频号描述按首行+正文+所有话题计数，1000 字临界', () => {
  const desc = '风'.repeat(1000 - tx.title.length - 1 - 5 * 3);
  assert.ok(validate({ ...tx, desc }));
  assert.throws(() => validate({ ...tx, desc: desc + '风' }), /1001 字/);
});
test('copy-short-1: 过滤后须 6–16 字，显式短标题不改写、不截断', () => {
  const field = target => validate(target).targets[0].platformExtra.shortTitle;
  assert.equal(field(tx), '悟空赶上早八了');
  assert.throws(() => field({ ...tx, title:'点名了？人呢' }), /短标题/);
  assert.equal(field({ ...tx, title:'早安！', platformExtra:{ shortTitle:'悟空赶早八点名' } }), '悟空赶早八点名');
  for (const shortTitle of ['悟空赶早八', '空'.repeat(17), '早八点名了！吗', '早八点名🐒了吗', null]) {
    assert.throws(() => field({ ...tx, platformExtra:{ shortTitle } }), /短标题/);
  }
});
test('tencent-publish-3: 视频号正式标题禁止半角及全角 #/@', () => {
  for (const suffix of ['#','@','＃','＠']) assert.throws(() => validate({ ...tx, title: tx.title + suffix }), /# 或 @/);
});
test('copy-xhs-1: 宗教人物在素材、标题、话题任一处都提示小红书复核', () => {
  const target = { ...dy, platform:'xiaohongshu', visibility:'public', aiDeclared:true, platformExtra:{}, desc:'' };
  assert.equal(lintCopy([target]).ok, true);
  for (const name of ['如来','佛祖','佛陀','菩萨','观音','观世音','菩提祖师','玉帝','王母','太上老君']) {
    assert.equal(lintCopy([target], {source: name}).ok, false);
    assert.equal(lintCopy([{ ...target, title:name + '点名' }]).ok, false);
    assert.equal(lintCopy([{ ...target, tags:[name] }]).ok, false);
  }
});
test('core-dup-2: 同平台跨任务按标题、realpath 或哈希拦截，planned 和不同平台除外', t => {
  const home = temp(t), store = openStore(home);
  const a = path.join(home, 'a'), b = path.join(home, 'b'), c = path.join(home, 'c'), link = path.join(home, 'alias');
  writeFileSync(a, 'same'); writeFileSync(b, 'same'); writeFileSync(c, 'different'); symlinkSync(a, link);
  const create = (video, patch) => createJob(store, { video, aiDeclared:true, targets:[{ ...dy, ...patch }] });
  const old = create(a);
  assert.ok(create(a));
  change(store, old, old.targets[0], 'dry_ok');
  assert.throws(() => create(c), /同标题/);
  assert.throws(() => create(b, {title:'其他标题'}), /同一视频/);
  writeFileSync(a, 'changed');
  assert.throws(() => create(link, {title:'其他标题'}), /同一视频/);
  assert.ok(create(b, tx));
  assert.ok(create(c, {title:'新标题'}));
});
test('core-content-1: 同大小同 mtime 改写、封面丢失仍会拒发', t => {
  const home = temp(t), video = path.join(home,'video'), cover = path.join(home,'cover');
  const job = { video, cover };
  for (const f of [video, cover]) { writeFileSync(f, 'abc'); utimesSync(f, 1, 1); }
  const saved = mediaFor(job);
  assert.ok(mediaMatches(job, saved));
  writeFileSync(video, 'xyz'); utimesSync(video, 1, 1);
  assert.equal(mediaMatches(job, saved), false);
  writeFileSync(video, 'abc'); utimesSync(video, 1, 1); rmSync(cover);
  assert.equal(mediaMatches(job, saved), false);
});
test('core-lock-1: 上次开机的活 PID 和过期 reap claim 一并回收', async t => {
  const home = temp(t), file = path.join(home, 'data/autopub.lock');
  await locked(home, () => assert.ok(Number.isFinite(JSON.parse(readFileSync(file)).boot)));
  writeFileSync(file, JSON.stringify({ pid: process.pid, boot: 1 }));
  const claim = `${file}.reap-${statSync(file).ino}`;
  writeFileSync(claim, 'leftover'); utimesSync(claim, 0, 0);
  assert.equal(await locked(home, () => 'recovered'), 'recovered');
});
test('core-lock-1: 本次开机仍存活的超时锁不抢占，仅通知一次', async t => {
  const home = temp(t), file = path.join(home, 'data/autopub.lock');
  fake(t, home);
  // Test successful delivery deduplication, not a desktop banner.
  writeFileSync(path.join(home,'config.json'), JSON.stringify({ quietHours:false }));
  const prior = process.env.AUTOPUB_NOTIFY_CMD;
  process.env.AUTOPUB_NOTIFY_CMD = '/usr/bin/true';
  t.after(() => { if (prior == null) delete process.env.AUTOPUB_NOTIFY_CMD; else process.env.AUTOPUB_NOTIFY_CMD = prior; });
  await locked(home, async () => {
    const owner = JSON.parse(readFileSync(file));
    writeFileSync(file, JSON.stringify({ ...owner, startedAt:new Date(Date.now() - 2 * HOUR).toISOString() }));
    for (let i = 0; i < 2; i++) await assert.rejects(locked(home, () => assert.fail('overlap')), /已占用/);
  });
  assert.equal(readFileSync(path.join(home,'data/events.jsonl'),'utf8').match(/notification/g).length, 1);
});
