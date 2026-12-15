import test from 'node:test';
import assert from 'node:assert/strict';
import { args, decoder, redact } from '../src/workbench-agents.mjs';
import { reduceEvent } from '../src/workbench.mjs';
import { reduceEvent as client } from '../app/workbench/transcript.js';

function fixture(agent) {
  const events = [], parse = decoder(agent, event => events.push(event), '/project');
  return { events, rows: (...rows) => rows.forEach(j => parse(JSON.parse(JSON.stringify(j)))) };
}
function compare(events) {
  const s = { running: true, messages: [{ role: 'assistant', text: '', parts: [] }] }, ui = structuredClone(s);
  for (const event of events) {
    const e = { at: 2000, ...event };
    reduceEvent(s, e);
    client(ui, e);
    assert.deepEqual(s, ui);
  }
  return s.messages[0];
}
test('WP2 shared reducer fixture: late tool, orphan, break and interrupt', () => {
  const m = compare([
    { type: 'text', text: '先' }, { type: 'text', text: '读' },
    { type: 'tool_start', name: 'Read', key: 'r' }, { type: 'tool_input', key: 'r', target: 'a.md' },
    { type: 'text', text: '再写' }, { type: 'tool_end', key: 'r', output: '<ok>' },
    { type: 'break' }, { type: 'break' }, { type: 'text', text: '结果' },
    { type: 'thinking', key: 0 }, { type: 'thinking_delta', key: 0, text: '想' },
    { type: 'thinking_end', key: 0 }, { type: 'thinking_delta', key: 0, text: '过期' },
    { type: 'tool_end', key: 'orphan', error: true }, { type: 'tool_start', name: 'Bash', key: 'b' },
    { type: 'usage', usage: { input: 7 } }, { type: 'complete', stopped: true, at: 9400 },
  ]);
  assert.equal(m.text, '先读\n\n再写\n\n结果');
  assert.deepEqual(m.parts.map(p => p.kind), ['text', 'tool', 'text', 'text', 'thinking', 'tool', 'tool']);
  assert.equal(m.parts.at(-1).interrupted, true);
  assert.equal(m.end, 9400);
});
test('Claude: fragmented input, early full tool, no duplicate text, edit diff and redacted results', () => {
  const { rows, events } = fixture('claude');
  const stream = (type, index, data) => ({ type: 'stream_event', event: { type, index, ...data } });
  const tool = { type: 'tool_use', name: 'Edit', id: 'e' };
  const input = { file_path: '/project/a.md', old_string: '旧', new_string: '新' };
  const json = JSON.stringify(input);
  rows(stream('message_start'), stream('content_block_start', 0, { content_block: { type: 'thinking' } }),
    stream('content_block_delta', 0, { delta: { type: 'thinking_delta', thinking: '检查' } }), stream('content_block_stop', 0),
    stream('content_block_delta', 1, { delta: { type: 'text_delta', text: '开始' } }),
    stream('content_block_start', 2, { content_block: tool }),
    stream('content_block_delta', 2, { delta: { type: 'input_json_delta', partial_json: json.slice(0, 8) } }),
    stream('content_block_delta', 2, { delta: { type: 'input_json_delta', partial_json: json.slice(8) } }),
    stream('content_block_stop', 2), { type: 'assistant', message: { content: [{ type: 'text', text: '开始' }, { ...tool, input }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'e', is_error: true,
      content: [{ type: 'text', text: '密码' }, { type: 'text', text: 'client_secret=fixture' }] }] } },
    stream('message_start'), { type: 'assistant', message: { content: [{ type: 'text', text: '结束' }] } });
  assert.equal(events.filter(e => e.type === 'tool_input').length, 1);
  assert.ok(events.some(e => e.type === 'break'));
  const m = compare(events);
  assert.equal(m.text, '开始\n\n结束');
  assert.equal(m.parts[0].text, '检查');
  assert.deepEqual(m.parts[2].edit, { old: '旧', new: '新' });
  assert.equal(m.parts[2].target, 'a.md');
  assert.equal(m.parts[2].output, '密码\n[已隐藏]');
  assert.ok(m.parts[2].error);
  rows(stream('content_block_start', 5, { content_block: { ...tool, id: 'b' } }),
    { type: 'assistant', message: { content: [{ ...tool, id: 'b', input }] } });
  assert.equal(events.at(-1).target, 'a.md');
});
test('Codex: cumulative reasoning, separate messages, completed-only change, query, Bash exit status', () => {
  const { rows, events } = fixture('codex');
  const done = item => ({ type: 'item.completed', item });
  rows({ type: 'item.started', item: { type: 'reasoning', id: 'r', text: '查' } },
    done({ type: 'reasoning', id: 'r', text: '查看' }), done({ type: 'agent_message', id: 'a', text: '一' }),
    done({ type: 'agent_message', id: 'b', text: '二' }),
    done({ type: 'file_change', id: 'file', changes: [{ path: '/project/文档' }, { path: 'src/a' }] }),
    done({ type: 'web_search', id: 'web', query: 'query' }),
    { type: 'item.started', item: { type: 'command_execution', id: 'cmd', command: 'pwd' } },
    done({ type: 'command_execution', id: 'cmd', exit_code: 1, aggregated_output: 'failed' }), { type: 'turn.completed' });
  const m = compare(events);
  assert.equal(m.text, '一\n\n二');
  assert.equal(m.parts[0].text, '查看');
  assert.deepEqual(m.parts.slice(-3).map(p => p.target), ['文档, src/a', 'query', 'pwd']);
  assert.equal(m.parts.at(-1).output, 'failed');
  assert.equal(m.parts.at(-1).error, true);
});
test('Pi: retry, thinking, UTF-8 limits and final failure', () => {
  const { rows, events } = fixture('pi'), text = '🌿山'.repeat(3000);
  const failure = { type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: 'offline' } };
  rows(failure, { type: 'agent_end', willRetry: true }, ...['thinking_start', 'thinking_delta', 'thinking_end'].map(type =>
    ({ type: 'message_update', assistantMessageEvent: { type, delta: text, contentIndex: 1 } })),
    { type: 'tool_execution_start', toolCallId: 't', toolName: 'edit', args: { path: text, oldText: text, newText: text } },
    { type: 'tool_execution_end', toolCallId: 't', result: { content: [{ type: 'text', text }] } },
    { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } }, { type: 'agent_end' });
  assert.ok(!events.some(e => e.type === 'error'));
  const [thinking, tool] = compare(events).parts;
  assert.equal(Array.from(tool.target).length, 200);
  for (const [v, n] of [[thinking.text, 8192], [tool.edit.old, 2048], [tool.edit.new, 2048], [tool.output, 4096]]) {
    assert.ok(Buffer.byteLength(v) <= n && Buffer.byteLength(v) > n - 4);
    assert.equal(Buffer.from(v).toString(), v);
  }
  rows(failure, { type: 'agent_end' });
  assert.equal(events.at(-1).type, 'error');
  rows(failure, { type: 'agent_end', willRetry: true }, { type: 'auto_retry_end', success: true }, { type: 'agent_end' });
  assert.equal(events.at(-1).type, 'complete');
});
test('driver flags and credential projection', () => {
  assert.deepEqual(args('claude', null, { model: 'opus', effort: 'high' }).slice(-4), ['--model', 'opus', '--effort', 'high']);
  assert.deepEqual(args('codex', 'r', { model: 'm', effort: 'low' }).slice(-6), ['-m', 'm', '-c', 'model_reasoning_effort="low"', 'r', '-']);
  assert.deepEqual(args('pi', null, { model: 'm', effort: 'off' }).slice(-4), ['--model', 'm', '--thinking', 'off']);
  assert.equal(redact('docs/task-plan.md'), 'docs/task-plan.md');
  for (const value of ['{"access_token":"fixture","secret":"fixture"}', 'AWS_SECRET_ACCESS_KEY=fixture',
    '"api_key": "fixture"', 'https://person:fixture@localhost', 'Basic fixture', 'Authorization: Bearer fixture',
    'ghp_fixture', 'gho_fixture', 'sk-fixture', 'github_pat_fixture', 'client_secret=fixture']) {
    assert.doesNotMatch(redact(value), /fixture/);
  }
});
