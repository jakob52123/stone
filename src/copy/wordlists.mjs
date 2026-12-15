// 平台文案与风险词表，作者整理。
// 第 2–4 节；补充 SKILL.md 红线 7、copy-and-tags.md 第五节和常见变体。
// 「保质期永久」是片内台词，不单禁「永久」。
export const wordlists = {
  粗口或敏感词: ['他妈', '卧槽', '鸡毛', '屁用', '擦边', '涩情', '色情', '我操', '我艹', '傻逼'],
  绝对化用语: ['最', '第一', '全网首发', '全网最强', '顶级', '独家', '100%', '唯一', '首选', '绝对', '必过', '一定有效', '永久有效', '百分之百', '百分百'],
  高危承诺或造假: ['保过', '保证通过', '月入', '稳赚', '躺赚', '暴富', '财富自由', '副业变现', '小白也能赚', '保拿 offer', '一定拿 offer', '保证提分', '一定上岸', '必进大厂', '全行业通杀', '造假秘籍', '教人造假', '简历造假教程'],
  站外引流: ['微信', 'VX', '微信号', '加我', '私信领', '二维码', '公众号', '外链', '淘宝', '拼多多', '京东', '下单链接', '评论区扣 111 自动发', '扣 111', '加V', '加群', 'QQ群', '扫码'],
  公文AI腔: ['本文将', '综上所述', '总的来说', '值得注意的是', '近年来', '随着时代发展', '首先…其次…最后…', '大家可以根据自身情况', '赋能', '抓手', '底层逻辑', '苦哈哈'],
  营销AI腔: ['姐妹们快冲', '宝子们', '家人们谁懂啊', '咱就是说', '一整个拿捏住', '刷到这篇你在被大数据拯救', '刷到你在被大数据拯救', '300人亲测有效', '不看后悔', '不点赞就亏了', '喜欢就点赞关注', '姐妹们', '宝子', '闭眼冲', '快转给所有人', '一键三连'],
};

// 全角、大小写、零宽字符、拆字空格或标点不能让禁词漏检。
export const compact = text => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}%]/gu, '');
const dictionary = Object.entries(wordlists).flatMap(([type, words]) =>
  words.map(word => ({ type, word, needle: compact(word) })));
const patterns = [
  ['高危承诺或造假', /(?:保(?:证你?)?|必定?|一定|稳|包|肯定|确保)(?:让你|帮你)?(?:都?能)?(?:拿下?|拿到|获得|收到|斩获|有)?(?:(?:大厂)?offer|录取|上岸|通过|提分|高分|进大厂|入职|过关|过线|过级|面试机会)/u],
  ['高危承诺或造假', /(?:一定|保证|肯定|确保)(?:你|让你)?(?:都?能)?过(?:四级|六级|四六级|考试|面试|关|线|级|$)/u],
  ['高危承诺或造假', /(?:手把手教|教你|教大家|教人|教程).{0,8}(?:造假|伪造|编造|捏造|编简历)/u],
  ['站外引流', /私信.{0,4}领|(?:扣|打|回复)1+领|加(?:我的)?(?:微|qq)|v信|薇信/u],
  ['未核实热点', /(?:热搜|热榜|全网爆火|实时热点|冲上热门|霸榜)/u],
];

export function scanWords(text) {
  const normalized = compact(text);
  const hits = new Set();
  for (const { type, word, needle } of dictionary) {
    if (normalized.includes(needle)) hits.add(`${type}：${word}`);
  }
  const first = normalized.indexOf('首先');
  const next = normalized.indexOf('其次', first + 2);
  if (first !== -1 && next !== -1 && normalized.includes('最后', next + 2)) hits.add('公文AI腔：首先…其次…最后…');
  for (const [type, pattern] of patterns) {
    const hit = normalized.match(pattern);
    if (hit) hits.add(`${type}：${hit[0]}`);
  }
  if (/https?:\/\/|www\./i.test(text.normalize('NFKC'))) hits.add('站外引流：网址');
  return [...hits];
}
