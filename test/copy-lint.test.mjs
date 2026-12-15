import test from 'node:test';
import assert from 'node:assert/strict';
import { lintCopy } from '../src/copy/lint.mjs';
import { wordlists } from '../src/copy/wordlists.mjs';

const tags = n => Array.from({ length: n }, (_, i) => `话题${i}`);
function target(platform = 'douyin', changes = {}) {
  return {
    platform, title: '悟空早八又被点名了', desc: '', tags: tags(platform === 'tencent' ? 5 : 3),
    aiDeclared: true, visibility: 'public', platformExtra: platform === 'bilibili' ? { category: '小剧场' } : {},
    ...changes,
  };
}
const check = (platform, changes) => lintCopy([target(platform, changes)]);

for (const [p, titleMax, descMax, tagMax] of [
  ['douyin', 30, 1000, 5], ['tencent', 16, 1000, 6],
  ['xiaohongshu', 20, 1000, 10], ['bilibili', 80, 2000, 10],
]) {
  test(`copy-limit-1: ${p} 逐项接受上限并拒绝上限 + 1`, () => {
    const title = '悟'.repeat(titleMax - 2) + '🐒';
    const merged = p === 'tencent' ? title.length + 1 + tags(tagMax).map(t => ' #' + t).join('').length : 0;
    const desc = '空'.repeat(descMax - merged);
    assert.ok(check(p, { title, desc, tags: tags(tagMax) }).ok);
    assert.ok(!check(p, { title: title + '啊' }).ok);
    assert.ok(!check(p, { title, desc: desc + '啊', tags: tags(tagMax) }).ok);
    assert.ok(!check(p, { tags: tags(tagMax + 1) }).ok);
  });
}

test('copy-merge-1: 快手描述首行、正文、话题和分隔符合占 500 字，没有第二份标题额度', () => {
  const copy = { title: '悟🐒', desc: '空'.repeat(493), tags: ['梗'] };
  assert.ok(check('kuaishou', copy).ok);
  assert.ok(!check('kuaishou', { ...copy, desc: copy.desc + '字' }).ok);
  assert.ok(!check('kuaishou', { ...copy, title: copy.title + '字' }).ok);
});

test('快手：标题、正文和 tags 合算，中英文井号都计数', () => {
  const copy = { title: '早八 #点名', desc: '又是＃水课', tags: ['孙悟空'] };
  assert.ok(check('kuaishou', copy).ok);
  assert.match(check('kuaishou', { ...copy, desc: '#水课 #早八' }).issues[0].reason, /超过 3/);
  assert.ok(!check('kuaishou', { desc: '#水课' }).ok);
});

test('视频号：5～6 个话题，不得用中文逗号', () => {
  assert.ok(check('tencent').ok);
  assert.ok(!check('tencent', { tags: tags(4) }).ok);
  assert.ok(!check('tencent', { title: '早八，点名' }).ok);
});

test('抖音：首句重复即使换标点、加引号或续写也拦，允许空正文和另起一句', () => {
  const title = '不让翻卷，死都得读！';
  for (const desc of ['「不让翻卷 死都得读。」老师来了', '不让翻卷，死都得读，监考就在旁边']) {
    assert.match(check('douyin', { title, desc }).issues[0].reason, /重复标题/);
  }
  assert.ok(!check('douyin', { title: '点名了？人呢', desc: '点名了！快坐好' }).ok);
  assert.ok(check('douyin', { title, desc: '监考在旁边。' }).ok);
  assert.ok(check('douyin', { title, desc: '' }).ok);
});

test('B 站必须有受支持的分区，不能瞎编', () => {
  for (const category of ['小剧场', '鬼畜', '人工智能']) {
    assert.ok(check('bilibili', { platformExtra: { category } }).ok);
  }
  for (const platformExtra of [null, {}, { category: '随便' }]) assert.ok(!check('bilibili', { platformExtra }).ok);
});

test('小红书：原片神佛风险不能靠换标题放行，也不擅自声明原创', () => {
  const xhs = target('xiaohongshu');
  assert.ok(!lintCopy([xhs], { source: '如来老师来点名' }).ok);
  assert.ok(!check('xiaohongshu', { title: '翘课去哪儿' }).ok);
  assert.ok(!check('xiaohongshu', { platformExtra: { declareOriginal: true } }).ok);
});

test('每端都要布尔值 true 和合法可见性', () => {
  for (const aiDeclared of ['true', false, undefined]) assert.ok(!check('douyin', { aiDeclared }).ok);
  assert.ok(!check('kuaishou', { visibility: 'all' }).ok);
});

test('合规手册词表逐词扫描，标签也不能藏违规内容', () => {
  for (const word of Object.values(wordlists).flat()) {
    assert.ok(!check('douyin', { desc: word }).ok, word);
  }
  const { issues } = check('douyin', { title: '卧槽', desc: '这是啥鸡毛课', tags: ['大学生活', '擦边'] });
  assert.deepEqual(issues.map(i => i.field), ['title', 'desc', 'tags[1]']);
});

test('绝对化：允许荒诞梗，不能变成方法承诺', () => {
  assert.ok(check('douyin', { title: '野生狗奶保质期永久' }).ok);
  for (const title of ['永久有效', '全网首发', '全国第一', '１００％有效', '绝 对不挂科', '全网最强']) {
    assert.ok(!check('douyin', { title }).ok, title);
  }
});

test('站外引流：大小写、拆字、全角、零宽字符、网址', () => {
  for (const desc of ['加 v.X', '微\u200b信', '扣 １１１ 领资料', '私信我领取', 'https://example.org']) {
    assert.ok(!check('kuaishou', { desc }).ok, desc);
  }
});

test('拼接展示：禁词跨标题和正文也会拦截', () => {
  for (const p of ['douyin', 'kuaishou']) {
    const { issues } = check(p, { title: '想听下集加微', desc: '信领资料' });
    assert.ok(issues.some(i => i.field === 'title/desc' && i.reason.includes('微信')));
  }
});

test('有用片：不保证结果，不教造假，允许复盘', () => {
  for (const title of ['月入三千', '保过', '一定拿到 OFFER', '保证你上岸', '包拿offer', '教你简历造假', '保证通过', '一定能过四级', '保证拿到大厂offer']) {
    assert.ok(!check('douyin', { title }).ok, title);
  }
  assert.ok(check('douyin', { title: '面试没答上来，回去补哪题？' }).ok);
});

test('AI 模板、营销和未经核实的热榜', () => {
  for (const desc of ['首先刷题。其次面试。最后复盘。', '一整个拿捏住', '家人们谁懂啊', '冲上热搜了']) {
    assert.ok(!check('douyin', { desc }).ok, desc);
  }
});

test('空或破损目标、未知/重复/漏写/额外平台均不通过', () => {
  for (const targets of [[], null, [{}], [null], [target('__proto__')], [target(), target()], [target('tencent')]]) {
    assert.ok(!lintCopy(targets, { platforms: ['douyin'] }).ok);
  }
  assert.ok(!lintCopy([target()], { platforms: ['douyin', 'kuaishou'] }).ok);
  assert.ok(!lintCopy([target(), target('tencent')], { platforms: ['douyin'] }).ok);
});

test('必填字段和标签格式严格，lint 不修改原稿', () => {
  for (const changes of [{ title: ' ' }, { title: '\u200b' }, { desc: null }, { tags: 5 }, { tags: [] }, { tags: [null] },
    { tags: ['#早八'] }, { tags: ['点名', '点名'] }, { title: '悟'.repeat(31) }]) {
    const input = [target('douyin', changes)];
    const original = structuredClone(input);
    assert.ok(!lintCopy(input).ok);
    assert.deepEqual(input, original);
  }
});
