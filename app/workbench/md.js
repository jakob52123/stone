// Orca v1.4.304: markdown/NativeChatMarkdown.tsx, code/NativeChatCodeBlock.tsx.
// No DOM or auth.js here: parse source, never HTML (including our own output).
const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = value => String(value).replace(/[&<>"']/g, ch => entities[ch]);

// Same allowlist as ui.safeURL; importing ui.js would initialize browser auth in Node.
function safeURL(raw) {
  try {
    const u = new URL(raw);
    return ['https:', 'http:'].includes(u.protocol) && !u.username && !u.password ? u.href : null;
  } catch { return null; }
}

// Lucide Copy, File, Check, ArrowDown, ChevronRight, TriangleAlert, Paperclip.
const paths = {
  copy: 'M11 9h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2M5 15a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2',
  file: 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7ZM14 2v4a2 2 0 0 0 2 2h4',
  check: 'M20 6 9 17l-5-5', down: 'M12 5v14m7-7-7 7-7-7', right: 'm9 18 6-6-6-6',
  alert: 'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3M12 9v4m0 4h.01',
  clip: 'm21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48',
};
export function icon(name, size = 14) {
  return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`;
}
export function copyButton(code = false) {
  const title = code ? '复制代码' : '复制消息';
  return `<button class="icon" data-do="${code ? 'copy-code' : 'copy-message'}" title="${title}" aria-label="${title}">${icon('copy')}</button>`;
}

function link(label, raw) {
  const url = safeURL(raw);
  if (url) return `<a href="${esc(url)}" target="_blank" rel="noreferrer noopener">${esc(label)}</a>`;
  if (raw.startsWith('file:///') || !/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(raw.trim())) {
    return `<button class="fileLink" data-do="file" data-path="${esc(raw)}">${icon('file')}${esc(label)}</button>`;
  }
  return esc(label);
}

const tags = { '**': 'strong', '__': 'strong', '*': 'em', _: 'em', '~~': 'del' };
function inline(text, depth = 0) {
  if (depth >= 5 || !/[`*~_\[]/.test(text)) return esc(text);
  const token = /`([^`\n]+)`|\[([^\[\]\n]+)\]\(([^)\n]+)\)|(\*\*|~~|(?<![\p{L}\p{N}_])__|\*|(?<![\p{L}\p{N}_])_)(?!\s)([^\n]+?)(?<!\s)\4/gu;
  let html = '', start = 0;
  for (const match of text.matchAll(token)) {
    const [raw, code, label, path, mark, body] = match;
    html += esc(text.slice(start, match.index));
    start = match.index + raw.length;
    if (code) html += `<code>${esc(code)}</code>`;
    else if (label) html += link(label, path);
    else if (mark.startsWith('_') && /[\p{L}\p{N}_]/u.test(text[start] || '')) html += esc(raw);
    else html += `<${tags[mark]}>${inline(body, depth + 1)}</${tags[mark]}>`;
  }
  return html + esc(text.slice(start));
}

// NativeChatDiffView.tsx. Keep literal newlines so code.textContent is the copy payload.
export function diffLines(code) {
  return code.split('\n').map(line => {
    const kind = line.startsWith('+') ? 'diffAdd' : line.startsWith('-') ? 'diffDel' : '';
    return kind ? `<span class="${kind}">${esc(line)}</span>` : esc(line);
  }).join('\n');
}
function codeBlock(language, code) {
  const body = language.toLowerCase() === 'diff' ? diffLines(code) : esc(code);
  return `<div class="codeBlock" dir="ltr"><div class="codeBar"><span class="cut">${esc(language)}</span>${copyButton(true)}</div><pre><code>${body}</code></pre></div>`;
}

function cells(line) {
  return line.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/).map(s => s.trim().replace(/\\\|/g, '|'));
}
function tableAt(lines, i) {
  if (!lines[i]?.includes('|') || !lines[i + 1]?.includes('-')) return null;
  const head = cells(lines[i]), rule = cells(lines[i + 1]);
  if (head.length !== rule.length || !rule.every(s => /^:?-+:?$/.test(s))) return null;
  const align = rule.map(s => s.endsWith(':') ? (s.startsWith(':') ? 'center' : 'right') : 'left');
  return { head, align };
}
function table(lines, i, { head, align }) {
  const row = (values, tag) => '<tr>' + align.map((a, n) =>
    `<${tag} align="${a}">${inline(values[n] || '')}</${tag}>`).join('') + '</tr>';
  let body = '';
  i += 2;
  while (lines[i]?.includes('|') && !fence.test(lines[i])) body += row(cells(lines[i++]), 'td');
  return [`<div class="tableScroll"><table><thead>${row(head, 'th')}</thead><tbody>${body}</tbody></table></div>`, i];
}

const item = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.+)$/;
function list(lines, i, level = 0) {
  const [, space, first] = item.exec(lines[i]);
  const number = parseInt(first, 10), tag = Number.isNaN(number) ? 'ul' : 'ol';
  let html = `<${tag}${tag === 'ol' && number !== 1 ? ` start="${number}"` : ''}>`;
  while (i < lines.length) {
    const entry = item.exec(lines[i]);
    if (!entry || entry[1].length !== space.length || /^\d/.test(entry[2]) !== (tag === 'ol')) break;
    html += '<li>' + inline(entry[3]);
    i++;
    while (!level && item.exec(lines[i])?.[1].length > space.length) {
      const [nested, end] = list(lines, i, 1);
      html += nested;
      i = end;
    }
    html += '</li>';
  }
  return [html + `</${tag}>`, i];
}

const fence = /^ {0,3}(`{3,}|~{3,})([^`]*)$/;
const heading = /^ {0,3}(#{1,3})\s+(.+)/;
const hr = /^ {0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;
const quote = /^ {0,3}> ?/;
function blocks(lines, depth) {
  const html = [], paragraph = [];
  function flush() {
    if (paragraph.length) html.push(`<p>${paragraph.join('\n')}</p>`);
    paragraph.length = 0;
  }
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    const open = fence.exec(line), h = heading.exec(line), grid = tableAt(lines, i);
    if (line.trim() && !open && !h && !grid && !hr.test(line) && !item.test(line) && !(depth < 4 && quote.test(line))) {
      paragraph.push(inline(line));
      i++;
      continue;
    }
    flush();
    if (open) {
      const close = new RegExp(`^ {0,3}${open[1][0]}{${open[1].length},}\\s*$`);
      let end = i + 1;
      while (end < lines.length && !close.test(lines[end])) end++;
      if (end === lines.length) {
        html.push(`<p>${esc(lines.slice(i).join('\n'))}</p>`);
        break;
      }
      const language = open[2].trim().split(/\s+/, 1)[0];
      html.push(codeBlock(language, lines.slice(i + 1, end).join('\n')));
      i = end + 1;
    } else if (h) {
      html.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`);
      i++;
    } else if (hr.test(line)) {
      html.push('<hr>');
      i++;
    } else if (grid || item.test(line)) {
      const [body, end] = grid ? table(lines, i, grid) : list(lines, i);
      html.push(body);
      i = end;
    } else if (quote.test(line)) {
      const body = [];
      while (quote.test(lines[i])) body.push(lines[i++].replace(quote, ''));
      html.push(`<blockquote>${blocks(body, depth + 1)}</blockquote>`);
    } else i++;
  }
  flush();
  return html.join('');
}
export function markdown(text) {
  return blocks(text.split(/\r\n?|\n/), 0);
}
