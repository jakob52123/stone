import path from 'node:path';
import { registry } from './wb-acp-agents.mjs';

// Orca v1.4.304 structured-agent-runtime-registrations.ts: native first, ACP otherwise.
const native = ['claude', 'codex', 'pi'];
export const usesACP = agent => !native.includes(agent);
import { homedir } from 'node:os';
import { accessSync, constants, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function installed(demo) {
  if (demo) {
    const stub = fileURLToPath(new URL('../scripts/app-demo-agent.mjs', import.meta.url));
    return { claude: stub, codex: stub, pi: stub };
  }
  const found = {};
  const dirs = [
    ...(process.env.PATH || '').split(path.delimiter),
    path.join(homedir(), '.local/bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ].filter((x) => path.isAbsolute(x));
  const drivers = [...native.map(id => ({ id, bin: id })), ...registry.filter(a => usesACP(a.id))];
  for (const { id: key, bin } of drivers) {
    for (const dir of dirs) {
      const f = path.join(dir, bin);
      try {
        accessSync(f, constants.X_OK);
        if (!statSync(f).isFile()) continue;
        found[key] = usesACP(key) ? process.execPath : f;
        break;
      } catch {}
    }
  }
  return found;
}

// NativeChatModelCombobox.tsx / NativeChatEffortSlider.tsx (Orca v1.4.304):
// advertise discrete stops per driver. No CLI has a separate show-thinking flag.
// Orca v1.4.304 native-chat-model-description.ts + zh.json: only canonical Claude IDs.
const descriptions = { sonnet: '高效处理日常任务', opus: '最适合日常复杂任务', haiku: '快速回答的最快选择' };
const models = rows => rows.map(([id, label]) => ({ id, label, ...(descriptions[id] && { description: descriptions[id] }) }));
export const choices = {
  claude: { models: models([['sonnet', 'Sonnet'], ['opus', 'Opus'], ['haiku', 'Haiku']]),
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
  codex: { models: models([['gpt-5.4', 'GPT-5.4'], ['gpt-5.3-codex', 'GPT-5.3 Codex'], ['gpt-5.4-mini', 'GPT-5.4 mini']]),
    efforts: ['low', 'medium', 'high', 'xhigh'] },
  pi: { models: models([['claude-sonnet', 'Sonnet'], ['claude-opus', 'Opus'], ['gpt-5.4', 'GPT-5.4']]),
    efforts: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] },
};

export function args(agent, id, { model, effort } = {}) {
  if (usesACP(agent)) return [fileURLToPath(new URL('./workbench-gemini.mjs', import.meta.url)), agent, ...(id ? [id] : [])];
  const select = model ? [agent === 'codex' ? '-m' : '--model', model] : [];
  if (agent === 'claude') return [
    '-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--permission-mode', 'bypassPermissions', ...select, ...(effort ? ['--effort', effort] : []),
    ...(id ? ['--resume', id] : []),
  ];
  if (agent === 'codex') return [
    'exec', ...(id ? ['resume'] : []), '--json', '--dangerously-bypass-approvals-and-sandbox',
    '--skip-git-repo-check', ...select, ...(effort ? ['-c', `model_reasoning_effort="${effort}"`] : []),
    ...(id ? [id] : []), '-',
  ];
  return ['-p', '--mode', 'json', ...select, ...(effort ? ['--thinking', effort] : []), ...(id ? ['--session', id] : [])];
}

export function redact(value) {
  return String(value ?? '')
    .replace(/(\/\/)[^\s/@]+@/g, '$1[已隐藏]@')
    .replace(/\b(?:Bearer|Basic)\s+[^\s,;"']+/gi, '[已隐藏]')
    .replace(/(?:["']?\b[\w-]{0,120}(?:token|secret|password|passwd|cookie|authorization|key)["']?\s*[:=]\s*)(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\r\n]+)/gi, '[已隐藏]')
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_|xox[abpr]-|ya29\.)[\w.-]+|AIza[\w-]{20,}|AKIA[A-Z0-9]{16}/gi, '[已隐藏]');
}
const encoder = new TextEncoder();
export function bounded(text, bytes) {
  if (text.length * 3 <= bytes) return text;
  return text.slice(0, encoder.encodeInto(text, new Uint8Array(bytes)).read);
}
const target = value => Array.from(redact(value).slice(0, 400)).slice(0, 200).join('');
const output = value => {
  const content = value?.content ?? value;
  const text = Array.isArray(content) ? content.filter(x => x?.type === 'text').map(x => x.text).join('\n') : content;
  return typeof text === 'string' ? { output: bounded(redact(text), 4096) } : {};
};
function relative(file, root) {
  if (!root || typeof file !== 'string' || !path.isAbsolute(file)) return file;
  const p = path.relative(root, file);
  return p === '..' || p.startsWith('../') ? file : p || '.';
}
function toolInput(name, input, root) {
  if (!input || typeof input !== 'object') return;
  const kind = name.toLowerCase();
  const field = { bash: 'command', grep: 'pattern', glob: 'pattern', webfetch: 'url', websearch: 'query', task: 'description' }[kind];
  const file = ['read', 'write', 'edit', 'notebookedit'].includes(kind);
  const value = (file ? relative(input.file_path ?? input.path ?? input.notebook_path, root) : input[field]) ??
    Object.values(input).find(x => typeof x === 'string');
  if (typeof value !== 'string') return;
  const data = { target: target(value) };
  if (kind === 'edit') {
    const edit = input.edits?.[0] ?? input;
    const old = edit.old_string ?? edit.oldText, next = edit.new_string ?? edit.newText;
    if (typeof old === 'string' && typeof next === 'string') {
      data.edit = { old: bounded(redact(old), 2048), new: bounded(redact(next), 2048) };
    }
  }
  return data;
}

// Only projected, sanitized fields leave the decoder. Never forward raw tool arguments.
export function decoder(agent, emit, cwd) {
  const blocks = new Map(), tools = new Map(), cumulative = new Map();
  let partial = false, written = false, lastMessage, piError;
  const send = (type, data = {}) => emit({ type, ...data });
  const keyOf = id => redact(id).slice(0, 256);
  const session = id => {
    if (typeof id === 'string' && /^[a-zA-Z0-9][\w-]{0,127}$/.test(id) && redact(id) === id) send('session', { id });
  };
  const usage = obj => {
    if (obj) send('usage', { usage: Object.fromEntries(Object.entries(obj).filter(([k, v]) => Number.isFinite(v) && redact(k) === k)) });
  };
  const error = msg => send('error', { text: redact(msg || 'CLI 未返回错误详情') });
  const text = value => {
    if (typeof value !== 'string' || !value) return;
    written = true;
    send('text', { text: redact(value) });
  };
  const start = (id, name, target) => {
    const key = keyOf(id);
    if (tools.has(key)) return;
    name = redact(name || '工具').slice(0, 160);
    tools.set(key, { name });
    send('tool_start', { key, name, ...(target != null ? { target } : {}) });
    if (['AskUserQuestion', 'request_user_input', 'ask_question'].includes(name)) send('needs_user', { key, text: '等待选择' });
  };
  const input = (id, value) => {
    const key = keyOf(id), tool = tools.get(key);
    if (!tool) return;
    const data = toolInput(tool.name, value, cwd);
    if (!data || JSON.stringify(data) === tool.last) return;
    tool.last = JSON.stringify(data);
    send('tool_input', { key, ...data });
  };
  const end = (id, result, failed) => {
    const key = keyOf(id);
    send('tool_end', { key, ...output(result), ...(failed ? { error: true } : {}) });
    tools.delete(key);
  };
  const thought = (id, value) => {
    if (value) send('thinking_delta', { key: keyOf(id), text: bounded(redact(value), 8192) });
  };
  function claude(j) {
    if (j.type === 'system' && j.subtype === 'init') {
      session(j.session_id);
      if (typeof j.model === 'string') send('model', { name: redact(j.model) });
    }
    if (j.type === 'rate_limit_event') {
      const r = j.rate_limit_info, period = { five_hour: '5h', seven_day: '周' }[r?.rateLimitType];
      if (period && Number.isFinite(r.utilization) && r.utilization >= 0 && r.utilization <= 1 && Number.isFinite(r.resetsAt)) {
        send('quota', { period, remaining: Math.round((1 - r.utilization) * 100), until: r.resetsAt * 1000 });
      }
    }
    const e = j.event ?? j, d = e.delta, key = keyOf(e.index);
    if (e.type === 'message_start') {
      if (written) send('break');
      partial = false;
      blocks.clear();
    }
    if (e.type === 'content_block_start') {
      const b = e.content_block;
      blocks.set(e.index, { type: b.type, id: b.id, json: '' });
      if (b.type === 'thinking') { send('thinking', { key }); thought(key, b.thinking); }
      if (b.type === 'tool_use') { start(b.id, b.name); input(b.id, b.input); }
    }
    const block = blocks.get(e.index);
    if (d?.type === 'text_delta') { partial = true; text(d.text); }
    if (d?.type === 'thinking_delta') thought(key, d.thinking ?? d.text);
    if (d?.type === 'input_json_delta' && block) block.json += d.partial_json;
    if (e.type === 'content_block_stop' && block) {
      if (block.type === 'thinking') send('thinking_end', { key });
      if (block.json) {
        let value;
        try { value = JSON.parse(block.json); } catch { /* The full assistant message may still supply it. */ }
        input(block.id, value);
        block.json = '';
      }
    }
    if (j.type === 'assistant') {
      for (const [index, b] of (j.message?.content || []).entries()) {
        if (b.type === 'text' && !partial) text(b.text);
        if (b.type === 'tool_use') { start(b.id, b.name); input(b.id, b.input); }
        if (b.type === 'thinking' && !blocks.size) {
          send('thinking', { key: String(index) }); thought(index, b.thinking); send('thinking_end', { key: String(index) });
        }
      }
      partial = false;
    }
    if (j.type === 'user') {
      for (const b of j.message?.content || []) if (b.type === 'tool_result') end(b.tool_use_id, b.content, b.is_error);
    }
    if (j.type === 'result') {
      if (j.permission_denials?.length) send('needs_user', { text: '工具未获许可' });
      usage(j.usage);
      if (j.is_error || j.subtype !== 'success') error(j.result || j.errors?.join('; ') || j.subtype);
      else send('complete');
    }
  }
  function codex(j) {
    if (j.type === 'thread.started') session(j.thread_id);
    const i = j.item, done = j.type === 'item.completed';
    if (i?.type === 'agent_message' || i?.type === 'reasoning') {
      const key = keyOf(i.id), old = cumulative.get(i.id) || '', value = i.text ?? old;
      const delta = value.startsWith(old) ? value.slice(old.length) : value;
      if (i.type === 'agent_message') {
        if (written && lastMessage !== i.id) send('break');
        lastMessage = i.id;
        text(delta);
      } else {
        if (!cumulative.has(i.id)) send('thinking', { key });
        thought(key, delta);
        if (done) send('thinking_end', { key });
      }
      cumulative.set(i.id, value);
    } else if (i && i.type !== 'error') {
      const name = { command_execution: 'Bash', file_change: 'Edit', web_search: 'WebSearch' }[i.type] || i.tool || i.type;
      const value = i.command ?? i.query ?? i.changes?.map(c => relative(c.path, cwd)).join(', ');
      const key = keyOf(i.id);
      if (!tools.has(key)) start(i.id, name, value == null ? undefined : target(value));
      else if (value != null) send('tool_input', { key, target: target(value) });
      if (done) end(i.id, i.aggregated_output ?? i.result, i.status === 'failed' || i.exit_code != null && i.exit_code !== 0);
    }
    if (j.type === 'turn.completed') { usage(j.usage); send('complete'); }
    if (j.type === 'turn.failed' || j.type === 'error') error(j.error?.message || j.message);
  }
  function pi(j) {
    if (j.type === 'session') session(j.id);
    const e = j.assistantMessageEvent, key = keyOf(e?.contentIndex);
    if (e?.type === 'text_delta') { partial = true; text(e.delta); }
    if (e?.type === 'thinking_start' || e?.type === 'thinking_end') send(e.type === 'thinking_start' ? 'thinking' : 'thinking_end', { key });
    if (e?.type === 'thinking_delta') thought(key, e.delta);
    if (j.type === 'message_end' && j.message?.role === 'assistant') {
      if (!partial) for (const b of j.message.content || []) if (b.type === 'text') text(b.text);
      partial = false;
      usage(j.message.usage);
      if (typeof j.message.model === 'string') send('model', { name: redact(j.message.model) });
      piError = j.message.stopReason === 'error' ? j.message.errorMessage || 'Agent 失败' : null;
    }
    if (j.type === 'tool_execution_start') { start(j.toolCallId, j.toolName); input(j.toolCallId, j.args); }
    if (j.type === 'tool_execution_end') end(j.toolCallId, j.result, j.isError);
    if (j.type === 'auto_retry_end') {
      if (j.success) piError = null;
      else if (j.success === false) {
        piError = j.finalError || piError || '重试失败';
        error(piError);
      }
    }
    if (j.type === 'agent_end' && !j.willRetry) piError ? error(piError) : send('complete');
  }
  function acp(e) {
    if (e.type === 'session') return session(e.id);
    if (e.type === 'usage') return usage(e.usage);
    if (e.type === 'error') return error(e.text);
    if (e.type === 'text') return text(e.text);
    if (e.type === 'tool_start') return start(e.key, e.name);
    if (e.type === 'tool_end') return end(e.key, e.output, e.error);
    if (e.type === 'needs_user') return send(e.type, { key: keyOf(e.key), text: redact(e.text) });
    if (e.type === 'thinking' || e.type === 'thinking_end') return send(e.type, { key: keyOf(e.key) });
    if (e.type === 'complete') send(e.type);
  }
  return usesACP(agent) ? acp : { claude, codex, pi }[agent];
}
