#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
const args = process.argv.slice(2), input = readFileSync(0, 'utf8');
const agent = args[0] === 'exec' ? 'codex' : args.includes('--mode') ? 'pi' : 'claude';
const flag = agent === 'pi' ? '--session' : '--resume';
const resume = args.includes('resume') ? args.at(-2) : args.includes(flag) ? args[args.indexOf(flag) + 1] : null;
const id = resume || randomUUID();
appendFileSync('calls.jsonl', JSON.stringify({ agent, args, input, resume, id, pid: process.pid, home: process.env.AUTOPUB_HOME }) + '\n');
const emit = event => console.log(JSON.stringify(event));
if (resume && input.endsWith('失效')) {
  console.error(agent === 'pi' ? 'Invalid session id' : 'No conversation found with session ID: ' + resume);
  process.exit(1);
}
emit(agent === 'codex' ? { type: 'thread.started', thread_id: id } : agent === 'pi' ? { type: 'session', id }
  : { type: 'system', subtype: 'init', session_id: id });
const answer = text => emit(agent === 'codex' ? { type: 'item.completed', item: { type: 'agent_message', id: 'answer', text } }
  : agent === 'pi' ? { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: text } }
  : { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } });
if (/^为 .*交付选题/.test(input)) {
  answer(JSON.stringify({ items: [{ title: input.slice(2, 12) + ' 拍什么？', evidence: '实测', assets: [], missing: '机位' }] }));
} else if (input.endsWith('暂停计划')) {
  answer('PL'); answer('AN {"paused":true}');
} else {
  answer('O');
  if (input.endsWith('等一下')) for (let i = 0; i < 1000 && !existsSync('continue'); i++) await wait(25);
  answer(agent === 'codex' ? 'OK' : 'K');
}
emit(agent === 'codex' ? { type: 'turn.completed' } : agent === 'pi' ? { type: 'agent_end' } : { type: 'result', subtype: 'success' });
