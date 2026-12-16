#!/usr/bin/env node
// Offline fixtures only: the tool calls below are data, never executed.
import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
let prompt = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) prompt += chunk;
const args = process.argv.slice(2), codex = args[0] === 'exec', pi = args.includes('--mode');
const flag = name => args.includes(name) ? args[args.indexOf(name) + 1] : null;
const id = (codex ? args.includes('resume') && args.at(-2) : flag(pi ? '--session' : '--resume')) || randomUUID();
const model = flag(codex ? '-m' : '--model');
const emit = j => process.stdout.write(JSON.stringify(j) + '\n');
const stream = event => emit({ type: 'stream_event', event });
const delta = (type, delta) => emit({ type: 'message_update', assistantMessageEvent: { type, contentIndex: 0, delta } });
const item = (type, value) => emit({ type: 'item.' + type, item: value });
const message = text => {
  if (codex) item('completed', { type: 'agent_message', id: randomUUID(), text });
  else if (pi) delta('text_delta', text);
  else stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } });
};
function tool(key, name, input, result) {
  if (pi) emit({ type: 'tool_execution_start', toolCallId: key, toolName: name, args: input });
  else if (codex) item('started', { type: 'command_execution', id: key, command: input.command || `cat ${input.file_path}` });
  else {
    stream({ type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: key, name, input: {} } });
    stream({ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } });
    stream({ type: 'content_block_stop', index: 2 });
  }
  return () => {
    const content = [{ type: 'text', text: result }];
    if (pi) emit({ type: 'tool_execution_end', toolCallId: key, toolName: name, result: { content } });
    else if (codex) item('completed', { type: 'command_execution', id: key, aggregated_output: result, exit_code: 0 });
    else emit({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: key, content }] } });
  };
}
if (codex) emit({ type: 'thread.started', thread_id: id });
else if (pi) emit({ type: 'session', id });
else emit({ type: 'system', subtype: 'init', session_id: id, model });
if (prompt.includes('额度') || prompt.includes('401')) {
  const error = prompt.includes('额度') ? 'usage limit reached. Try again in ~223 min' : '401 Unauthorized (offline demo)';
  if (codex) emit({ type: 'turn.failed', error: { message: error } });
  else if (pi) {
    emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: error } });
    emit({ type: 'agent_end' });
  } else emit({ type: 'result', subtype: 'error_during_execution', is_error: true, result: error });
  process.exitCode = 1;
} else {
  const files = await readdir('.'), file = files.find(f => f.endsWith('.md')) ?? '拍摄提纲.md';
  if (!codex && !pi) stream({ type: 'message_start' });
  if (prompt.startsWith('为 ') && prompt.includes('交付选题。')) {
    const { assets } = JSON.parse(prompt.split('\n').at(-1));
    message(JSON.stringify({ items: [{ title: '晨雾散去前，能拍清石桥的倒影吗？',
      evidence: '山间放映室的清晨照片里，雾散后桥影才清晰。', missing: '同一机位的雾中画面',
      assets: assets.filter(a => a.title.includes('山间清晨.png')).slice(0, 1) }] }));
  } else if (prompt.startsWith('为 ') && prompt.includes('交付复盘。')) {
    message('样本不足，暂时无法比较。');
  } else if (/^你是(选题|复盘|运营) Bot。/.test(prompt)) {
    const question = prompt.split('用户：').at(-1);
    if (question.includes('改成每天')) message('PLAN {"frequency":"daily","time":"08:00"}');
    else if (prompt.startsWith('你是运营 Bot。')) {
      message('**抖音**《雨停后的石桥》已发布，《池塘边的芦苇》还在审核。');
      await wait(500); message('\n\n快手需要重新登录。');
    } else {
      const issue = prompt.includes('交付资料');
      message(issue ? '先把相机固定在桥下游，镜头对准水面。' : '今天可以拍 **晨雾里的石桥**。');
      await wait(question.includes('今天有什么能拍的') ? 5000 : 650);
      message(issue ? '\n\n雾散前后各拍十秒，保持构图不变，剪在一起对比倒影。' : '\n\n1. 先拍水面，只留倒影。\n2. 风吹散雾时，慢慢抬镜露出石桥。');
    }
  } else if (prompt.includes('长输出')) {
    const start = Date.now();
    for (let n = 1; n <= 1500; n++) {
      const line = `${n}. 晨雾散去，石桥露出。\n`;
      if (codex) item('completed', { type: 'agent_message', id: `line-${n}`, text: line });
      else message(line);
      await wait(Math.max(0, start + n * 19 - Date.now()));
    }
  } else {
    const thought = '核对镜头顺序和时长。';
    if (pi) { delta('thinking_start'); delta('thinking_delta', thought); delta('thinking_end'); }
    else if (codex) item('completed', { type: 'reasoning', id: 'plan', text: thought });
    else {
      stream({ type: 'content_block_start', index: 1, content_block: { type: 'thinking' } });
      stream({ type: 'content_block_delta', index: 1, delta: { type: 'thinking_delta', thinking: thought } });
      stream({ type: 'content_block_stop', index: 1 });
    }
    const first = '先核对拍摄提纲。';
    message(first);
    const slow = prompt.includes('慢');
    for (let n = 0; n < (slow ? 5 : 2); n++) {
      if (slow && n) await wait(2000);
      const finish = n === 0 ? tool('read', 'Read', { file_path: file }, '开场拍晨雾，结尾回到石桥。') :
        tool('bash-' + n, 'Bash', { command: 'ls -1' }, files.join('\n'));
      await wait(slow ? 2000 : 750);
      finish();
    }
    if (slow) await wait(2000);
    if (!codex && !pi) {
      emit({ type: 'assistant', message: { content: [{ type: 'text', text: first }] } });
      stream({ type: 'message_start' });
    }
    const selected = ['--model', '-m', '--effort', '--thinking', '-c'].flatMap(k => flag(k) ? [k, flag(k)] : []);
    const paragraphs = [
      `**离线演示回复**\n\n收到「${prompt.trim().slice(0, 48)}」。`,
      files.map(x => x.endsWith('.md') ? `[${x}](${x})` : '`' + x + '`').join('、'),
      '| 镜头 | 时长 |\n| :--- | ---: |\n| 晨雾 | 4s |\n| 石桥 | 6s |',
      '```diff\n- 远山 3s\n+ 晨雾 4s\n```', '```js\nconst duration = 4 + 6;\n```',
      selected.length ? '`' + selected.join(' ') + '`' : '',
    ].filter(Boolean);
    const answer = paragraphs.join('\n\n');
    if (codex) message(answer);
    else for (const [i, p] of paragraphs.entries()) { message((i ? '\n\n' : '') + p); await wait(150); }
    if (!codex && !pi) emit({ type: 'assistant', message: { content: [{ type: 'text', text: answer }] } });
  }
  emit(codex ? { type: 'turn.completed' } : pi ? { type: 'agent_end' } : { type: 'result', subtype: 'success' });
}
