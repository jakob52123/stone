import test from 'node:test';
import assert from 'node:assert/strict';
import { markdown } from '../app/workbench/md.js';
import { createTranscript, reduceEvent, turnHTML } from '../app/workbench/transcript.js';

test('GFM table: optional outer pipes, alignments, inline content, escaped pipes and padding', () => {
  const html = markdown('| 镜头 | 时长 | 备注 |\n:--|--:|:--:\n**晨雾** | `12` | 左\\|右\n桥 | 4\n\n完');
  assert.match(html, /<table><thead><tr><th align="left">镜头<\/th><th align="right">时长<\/th><th align="center">备注<\/th>/);
  assert.match(html, /<td align="left"><strong>晨雾<\/strong><\/td><td align="right"><code>12<\/code><\/td><td align="center">左\|右<\/td>/);
  assert.match(html, /<td align="center"><\/td><\/tr><\/tbody><\/table><\/div><p>完<\/p>$/);
  assert.doesNotMatch(markdown('| A | B |\n| --- |\nhello'), /<table>/);
});

test('ordered and unordered lists retain one level of nesting and a non-default start', () => {
  assert.equal(markdown('2. A\n   - a\n   - b\n3. B\n\n- C\n  1. d\n- E'),
    '<ol start="2"><li>A<ul><li>a</li><li>b</li></ul></li><li>B</li></ol><ul><li>C<ol><li>d</li></ol></li><li>E</li></ul>');
});

test('headings, quotes, paragraphs and inline emphasis never parse code or intraword underscores', () => {
  const html = markdown('# 甲\n## 乙\n### 丙\n> **重点** *斜体* _italic_ ~~删除~~\n> `**code**`\n---\nfoo_bar_baz\n\n下一段');
  assert.equal(html, '<h1>甲</h1><h2>乙</h2><h3>丙</h3><blockquote><p><strong>重点</strong> <em>斜体</em> <em>italic</em> <del>删除</del>\n<code>**code**</code></p></blockquote><hr><p>foo_bar_baz</p><p>下一段</p>');
});

test('streaming fences are literal until closed; diff and code preserve whitespace and escape content', () => {
  const partial = '```js\n  **x**<b>&\n';
  assert.equal(markdown(partial), '<p>```js\n  **x**&lt;b&gt;&amp;\n</p>');
  const code = markdown(partial + '```\n\n```diff\n-<a>\n+new\n same\n```');
  assert.equal(code.match(/class="codeBlock"/g).length, 2);
  assert.match(code, />js<\/span><button [^>]*data-do="copy-code"/);
  assert.match(code, /<code>  \*\*x\*\*&lt;b&gt;&amp;<\/code>/);
  assert.match(code, /<span class="diffDel">-&lt;a&gt;<\/span>\n<span class="diffAdd">\+new<\/span>\n same/);
});

test('no raw HTML, unsafe schemes, credentials, protocol-relative URLs or quote breakout', () => {
  const html = markdown('<img onerror="oops">\n[x](JaVaScRiPt:alert(1)) [a](data:text/html,hi) [b](//bad) [c](https://u:p@example.org)\n' +
    '[<img>](readme.md" autofocus onfocus="oops) [safe](https://example.org/?a=1&b="x")\n```x"><img\n</code><script>\n```');
  assert.doesNotMatch(html, /<img|<script|" autofocus|javascript:|data:text|u:p@|href="\/\//i);
  assert.match(html, /&lt;img onerror=&quot;oops&quot;&gt;/);
  assert.match(html, /data-path="readme.md&quot; autofocus onfocus=&quot;oops"/);
  assert.match(html, /href="https:\/\/example.org\/\?a=1&amp;b=%22x%22" target="_blank" rel="noreferrer noopener"/);
  assert.equal((html.match(/data-do="file"/g) || []).length, 1);
  assert.match(markdown('[提纲](file:///tmp/提纲.md)'), /data-do="file" data-path="file:\/\/\/tmp\/提纲.md"/);
});

function session() {
  return { id: 's', running: true, status: 'working', messages: [
    { role: 'user', text: '测试', at: 1000 }, { role: 'assistant', at: 1000, text: '', parts: [] },
  ] };
}

test('unmounted delta: text → tool → text; break, late keyed results, usage and stop', () => {
  const s = session(), m = s.messages[1];
  const transcript = createTranscript({ session: () => s });
  const events = [
    { type: 'text', text: '先' }, { type: 'text', text: '读' },
    { type: 'tool_start', name: 'Read', key: 'r' }, { type: 'tool_input', key: 'r', target: 'a.md' },
    { type: 'text', text: '再写' }, { type: 'tool_end', key: 'r', output: '<ok>' },
    { type: 'break' }, { type: 'break' }, { type: 'text', text: '结果' },
    { type: 'thinking', key: 0 }, { type: 'thinking_delta', key: 0, text: '想' },
    { type: 'thinking_end', key: 0 }, { type: 'thinking_delta', key: 0, text: '过期' },
    { type: 'tool_end', key: 'orphan', error: true }, { type: 'tool_start', name: 'Bash', key: 'b' },
    { type: 'usage', usage: { input: 7 } }, { type: 'complete', stopped: true, at: 9400 },
  ];
  events.forEach(e => transcript.delta('s', { at: 2000, ...e }));
  assert.equal(m.text, '先读\n\n再写\n\n结果');
  assert.deepEqual(m.parts.map(p => p.kind), ['text', 'tool', 'text', 'text', 'thinking', 'tool', 'tool']);
  assert.deepEqual(m.parts[1], { kind: 'tool', key: 'r', name: 'Read', at: 2000, target: 'a.md', end: 2000, output: '<ok>' });
  assert.equal(m.parts[4].text, '想');
  assert.equal(m.parts[5].error, true);
  assert.equal(m.parts[5].end, 2000);
  assert.equal(m.parts[6].interrupted, true);
  assert.equal(m.end, 9400);
  assert.equal(m.usage.input, 7);
  assert.equal(s.running, false);
  assert.match(turnHTML(m, false, true), /中断于 8s.*已中断/s);
});

test('parts, UTF-8 payloads and targets stay bounded without splitting a character', () => {
  const s = session(), m = s.messages[1], text = '山🌿'.repeat(3000);
  reduceEvent(s, { type: 'thinking', key: 0 });
  reduceEvent(s, { type: 'thinking_delta', key: 0, text });
  reduceEvent(s, { type: 'tool_start', key: 'a', name: 'Edit' });
  reduceEvent(s, { type: 'tool_input', key: 'a', target: text, edit: { old: text, new: text } });
  reduceEvent(s, { type: 'tool_end', key: 'a', output: text });
  const [thought, tool] = m.parts;
  assert.equal(Array.from(tool.target).length, 200);
  for (const [value, limit] of [[thought.text, 8192], [tool.edit.old, 2048], [tool.edit.new, 2048], [tool.output, 4096]]) {
    assert.ok(Buffer.byteLength(value) <= limit && Buffer.byteLength(value) > limit - 4);
    assert.equal(Buffer.from(value).toString(), value);
  }
  for (let key = 1; key <= 3000; key++) reduceEvent(s, { type: 'thinking', key });
  reduceEvent(s, { type: 'text', text: '溢出' });
  assert.equal(m.parts.length, 3000);
  assert.equal(m.text, '');
});

test('repeated keys pair last unfinished tool, not thinking; grouped runs stay between text segments', () => {
  const s = session(), m = s.messages[1];
  const send = (type, args) => reduceEvent(s, { type, at: 2000, key: 'same', ...args });
  assert.match(turnHTML(m, true, true), /工作中 .*处理中/);
  send('thinking'); send('thinking_end');
  send('text', { text: '开始' });
  send('tool_start', { name: 'Read', target: 'story.md' });
  send('tool_start', { name: 'Bash', target: 'pwd' });
  send('tool_end', { output: '目录' });
  send('tool_end', { output: '内容' });
  send('tool_start', { name: 'Edit' });
  send('tool_input', { target: 'story.md', edit: { old: '<旧>', new: '新' } });
  send('tool_end'); send('text', { text: '完成' });
  const html = turnHTML(m, true, true);
  assert.match(html, /思考了 0s.*开始.*读取 1 个文件、运行 1 条命令、编辑 1 个文件.*story.md.*内容.*pwd.*目录.*-&lt;旧&gt;.*\+新.*完成/s);
  assert.doesNotMatch(html, /<details class="reasoning"|class="turnWork"/);
  send('complete', { at: 67000, stopped: false });
  assert.match(turnHTML(m, false, true), /工作了 1m 6s.*<\/details><div class="answer"><p>完成<\/p>.*copy-message.*<time>\d\d:\d\d/s);
});

test('error categories, reset windows, escaped details and retry only on latest failure', () => {
  const s = session(), m = s.messages[1];
  reduceEvent(s, { type: 'error', at: 3000, text: 'usage limit: Try again in ~223 min\n<img>' });
  const html = turnHTML(m, false, true);
  assert.match(html, /2s 后失败.*额度用完.*3h43m 后可用.*data-do="retry".*详情.*&lt;img&gt;/s);
  assert.doesNotMatch(turnHTML(m, false, false), /data-do="retry"/);
  assert.match(turnHTML({ ...m, error: '429', agent: 'pi' }, false, true, [
    { agent: 'claude', remaining: 0, until: Date.now() + 9000000 },
    { agent: 'pi', remaining: 75, until: Date.now() + 60000 },
    { agent: 'pi', remaining: 0, until: Date.now() + 7199000 },
  ]), /2h 后可用/);
  for (const [error, label] of [['401', '未登录'], ['未安装', '未安装'], ['timeout', '运行超时'], ['中断', '运行中断'], ['oops', '运行失败']]) {
    assert.ok(turnHTML({ ...m, error }, false, true).includes(`<strong>${label}</strong>`));
  }
});

test('legacy steps, board, assembly and attachment paths stay readable and escaped', () => {
  const old = { role: 'assistant', at: 1000, text: '**结果**', steps: [{ type: 'tool_start', name: 'Read', at: 1000, end: 3000 }] };
  assert.match(turnHTML(old, false, true), /工作了 2s.*读取 1 个文件.*<strong>结果<\/strong>/);
  assert.match(turnHTML({ ...old, board: { version: 2 }, assembly: '本轮装配：字幕校对' }, false, true), /字幕校对.*data-do="boards" data-version="2"/);
  assert.match(turnHTML({ role: 'user', text: '<x>', files: ['<path>'] }), /copy-message.*&lt;x&gt;.*&lt;path&gt;/);
});
