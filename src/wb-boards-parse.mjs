// Keep the source even on success: notes and extra columns are not shot fields.
const aliases = {
  n: ['镜号', '镜头号', '镜头编号', '镜头序号', '序号', '编号', '镜头', 'shot', 'no', '#'],
  duration: ['时长', '秒数', '时间', 'duration'],
  picture: ['画面', '画面描述', '画面内容', '动作', '视觉', 'picture', 'visual'],
  line: ['台词', '对白', '旁白', '文案', '台词/旁白', '旁白/台词', 'dialogue', 'line'],
  refs: ['素材引用', '引用素材', '参考素材', '素材', '参考图', '素材ID', 'assets', 'refs'],
};
const fields = new Map(Object.entries(aliases).flatMap(([k, names]) => names.map(s => [s.toLowerCase(), k])));
const marker = new RegExp(`(?:^|[\\s，,；;|｜、])(?:[-*]\\s+)?(${[...fields.keys()].join('|')})\\s*[:：]`, 'gi');
const plain = s => s.trim().replace(/\*\*|__/g, '');
const number = s => Number(plain(s).match(/^(?:第|镜头?|#)?\s*(\d+)\s*(?:镜头?|号)?$/)?.[1]);
const seconds = /^(\d+(?:\.\d+)?)\s*(?:s|秒钟?|secs?)?$/i;
export function splitRefs(value) {
  const items = Array.isArray(value) ? value : value.split(/[、，,；;\n]/);
  return [...new Set(items.map(s => s.trim()).filter(s => s && !/^(?:无|暂无|还没有图|没有|无素材|[-—–]+|none|n\/a)$/i.test(s)))];
}
function shot({ n, picture, duration, line, refs }, previous = {}) {
  picture ??= previous.picture;
  if (!Number.isSafeInteger(n) || n < 1 || !picture?.trim()) return null;
  return { n, duration: duration?.trim().replace(seconds, '$1 秒') ?? previous.duration ?? '',
    picture: picture.trim(), line: line?.trim() ?? previous.line ?? '', refs: splitRefs(refs ?? previous.refs ?? '') };
}
function cells(row) {
  return row.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/)
    .map(s => s.trim().replace(/\\([|\\])/g, '$1').replace(/<br\s*\/?>/gi, '\n'));
}
function table(lines, i, previous) {
  const columns = cells(lines[i]).map(s => fields.get(plain(s).replace(/[（(](?:秒|s)[）)]/i, '').trim().toLowerCase()));
  if (!columns.includes('n') || !columns.includes('picture') || new Set(columns.filter(Boolean)).size !== columns.filter(Boolean).length) return [];
  const rows = [];
  for (const text of lines.slice(i + 2)) {
    if (!text.includes('|')) break;
    const values = cells(text);
    if (values.length !== columns.length) return [];
    const data = Object.fromEntries(columns.map((k, j) => [k, values[j]]));
    rows.push(shot({ ...data, n: number(data.n) }, previous));
  }
  return rows;
}
function listItem({ n, text }, previous) {
  text = text.trim().replace(/\*\*/g, '');
  const heading = text.match(/^(?:第\s*(\d+)\s*镜头?|镜头?\s*(\d+))\s*[:：]?\s*/);
  if (heading) {
    if (Number(heading[1] || heading[2]) !== n) return null;
    text = text.slice(heading[0].length);
  }
  text = text.replace(/^[(（【\[]\s*(\d+(?:\.\d+)?\s*(?:秒钟?|s))\s*[)）】\]]\s*[:：]?\s*/i, '$1 ');
  const data = { n };
  const tags = [...text.matchAll(marker)];
  const prefix = text.slice(0, tags[0]?.index).trim().replace(/[；;，,|｜\s]+$/g, '');
  let parts = prefix.split(/[|｜；;]/).map(s => s.trim());
  if (!tags.length && parts.length === 1 && /^[\d.]+\s*(?:秒|s)[,，]/i.test(prefix)) {
    const csv = prefix.split(/[,，]/);
    if (csv.length === 4) parts = csv;
  }
  if (prefix && parts.length > 1) {
    if (parts.length > 4) return null;
    const order = seconds.test(parts[0]) ? ['duration', 'picture', 'line', 'refs'] : ['picture', 'line', 'duration', 'refs'];
    parts.forEach((v, i) => { data[order[i]] = v; });
  } else if (prefix) {
    const time = prefix.match(/^(\d+(?:\.\d+)?\s*(?:秒钟?|s))(?=$|[，,：:\s])[，,：:\s]*/i);
    if (time) data.duration = time[1];
    const picture = prefix.slice(time?.[0].length || 0);
    if (picture) data.picture = picture;
  }
  for (const [i, tag] of tags.entries()) {
    const key = fields.get(tag[1].toLowerCase());
    let value = text.slice(tag.index + tag[0].length, tags[i + 1]?.index).trim();
    if (tags[i + 1]) value = value.replace(/[|｜；;，,]$/, '').trim();
    if (key === 'n' && number(value) === n) continue;
    if (key in data) return null;
    data[key] = value;
  }
  // A prose list of unrelated ideas is not a storyboard.
  return tags.length || data.duration ? shot(data, previous) : null;
}
function numbered(lines, previous) {
  const items = [];
  for (const line of lines) {
    const match = line.trim().replace(/^(?:#{1,6}|-)\s+/, '').replace(/\*\*/g, '')
      .match(/^(?:第\s*(\d+)\s*镜头?|镜头?\s*(\d+)|[（(](\d+)[）)]|(\d+)\s*[.、:：)）．])(?:\s*[:：、|.-])?\s*(.*)$/);
    if (match) items.push({ n: Number(match[1] || match[2] || match[3] || match[4]), text: match[5] });
    else if (items.length && !/^```/.test(line.trim())) items.at(-1).text += '\n' + line;
  }
  return items.map(item => listItem(item, previous));
}
// A one-shot answer may omit unchanged fields. Explicit empty cells still clear them.
export function parseBoard(raw, previous) {
  const lines = raw.split(/\r\n?|\n/);
  const tables = [];
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].includes('|') && cells(lines[i]).every(s => /^:?-+:?$/.test(s))) tables.push(i - 1);
  }
  const shots = tables.length === 0 ? numbered(lines, previous) : tables.length === 1 ? table(lines, tables[0], previous) : [];
  const structured = shots.length > 0 && shots.every(Boolean) && new Set(shots.map(r => r.n)).size === shots.length;
  return { raw, structured, shots: structured ? shots : [] };
}
