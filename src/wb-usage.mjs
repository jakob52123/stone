import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';

// Orca v1.4.304: shared/{agent-session/conversation-context/agent-session-context-usage,
// native-chat/native-chat-context-usage-summary}.ts. Keep window and latest response
// separate: e.g. Claude can first disclose the window in its final result.
const facts = Symbol('context facts');
const count = n => Number.isSafeInteger(n) && n >= 0;
const validPercent = n => Number.isFinite(n) && n >= 0;
const windowOf = u => u?.windowTokens ?? u?.contextWindow ?? u?.context_window_size ??
  u?.context_window?.context_window_size ?? u?.context_window ?? u?.model_context_window ??
  u?.modelContextWindow;
const modelId = model => typeof model === 'string' ? model : model?.id;

function breakdown(categories, size) {
  if (!Array.isArray(categories)) return [];
  return categories.slice(0, 64).flatMap(row => {
    if (typeof row?.name !== 'string' || !row.name.trim() || !count(row.tokens) || !row.tokens) return [];
    const name = row.name.trim().slice(0, 80), tokens = row.tokens;
    if (row.deferred === true) return [{ name, tokens, deferred: true }];
    return [{ name, tokens, percentage: Math.round(tokens * 1000 / size) / 10 }];
  }).sort((a, b) => b.tokens - a.tokens);
}

function summary(state) {
  const { size, reading } = state;
  const result = { known: false };
  if (count(reading?.used) && count(size) && size > 0) {
    Object.assign(result, {
      known: true, usedTokens: reading.used, windowTokens: size,
      percentage: reading.used * 100 / size, estimated: reading.estimated,
      rows: breakdown(reading.categories, size),
    });
  } else if (validPercent(reading?.percentage)) {
    Object.assign(result, { known: true, usedTokens: null, windowTokens: null,
      percentage: reading.percentage, estimated: reading.estimated, rows: [] });
  }
  // Reducer-only metadata: never serialize incomplete readings, model ids or raw events.
  return Object.defineProperty(result, facts, { value: state });
}

function sum(input, ...extra) {
  if (!count(input) || !extra.every(n => n === undefined || count(n))) return null;
  return extra.reduce((a, n) => a + (n ?? 0), input);
}

function responseTokens(agent, usage) {
  if (agent === 'claude') {
    // The cache buckets are disjoint from input. Output wasn't read by the model.
    return sum(usage.input_tokens ?? usage.inputTokens,
      usage.cache_creation_input_tokens ?? usage.cacheCreationInputTokens,
      usage.cache_read_input_tokens ?? usage.cacheReadInputTokens);
  }
  if (agent === 'codex') {
    // cached_input_tokens and reasoning_output_tokens are already included.
    return usage.total_tokens ?? usage.totalTokens ?? sum(usage.input_tokens ?? usage.inputTokens,
      usage.output_tokens ?? usage.outputTokens);
  }
  if (agent === 'pi') {
    return usage.totalTokens ?? sum(usage.input, usage.cacheRead, usage.cacheWrite, usage.output);
  }
}

function unwrap(e) {
  if (e.type === 'event_msg') return e.payload ?? e.msg ?? {};
  if (e.type === 'stream_event' || e.type === 'event') return e.event ?? {};
  if (e.method === 'session/update') return e.params?.update ?? {};
  if (e.method === 'thread/tokenUsage/updated') return { type: 'token_count', info: e.params?.tokenUsage };
  return e;
}

function resets(kind, item) {
  return /^(auto_|context_)?compact(ion|ed)?(_.*)?$/.test(kind) ||
    /^(agent|model)_(switch(ed)?|change[ds]?)$/.test(kind) ||
    /^(session_|thread_)?(reopen(ed)?|reset|clear(ed)?|restart(ed)?|resumed?)$/.test(kind) ||
    ['agent', 'session', 'session_start', 'session_started', 'session_new', 'session_load', 'thread_started', 'init'].includes(kind) ||
    (kind === 'item_completed' && ['context_compaction', 'contextCompaction'].includes(item?.type));
}

/** Fold a single pane's CLI/ACP stream in order. Pass the previous return value unchanged. */
export function fromEvent(agent, event, prev) {
  const e = unwrap(event ?? {});
  if (event?.parent_tool_use_id || e.parent_tool_use_id) {
    return prev?.[facts]?.agent === agent ? prev : { known: false };
  }
  const type = e.sessionUpdate ?? (e.type === 'system' ? e.subtype : e.type) ?? e.method;
  const kind = String(type).replace(/[./-]/g, '_');
  const before = prev?.[facts];
  // Pi initializes streaming messages with zero counters. Only message_end is final.
  const message = (agent !== 'pi' || type === 'message_end') &&
    (e.message?.role === 'assistant' || ['assistant', 'message_start'].includes(type)) ? e.message : undefined;
  const model = modelId(message?.model ?? e.model ?? e.modelId ?? (type === 'model' ? e.name : undefined));
  const changed = !before || before.agent !== agent || (model && before.model !== model &&
    (before.model || before.reading && !message));
  const state = changed ? { agent } : { ...before };
  if (model) state.model = model;
  if (resets(kind, e.item) || (kind === 'model' && !model)) {
    return summary({ agent, model, size: windowOf(e) ?? windowOf(e.model) });
  }
  if (kind === 'turn_started') delete state.codexLast;
  const result = type === 'result';
  const windows = e.modelUsage ?? {};
  const models = Object.keys(windows);
  const spec = windows[state.model] ?? (!state.model && models.length === 1 ? windows[models[0]] : null);
  const last = e.info?.last_token_usage ?? e.info?.last ?? e.last_token_usage;
  const direct = e.contextUsage ?? e.context_window?.current_usage ??
    (e.context_window?.used_percentage != null ? e.context_window : null);
  const usage = direct ?? last ?? message?.usage ?? e.usage ??
    (['usage_update', 'usage', 'token_count', 'context_usage'].includes(type) ? e : undefined);
  const size = windowOf(usage) ?? usage?.size ?? windowOf(e.info) ?? windowOf(message) ??
    windowOf(message?.model) ?? windowOf(e.model) ?? windowOf(e) ?? windowOf(spec);
  if (size !== undefined) state.size = size;
  if (result && state.claudeMessage && !direct) {
    // result.usage bills all tool rounds; the last assistant message is the current window.
    delete state.claudeMessage;
    return summary(state);
  }
  if (kind === 'turn_completed' && state.codexLast && !direct) {
    // exec's turn-wide totals can include multiple tool calls, unlike last_token_usage.
    delete state.codexLast;
    return summary(state);
  }
  if (!usage || type === 'message_delta') return summary(state);
  if (usage.known === false) return summary({ agent, model });

  const used = usage.usedTokens ?? usage.used ?? usage.tokens;
  const percentage = usage.percentage ?? usage.percent ?? usage.used_percentage ?? e.context_window?.used_percentage;
  const categories = usage.categories ?? usage.rows ?? e.categories;
  if (used !== undefined || percentage !== undefined) {
    const estimated = usage.estimated === true || e.estimated === true;
    state.reading = { used, percentage, categories, estimated };
  } else if ((result && e.num_turns > 1) || (type === 'token_count' && e.info && !last)) {
    // Session/cumulative billing cannot be turned into occupancy.
    delete state.reading;
  } else if (type === 'usage' && state.reading?.estimated === false && usage.totalTokens != null) {
    // ACP prompt billing can follow an authoritative usage_update.
    return summary(state);
  } else {
    const tokens = responseTokens(agent, usage);
    if (count(tokens)) {
      state.reading = { used: tokens, estimated: true, categories };
      if (agent === 'claude' && message) state.claudeMessage = true;
      if (agent === 'codex' && last) state.codexLast = true;
    } else if (['usage_update', 'token_count', 'usage', 'result'].includes(type) || message) {
      delete state.reading;
    }
  }
  return summary(state);
}

function current(session) {
  // workbench.mjs persists a single numeric usage snapshot on each assistant message,
  // not CLI logs. Never fall back to an older turn when the current one has no data.
  const m = session.messages?.at(-1);
  if (m?.role !== 'assistant' || !m.agent || m.agent !== session.agent || m.error || m.stopped ||
      (m.model && m.model !== session.model)) return { known: false };
  if (m.contextUsage?.known === false) return { known: false };
  return fromEvent(m.agent, { type: 'usage', model: session.model, usage: m.contextUsage ?? m.usage,
    contextWindow: m.contextWindow ?? session.contextWindow });
}

export function routes({ home }) {
  return [{ method: 'GET', path: '/api/wb/usage/session', async handle(req, url) {
    const id = url.searchParams.get('id');
    if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/.test(id)) return { status: 400, json: { known: false } };
    let file;
    try {
      file = await open(path.join(home, 'workbench', 'sessions', `${id}.json`),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      if (!(await file.stat()).isFile()) return { status: 404, json: { known: false } };
      const session = JSON.parse(await file.readFile('utf8'));
      if (session?.id !== id) return { status: 404, json: { known: false } };
      return { status: 200, json: current(session) };
    } catch (err) {
      return { status: ['ENOENT', 'ELOOP'].includes(err.code) ? 404 : 500, json: { known: false } };
    } finally { await file?.close(); }
  } }];
}
