import { categories, lintCopy } from './copy/lint.mjs';
import { copyLength, shortTitleFor } from './copy/limits.mjs';
import { parseSchedule } from './time.mjs';

// 只编排已有规则，不另存上限；包括用户在 config.json 里调低的值。
const limits = 'src/config.mjs platforms + src/copy/limits.mjs checkLimits';
const lint = 'src/copy/lint.mjs checkTarget';
export const rules = [
  { platform: '*', check: '标题、正文、话题（包括文中 #）、长度与个数', source: limits },
  { platform: '*', check: '必填、禁词、话题去重、AI 声明、可见性', source: lint },
  { platform: 'douyin', check: '正文首句重复标题', source: 'src/copy/lint.mjs repeatedOpening' },
  { platform: 'kuaishou', check: '话题上限，标题、正文、话题共用描述框', source: limits },
  { platform: 'tencent', check: '标题长度、短标题、话题范围、合并描述', source: limits },
  { platform: 'xiaohongshu', check: '标题长度', source: limits },
  { platform: 'xiaohongshu', check: '敏感题材、不得自行声明原创', source: lint },
  { platform: 'bilibili', check: '标题长度', source: limits },
  { platform: 'bilibili', check: '分区名或显式 tid', source: lint },
  { platform: '*', check: '北京时间，定时须晚于现在', source: 'src/jobs.mjs validateSpec + src/time.mjs' },
  { platform: '*', check: '按上限预览超长字段，不改原稿', source: '经验值，待平台校验' },
  { platform: '*', check: '回读与原稿不符不放行', source: 'src/publish.mjs verifiedForm' },
];
export { categories };

function clipped(text, max) {
  // 跟发布校验使用相同长度单位，但不把代理对拆成乱码。
  let result = '';
  for (const char of text) {
    if (result.length + copyLength(char) > max) break;
    result += char;
  }
  return result;
}

export function targetFor(p, config) {
  const { platform, title, desc, tags, visibility, scheduleAt, platformExtra } = p;
  const target = { platform, title, desc, tags, visibility, scheduleAt, platformExtra };
  if (platform === 'tencent') {
    target.platformExtra = { shortTitle: shortTitleFor(target, config.platforms.tencent) };
  }
  return target;
}

export function inspect(p, config, now) {
  const { platform, title, desc, tags, scheduleAt, readback } = p;
  const { titleMax, descMax, tagsMax, tagsMin } = config.platforms[platform];
  const target = targetFor(p, config);
  const { issues, warnings = [] } = lintCopy([p], { limits: config.platforms });
  const checks = issues.map(({ field, reason }) => {
    if (field === 'tags' && reason.startsWith('标签 ') && tags.length > tagsMax && !/[#＃]/u.test(title + desc)) {
      return `话题 ${tags.length} 个，超过 ${tagsMax} 个`;
    }
    const label = { title: '标题', desc: '正文', tags: '话题' }[field];
    return label && !reason.startsWith(label) ? `${label}：${reason}` : reason;
  });
  if (scheduleAt !== null && parseSchedule(scheduleAt) <= now) checks.push('定时已过，请重新选择北京时间');
  if (p.cover && !p.coverHash) checks.push('封面不可用，请重新选择');
  const preview = [];
  if (titleMax && copyLength(title) > titleMax) preview.push(['标题', clipped(title, titleMax)]);
  const combined = ['kuaishou', 'tencent'].includes(platform);
  const body = combined ? [title, desc].filter(Boolean).join('\n') + tags.map(t => ` #${t}`).join('') : desc;
  if (copyLength(body) > descMax) preview.push([combined ? '描述' : '正文', clipped(body, descMax)]);
  const shortTitle = target.platformExtra.shortTitle;
  if (readback && (readback.title !== title || readback.desc !== desc ||
      JSON.stringify(readback.tags) !== JSON.stringify(tags) || readback.shortTitle !== shortTitle)) {
    checks.push('平台回读与草稿不一致，请按实际显示改稿');
  }
  return { checks, warnings: warnings.map(w => w.reason), tagsMax, tagsMin, preview, shortTitle };
}
