import { bj } from './time.mjs';

const names = { douyin: '抖音', kuaishou: '快手', tencent: '视频号', bilibili: 'B 站', xiaohongshu: '小红书' };
export const platformName = w => Object.hasOwn(names, w.platform) ? names[w.platform] : w.platform;
const stamp = iso => bj(Date.parse(iso)).slice(5);
const metrics = { plays: '播放', completionRate: '完播率', likes: '点赞', comments: '评论', shares: '分享', avgWatchSeconds: '平均播放时长' };
const unit = { completionRate: '%', avgWatchSeconds: ' 秒' };
const missing = row => Object.keys(metrics).filter(k => row[k] == null).map(k => metrics[k]);
const markdownText = text => String(text).replace(/[\r\n]+/g, ' ').replace(/[\\`*_<>[\]#|]/g, '\\$&');

function reading(c) {
  const row = c.reading, target = `+${c.hours}h`;
  if (!row) return { value: '—', label: `${target} · ${stamp(c.dueAt)} ${c.state === 'pending' ? '到期' : '缺数，未导入快照'}` };
  const age = row.age === target ? target : `${target} 到期 · 实测 ${row.age}`;
  const main = row.retain3s != null ? ['3 秒留存', `${row.retain3s}%`] :
    row.completionRate != null ? ['完播率', `${row.completionRate}%`] : ['播放', row.plays?.toLocaleString('en-US') ?? '—'];
  const plays = row.plays != null && main[0] !== '播放' ? ` · 播放 ${row.plays.toLocaleString('en-US')}` : '';
  return { value: main[1], label: `${age} · ${main[0]}${plays}` };
}
function dropPoint(row, board) {
  const series = row?.retention;
  if (row && !series) return { label: '仅汇总', text: '只有汇总数据，不判断第几秒掉人。', gap: '没有逐秒留存' };
  if (!row || row.plays === 0) return { text: '没有可用的播放样本，无法判断掉点。' };
  let loss = 0, second = 0, ties = false;
  for (let i = 1; i < series.length; i++) {
    const d = Number((series[i - 1] - series[i]).toFixed(6));
    if (d > loss) { loss = d; second = i; ties = false; }
    else if (d === loss) ties = true;
  }
  if (!loss) return { label: '无下降', text: '逐秒留存没有下降，不指定镜头。' };
  if (ties) return { label: `并列 · −${loss} pp`, text: `多处并列下降 ${loss} 个百分点，不指定单一镜头。` };
  const label = `第 ${second} 秒 · ${series[second - 1]}% → ${series[second]}%`;
  const evidence = `第 ${second} 秒留存降幅最大，下降 ${loss} 个百分点（${series[second - 1]}% → ${series[second]}%）`;
  // Point i records the end of [i-1, i]. Crossing a cut cannot identify a single shot.
  const hit = board?.find(s => s.from <= second - 1 && s.to >= second);
  if (!hit) {
    const gap = board?.length ? '掉点区间不在同一镜内' : '缺少匹配版本、带起止秒的分镜';
    return { label, text: `${evidence}。${gap}，不判断镜号。`, gap };
  }
  const shot = `第 ${hit.n} 镜`;
  return { label: `${shot} · ${label}`, text: `${evidence}，落在${shot}（${hit.from}–${hit.to} 秒）。`, shot };
}

export function describe({ work, checkpoints, readings }, board, file) {
  const samples = checkpoints.flatMap(c => c.reading ? [c.reading] : []);
  // An early observation can be described, but never clears a checkpoint or counts as on time.
  if (!samples.length && readings.length) samples.push(readings.at(-1));
  const row = samples.at(-1), gaps = [];
  for (const c of checkpoints) {
    if (c.state === 'missing') gaps.push(`+${c.hours}h 缺数：没有导入对应的快照`);
    if (c.reading && c.reading.ageHours !== c.hours) gaps.push(`+${c.hours}h 未按时读数，实际片龄 ${c.reading.age}`);
  }
  for (const r of samples) if (missing(r).length) gaps.push(`${r.age} 快照缺少${missing(r).join('、')}`);
  const hypothesis = work.hypothesis || '没有登记本片想验证什么。';
  if (!work.hypothesis) gaps.push('没有登记假设');
  const drop = dropPoint(row, board);
  if (drop.gap) gaps.push(drop.gap);
  const early = row && row.ageHours < 24;
  const dataEnough = !!row && !early && row.plays >= 300 && (row.completionRate != null || row.retain3s != null || !!row.retention);
  let why;
  if (!row) why = gaps.some(g => g.includes('缺数')) ? '缺数，先导入带采集时间的快照。' : '还没到第一次读数时间。';
  else if (early) why = `只有 ${row.age} 的快照，还不到 +24h。`;
  else if (row.plays == null) why = '缺少播放量，无法判断样本是否足够。';
  else if (row.plays < 300) why = '播放不到 300，只记录，不下结论。';
  else if (!dataEnough) why = '完播率和留存都缺，无法判断观看情况。';
  else why = `${row.age} 够看这一条，不能据此判断因果。`;
  if (row && row.ageHours !== 24 && row.ageHours !== 72 && !early) why += '不与准点样本直接比较。';
  const compare = row?.completionRate != null ? '完播率' : '留存';
  const nextLabel = !dataEnough ? null : drop.shot ? `缩短${drop.shot}` : '首句减半';
  const nextChange = !dataEnough ? '先补足读数，暂不改动。' : drop.shot ?
    `下条只试缩短${drop.shot}，其余不动，比较同平台、同片龄的留存。` :
    `下条只试把首句缩短一半，其余不动，比较同平台、同片龄的${compare}。`;
  const title = `${work.title} · 复盘${row ? `（${row.age}）` : ''}`;
  const meta = `${platformName(work)} · 发出 ${stamp(work.publishedAt)}` + (row ? ` · 取数 ${stamp(row.collectedAt)}（片龄 ${row.age}）` : '');
  const footer = `${platformName(work)} · 片型 ${work.type || '未记'} · 版本 ${work.version || '未记'} · Skill 组合 ${work.skills?.join('、') || '未记'} · 成本 ${work.cost || '未记'}`;
  const values = checkpoints.map(reading);
  const summaries = samples.map(r => `${r.age} · ` + Object.entries(metrics).map(([k, name]) =>
    `${name} ${r[k] == null ? '缺数' : r[k] + (unit[k] || '')}`).join(' · '));
  const markdown = [`# ${markdownText(title)}`, meta, '## 本来想验证什么', markdownText(hypothesis),
    '## 数据够不够', ...values.map(v => `${v.value}　${v.label}`), ...summaries, why,
    '## 掉点对应哪一镜', drop.text, '## 下条只改什么', nextChange, markdownText(footer)].join('\n\n');
  const sources = samples.map(r => ({ title: `${work.title} · ${platformName(work)} ${r.age} 快照`, url: work.url, path: file, collectedAt: r.collectedAt }));
  const scope = `${work.title} · ${platformName(work)} · ${samples.map(s => s.age).join('、') || '未取到读数'}`;
  const item = dataEnough ? { title: nextChange, evidence: `${work.title} · ${platformName(work)} · ${row.age}：播放 ${row.plays}，${drop.text}`, assets: [], missing: gaps.join('；') } : null;
  return { title, meta, footer, values, scope, sources, gaps, item, drop: drop.text, dropLabel: drop.label, nextLabel,
    report: { hypothesis, dataEnough, why, dropShot: drop.shot ?? null, nextChange, markdown } };
}
