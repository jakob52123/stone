import path from 'node:path';
import { tmpdir } from 'node:os';
import { mkdir, mkdtemp, realpath, rm, stat } from 'node:fs/promises';
import { registry, launchSpec, capabilities, describe, agentEnv } from './wb-acp-agents.mjs';
import { connect } from './wb-acp-stdio.mjs';
import { updates } from './wb-acp-events.mjs';

const init = {protocolVersion:1, clientInfo:{name:'autopub-workbench',version:'1'}, clientCapabilities:{}};
async function initialize(rpc, timeout) {
  const r = await rpc.request('initialize',init,timeout);
  if (r?.protocolVersion !== 1) throw new Error('Agent 未协商到 ACP v1');
  return capabilities(r.agentCapabilities || {});
}
function unavailable(caps, required) {
  for (const key of required || []) if (caps[key] !== true) throw new Error(`缺少已确认的能力：${key}`);
}
function content(input, caps) {
  const {text,attachments = [],required = []} = typeof input === 'string' ? {text:input} : input;
  unavailable(caps,required);
  const blocks = [];
  if (typeof text === 'string' && text) blocks.push({type:'text',text});
  for (const a of attachments) {
    if (a.type === 'image') {
      unavailable(caps,['image']);
      if (!/^image\/[\w.+-]+$/.test(a.mimeType) || !a.data || typeof a.data !== 'string') throw new Error('图片需要 MIME 和 base64 data');
      blocks.push({type:'image',mimeType:a.mimeType,data:a.data});
    } else if (a.type === 'resource_link' && typeof a.uri === 'string' && typeof a.name === 'string') {
      blocks.push({type:'resource_link',uri:a.uri,name:a.name,...(a.mimeType ? {mimeType:a.mimeType} : {})});
    } else if (a.type === 'resource' && typeof a.resource?.uri === 'string' && (typeof a.resource.text === 'string' || typeof a.resource.blob === 'string')) {
      unavailable(caps,['embeddedContext']); blocks.push({type:'resource',resource:a.resource});
    } else throw new Error('不支持的 ACP 附件');
  }
  if (!blocks.length) throw new Error('空 prompt');
  return blocks;
}

// command is trusted integration/test configuration, never accept argv/env from an HTTP body.
// Each handle owns its process. Pass an existing remote sessionId only for the SAME agent/project.
export async function startSession({agent, cwd, sessionId, command, env = process.env,
  permission = 'allow', onPermission, onEvent = () => {}, onReplay = () => {}, required = [],
  grouped, signal, timeoutMs = 60000, promptTimeoutMs = 600000} = {}) {
  if (!path.isAbsolute(cwd || '') || !(await stat(cwd)).isDirectory()) throw new Error('需要项目文件夹绝对路径');
  if (!['allow','ask'].includes(permission)) throw new Error('未知权限模式');
  cwd = await realpath(cwd);
  const argv = command ?? launchSpec(agent,env);
  // npx must not resolve an identically named package from the selected project.
  const cleanCwd = path.basename(argv[0]) === 'npx' ? await mkdtemp(path.join(tmpdir(),'wb-acp-launch-')) : null;
  let id = sessionId, caps, turn, replay = Boolean(id), rpc, closed;
  const events = updates(onEvent), history = updates(onReplay), permissions = new Map();
  function answer(key,optionId) {
    if (!permissions.delete(key) || rpc.dead) return;
    rpc.send({ id:key,result:{outcome:optionId == null ? {outcome:'cancelled'} : {outcome:'selected',optionId}} });
  }
  function cancelPermissions(){ for (const key of permissions.keys()) answer(key,null); }
  function message(m) {
    const p = m.params;
    if (m.id == null) {
      if (m.method === 'session/update' && id && p?.sessionId === id && (turn || replay)) (replay ? history : events).update(p.update);
      return;
    }
    if (m.method !== 'session/request_permission') { rpc.send({id:m.id,error:{code:-32601,message:'Method not found'}}); return; }
    const opts = Array.isArray(p?.options) ? p.options.filter(o=>typeof o?.optionId === 'string') : [];
    permissions.set(m.id,true);
    if (!turn || turn.cancelling || p?.sessionId !== id || !opts.length) { answer(m.id,null); return; }
    if (permission === 'allow') {
      const choice = opts.find(o=>o.kind === 'allow_once') ?? opts.find(o=>o.kind === 'allow_always');
      answer(m.id,choice?.optionId); return;
    }
    const current = turn;
    onEvent({ type:'needs_user', key:p.toolCall?.toolCallId, text:'Agent 正在等待你的许可' });
    Promise.resolve().then(()=> current === turn && !turn.cancelling && onPermission?.({sessionId:id,toolCall:p.toolCall,options:opts,signal:current.controller.signal})).then(choice=>{
      if (turn === current) answer(m.id,opts.some(o=>o.optionId === choice) ? choice : null);
    },()=>{ if (turn === current) answer(m.id,null); });
  }
  async function close() {
    if (!closed) {
      signal?.removeEventListener('abort', close);
      turn?.controller.abort(); cancelPermissions();
      closed = (async()=>{ try { await rpc?.close(); } finally { if (cleanCwd) await rm(cleanCwd,{recursive:true,force:true}); } })();
    }
    return closed;
  }
  try {
    signal?.throwIfAborted();
    signal?.addEventListener('abort', close, {once:true});
    rpc = connect(argv,{grouped,cwd:cleanCwd || cwd,env:agentEnv(agent,env),onMessage:message,onFailure:e=>{
      turn?.controller.abort(); permissions.clear(); onEvent({type:'error',text:e.message});
    }});
    caps = await initialize(rpc,timeoutMs);
    unavailable(caps,required);
    const method = !id ? 'session/new' : caps.loadSession ? 'session/load' : caps.resumeSession ? 'session/resume' : null;
    if (!method) throw new Error('Agent 不支持恢复会话');
    const r = await rpc.request(method,{cwd,mcpServers:[],...(id ? {sessionId:id} : {})},timeoutMs);
    if (!id) id = r?.sessionId;
    if (typeof id !== 'string' || !id) throw new Error('缺少 ACP sessionId');
    if (replay) { history.finish(); replay = false; }
    onEvent({type:'session',id});
  } catch(e) { await close(); throw e; }

  function prompt(input) {
    if (turn) return Promise.reject(new Error('当前轮次未结束'));
    if (rpc.dead) return Promise.reject(rpc.dead);
    let blocks;
    try { blocks = content(input,caps); } catch(e) { return Promise.reject(e); }
    const active = turn = {controller:new AbortController(), cancelling:false};
    active.result = rpc.request('session/prompt',{sessionId:id,prompt:blocks},promptTimeoutMs).then(r=>{
      if (typeof r?.stopReason !== 'string') throw new Error('缺少 ACP stopReason');
      events.finish(); events.usage(r.usage);
      if (r.stopReason === 'end_turn') onEvent({type:'complete'});
      else if (r.stopReason !== 'cancelled') onEvent({type:'error',text:`Agent 停止：${r.stopReason}`});
      return {stopReason:r.stopReason};
    }).catch(e=>{ if (!rpc.dead) onEvent({type:'error',text:e.message}); throw e; }).finally(()=>{
      events.finish(); active.controller.abort(); cancelPermissions(); turn = null;
    });
    return active.result;
  }
  function cancel() {
    if (!turn) return Promise.resolve(null);
    if (!turn.cancelling && !rpc.dead) {
      turn.cancelling = true; turn.controller.abort(); cancelPermissions();
      rpc.send({method:'session/cancel',params:{sessionId:id}});
    }
    return turn.result; // Notification is not an acknowledgement. Await original prompt response.
  }
  return {id, capabilities:caps, prompt,cancel,close};
}
export const prompt = (session,input) => session.prompt(input);
export const cancel = session => session.cancel();
export const close = session => session.close();

export async function probeAgents({home, entries = registry, resolve = launchSpec, env = process.env, timeoutMs = 10000}) {
  const parent = path.join(home,'workbench'); await mkdir(parent,{recursive:true});
  const cwd = await mkdtemp(path.join(parent,'acp-probe-'));
  try {
    return await Promise.all(entries.map(async entry=>{
      let rpc;
      try {
        const argv = resolve(entry.id,env,{offline:true});
        rpc = connect(argv,{cwd,env:agentEnv(entry.id,env),onFailure:()=>{},onMessage:m=>{
          if (m.id != null) rpc.send({id:m.id,error:{code:-32601,message:'Probe only'}});
        }});
        return describe(entry,await initialize(rpc,timeoutMs),true);
      } catch (e) { return describe(entry,capabilities(null),false,e.message); }
      finally { await rpc?.close(); }
    }));
  } finally { await rm(cwd,{recursive:true,force:true}); }
}
export function routes({home, list = probeAgents}) {
  let cached, expires = 0;
  return [{method:'GET',path:'/api/wb/acp/agents',async handle(){
    if (!cached || Date.now() >= expires) {
      expires = Date.now() + 30000;
      cached = list({home}).catch(e=>{ cached = null; throw e; });
    }
    return {status:200,json:{agents:await cached}};
  }}];
}
