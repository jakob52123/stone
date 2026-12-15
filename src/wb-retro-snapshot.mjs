import { HOUR, postTime } from './time.mjs';

export function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

export function timestamp(value, label) {
  if (typeof value === 'function') value = value();
  if (value instanceof Date) value = value.getTime();
  if (!['string', 'number'].includes(typeof value)) fail(`${label}无效`);
  const ms = postTime(value);
  // Date.parse accepts impossible calendar days in zoned ISO strings.
  const day = String(value).match(/^(\d{4}-\d\d-\d\d)[ T]\d\d:\d\d/);
  if (!Number.isFinite(ms) || !day && !/^\d{10}(\d{3})?$/.test(String(value)) ||
      day && (!Number.isFinite(postTime(day[1] + ' 00:00')) || /[ T]24:/.test(value))) {
    fail(`${label}无效，请填写带时分的北京时间或 ISO 时间`);
  }
  return ms;
}

export function link(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 2048) fail('请填写作品链接');
  let url;
  try {
    const s = value.trim();
    url = new URL(/^[\w.-]+\.[a-z]+\//i.test(s) ? `https://${s}` : s);
  } catch { fail('作品链接无效'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) fail('作品链接无效');
  return url.href;
}

export function ageLabel(ms) {
  const hours = Math.floor(ms / HOUR), mins = Math.floor(ms / 60000) % 60, sec = ms % 60000 / 1000;
  return `+${hours}h` + (mins ? `${mins}m` : '') + (sec ? `${sec}s` : '');
}

// RFC 4180 quoted fields (particularly the JSON array in the retention column).
function csv(text) {
  const rows = [];
  let row = [], field = '', quoted = false, closed = false;
  for (let i = 0; i <= text.length; i++) {
    const ch = text[i] ?? '\n';
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (ch === ',' || ch === '\r' || ch === '\n') {
      row.push(field.trim());
      field = ''; closed = false;
      if (ch !== ',') {
        if (row.some(Boolean)) rows.push(row);
        row = [];
      }
    } else if (ch === '"' && !field && !closed) quoted = true;
    else if (closed || ch === '"') fail('CSV 引号不匹配');
    else field += ch;
  }
  if (quoted) fail('CSV 引号不匹配');
  const names = rows.shift();
  if (!names?.every(Boolean) || new Set(names).size !== names.length) fail('请检查 CSV 表头');
  return rows.map(values => {
    if (values.length !== names.length) fail('CSV 列数不一致，留存数组请用双引号包住');
    return Object.fromEntries(names.map((name, i) => [name, values[i]]));
  });
}

function json(text) {
  try { return JSON.parse(text); } catch { fail('请检查快照 JSON 格式'); }
}
function metric(value, name, type = 'count') {
  if (value == null || value === '') return null;
  if (typeof value === 'string') {
    if (type === 'percent') value = value.replace(/%$/, '');
    if (!/^\d+(?:\.\d+)?$/.test(value)) fail(`${name}无效`);
    value = Number(value);
  }
  if (!Number.isFinite(value) || value < 0 || type === 'count' && !Number.isSafeInteger(value) ||
      type === 'percent' && value > 100) fail(`${name}无效`);
  return value;
}

function checkIdentity(work, input) {
  if (input.url && link(input.url) !== work.url || input.platform && input.platform !== work.platform ||
      input.workId && input.workId !== work.id || input.version && input.version !== work.version) {
    fail('快照和当前作品不一致，请核对平台、链接及版本');
  }
  const published = input.published_at ?? input.publishedAt;
  if (published != null && timestamp(published, '快照发出时间') !== Date.parse(work.publishedAt)) fail('快照发出时间与登记不一致');
}

export function parseSnapshots(input, work, now) {
  if (typeof input === 'string') {
    const text = input.trim();
    input = /^[\[{]/.test(text) ? json(text) : csv(text);
  }
  if (!input || typeof input !== 'object') fail('请选择 JSON 或 CSV 快照');
  checkIdentity(work, input);
  // The prototype export includes explicit empty windows. Never turn these into readings.
  const rows = input.windows ?? (Array.isArray(input) ? input : [input]);
  if (!Array.isArray(rows)) fail('快照格式无效');
  const result = [];
  for (const r of rows) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) fail('快照格式无效');
    checkIdentity(work, r);
    if (input.windows && r.taken_at === null && r.missing) continue;
    const ms = timestamp(r.collectedAt ?? r.taken_at ?? r.timestamp ?? r['采集时间'], '采集时间');
    const age = ms - Date.parse(work.publishedAt);
    if (age < 0 || ms > now) fail('采集时间需在发出时间与现在之间');
    let series = r.retention ?? r.per_second ?? r['逐秒留存'];
    if (typeof series === 'string' && series) series = json(series);
    if (series != null && series !== '' && (!Array.isArray(series) || series.length < 2)) fail('逐秒留存从第 0 秒起，至少填两个百分数');
    const retention = series ? series.map(x => metric(x, '逐秒留存', 'percent')) : null;
    if (retention?.includes(null)) fail('逐秒留存不能跳秒');
    const metrics = {
      plays: metric(r.plays ?? r.views ?? r['播放'], '播放'),
      completionRate: metric(r.completionRate ?? r.complete ?? r['完播'] ?? r['完播率'], '完播率', 'percent'),
      likes: metric(r.likes ?? r['点赞'], '点赞'), comments: metric(r.comments ?? r['评论'], '评论'),
      shares: metric(r.shares ?? r['分享'], '分享'),
      avgWatchSeconds: metric(r.avgWatchSeconds ?? r.avgWatchTime ?? r['平均播放时长'], '平均播放时长', 'seconds'),
      retain3s: metric(r.retain_3s ?? r.retain3s, '3 秒留存', 'percent') ?? retention?.[3] ?? null,
      retention,
    };
    if (Object.values(metrics).every(x => x === null)) fail('快照缺少读数，不能把缺数记作零');
    result.push({ collectedAt: new Date(ms).toISOString(), ageHours: age / HOUR, age: ageLabel(age), ...metrics });
  }
  if (!result.length) fail('没有带采集时间的读数');
  return result;
}
