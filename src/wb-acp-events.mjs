// WB-01 decoder shapes. Do not forward thought bodies, tool input/output, or signatures.
export function updates(emit) {
  let thinking, serial = 0;
  const tools = new Map();
  function endThought() {
    if (thinking) emit({ type:'thinking_end', key:thinking, name:'思考' });
    thinking = null;
  }
  function usage(raw) {
    if (!raw) return;
    const numbers = Object.fromEntries(Object.entries(raw).filter(([,v]) => Number.isFinite(v)));
    if (Object.keys(numbers).length) emit({ type:'usage', usage:numbers });
  }
  function update(u) {
    if (!u) return;
    if (u.sessionUpdate === 'agent_thought_chunk') {
      if (!thinking) { thinking = `thought:${++serial}`; emit({type:'thinking', key:thinking, name:'思考'}); }
      return;
    }
    endThought();
    if (u.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text' && typeof u.content.text === 'string') emit({ type:'text', text:u.content.text });
    if (['tool_call','tool_call_update'].includes(u.sessionUpdate) && typeof u.toolCallId === 'string') {
      const key = u.toolCallId, prev = tools.get(key), name = String(u.title ?? prev?.name ?? u.kind ?? '工具').slice(0,160);
      if (!prev) emit({ type:'tool_start', key, name });
      const done = ['completed','failed'].includes(u.status);
      if (done && !prev?.done) emit({ type:'tool_end', key, name });
      tools.set(key,{name,done:done || prev?.done});
    }
    if (u.sessionUpdate === 'plan' && Array.isArray(u.entries)) emit({ type:'plan', entries:u.entries.map(({content,priority,status})=>({content,priority,status})) });
    if (u.sessionUpdate === 'usage_update') usage({used:u.used,size:u.size});
  }
  return { update, usage, finish(){ endThought(); tools.clear(); } };
}
