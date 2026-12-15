// Count conservatively even when a platform uses JS string length rather than code points.
export const copyLength = text => Math.max([...text].length, text.length);
const cleanShortTitle = text => text.replace(/[^\p{L}\p{N}《》“”:+?%°]/gu, '');

export function shortTitleFor({ title, platformExtra }, limits) {
  if (typeof title !== 'string') return '';
  const short = platformExtra?.shortTitle === undefined ? cleanShortTitle(title) : platformExtra.shortTitle;
  if (typeof short !== 'string' || cleanShortTitle(short) !== short) return '';
  const size = copyLength(short);
  return size >= limits.shortTitleMin && size <= limits.titleMax ? short : '';
}

export function checkLimits(target, limits, report) {
  const { title, desc, tags, platform } = target;
  const { titleMax, descMax, tagsMin, tagsMax, shortTitleMin } = limits;
  function length(field, text, max) {
    if (typeof text !== 'string') return;
    const size = copyLength(text);
    if (size > max) report(field, `${size} 字，超过 ${max} 字上限`);
  }
  if (titleMax) length('title', title, titleMax);
  if (shortTitleMin && typeof title === 'string') {
    if (!shortTitleFor(target, limits)) {
      report('title', `短标题去掉不支持的标点后须为 ${shortTitleMin}～${titleMax} 字`);
    }
    if (title.includes('，')) report('title', '视频号不用中文逗号');
    if (/[#@]/u.test(title.normalize('NFKC'))) report('title', '视频号标题不能带 # 或 @');
  }
  if (!Array.isArray(tags)) return;
  // 标题、正文和话题共用同一个描述框，换行与话题之间的空格均占一字。
  if (['kuaishou', 'tencent'].includes(platform) && typeof desc === 'string' && typeof title === 'string' && tags.every(t => typeof t === 'string')) {
    length('desc', [title, desc].filter(Boolean).join('\n') + tags.map(t => ` #${t}`).join(''), descMax);
  } else length('desc', desc, descMax);
  const hashes = [title, desc].reduce((n, s) => n + (typeof s === 'string' ? (s.match(/[#＃]/gu) ?? []).length : 0), 0);
  const count = tags.length + hashes;
  if (count > tagsMax) report('tags', `标签 ${tags.length} + 标题正文 # ${hashes} = ${count}，超过 ${tagsMax}`);
  if (tagsMin && tags.length < tagsMin) report('tags', `视频号需 ${tagsMin}～${tagsMax} 个话题`);
}
