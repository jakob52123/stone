import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startSession, prompt, cancel, close, probeAgents, routes } from '../src/wb-acp.mjs';
import { registry, launchSpec } from '../src/wb-acp-agents.mjs';
const fixture = fileURLToPath(new URL('./fixtures/wb-acp/fake-agent.mjs',import.meta.url));
const argv = mode => [process.execPath,fixture,...(mode ? [mode] : [])];
async function dir(t) {
  const cwd = await mkdtemp(path.join(tmpdir(),'wb-acp-test-')); t.after(()=>rm(cwd,{recursive:true,force:true})); return cwd;
}
async function setup(t,mode,options={}) {
  const cwd = await dir(t), events = [];
  const s = await startSession({cwd,command:argv(mode),env:{PATH:''},onEvent:e=>events.push(e),timeoutMs:3000,promptTimeoutMs:3000,...options});
  t.after(()=>close(s)); return {s,events};
}
test('one project turn streams WB events, not thought bodies/tool payloads',async t=>{
  const {s,events} = await setup(t);
  assert.deepEqual(await prompt(s,'stream'),{stopReason:'end_turn'});
  assert.deepEqual(events.map(e=>e.type),['session','thinking','thinking_end','text','text','tool_start','tool_end','plan','usage','usage','complete']);
  assert.equal(events.filter(e=>e.type==='text').map(e=>e.text).join(''),'OK');
  assert.equal(events[1].key,events[2].key); assert.equal(events[5].key,events[6].key);
  assert.deepEqual(events[8].usage,{used:12,size:100}); assert.deepEqual(events[9].usage,{inputTokens:10,outputTokens:2});
  assert.ok(!JSON.stringify(events).includes('hidden'));
});
test('images and selected files use distinct ACP blocks; missing capabilities stop the turn',async t=>{
  const attachments = [{type:'image',mimeType:'image/png',data:'AQ=='},{type:'resource_link',name:'note',uri:'file:///note'},
    {type:'resource',resource:{uri:'file:///note',text:'memo'}}];
  const {s,events} = await setup(t); await s.prompt({text:'attachments',attachments});
  assert.equal(events[1].text,'text,image,resource_link,resource');
  const {s:limited} = await setup(t,'none');
  await assert.rejects(limited.prompt({attachments}),/image/);
  await assert.rejects(limited.prompt({attachments:attachments.slice(-1)}),/embeddedContext/);
  for (const key of ['permission','isolation']) await assert.rejects(limited.prompt({text:'x',required:[key]}),new RegExp(key));
});
test('permission defaults to one-time allow, never approves a foreign session',async t=>{
  const {s,events} = await setup(t); await s.prompt('perm'); await s.prompt('perm-foreign');
  assert.deepEqual(events.filter(e=>e.type==='text').map(e=>e.text),['yes','cancelled']);
});
test('frontend can deny or give an invalid option (fail closed)',async t=>{
  let choice = 'no'; const {s,events} = await setup(t,null,{permission:'ask',onPermission:({options})=>{assert.equal(options.length,2);return choice;}});
  await s.prompt('perm'); choice = 'nonexistent'; await s.prompt('perm');
  assert.equal(events.filter(e=>e.type === 'needs_user').length,2);
  assert.deepEqual(events.filter(e=>e.type === 'text').map(e=>e.text),['no','cancelled']);
});
test('cancel aborts pending approval, waits for prompt acknowledgement before reuse', async t=>{
  const ready = Promise.withResolvers(); let signal;
  const {s,events} = await setup(t,null,{permission:'ask',onPermission:req=>{signal=req.signal;ready.resolve();return new Promise(()=>{});}});
  const waiting = prompt(s,'perm-wait'); await ready.promise;
  await assert.rejects(s.prompt('second'),/未结束/);
  const stopping = cancel(s); assert.equal(signal.aborted,true);
  await assert.rejects(s.prompt('second'),/未结束/);
  assert.deepEqual(await stopping,{stopReason:'cancelled'}); await waiting;
  assert.equal(events.some(e=>e.text === 'cancelled'),true); assert.equal(events.some(e=>e.type === 'complete'),false);
  await s.prompt('again'); assert.equal(await cancel(s),null);
});
test('session/load and session/resume do not append replayed history to the current turn',async t=>{
  for (const mode of [null,'resume']) {
    const replay = []; const {events} = await setup(t,mode,{sessionId:'fixture-session',onReplay:e=>replay.push(e)});
    assert.deepEqual(replay,[{type:'text',text:'历史'}]); assert.deepEqual(events,[{type:'session',id:'fixture-session'}]);
  }
  await assert.rejects(setup(t,'none',{sessionId:'fixture-session'}),/不支持恢复/);
  await assert.rejects(setup(t,'v2'),/ACP v1/);
});
test('RPC error is recoverable, process crash is terminal, close is idempotent',async t=>{
  const {s,events} = await setup(t);
  await assert.rejects(s.prompt('error'),{message:'fixture error',code:-32000}); await s.prompt('again');
  await assert.rejects(s.prompt('crash'),/17/); await assert.rejects(s.prompt('again'),/17/);
  assert.equal(events.filter(e=>e.type==='error').length,2); await Promise.all([close(s),close(s)]);
});
test('unacknowledged turn timeout invalidates connection',async t=>{
  const {s} = await setup(t,null,{promptTimeoutMs:60});
  await assert.rejects(s.prompt('hang'),/执行状态未知/); await assert.rejects(s.prompt('again'),/执行状态未知/);
});
test('agents route initializes without prompting, deduplicates probes and reports missing evidence',async t=>{
  const home = await dir(t); let runs = 0;
  const [r] = routes({home,list:async opts=>{runs++;return probeAgents({...opts,env:{PATH:''},entries:registry.slice(0,2),resolve:id=>argv(id==='codex'?'v2':null)});}});
  const [a,b] = await Promise.all([r.handle(),r.handle()]); assert.deepEqual(a,b); assert.equal(runs,1);
  assert.equal(a.status,200); assert.equal(a.json.agents[0].available,true); assert.equal(a.json.agents[0].capabilities.image,true);
  assert.deepEqual(a.json.agents[0].missing,['权限确认：没验证','Skill 隔离：没验证']);
  assert.equal(a.json.agents[1].available,false); assert.match(a.json.agents[1].reason,/ACP v1/);
  assert.deepEqual(await readdir(path.join(home,'workbench')),[]); assert.throws(()=>launchSpec('pi',{PATH:''}),/pi-acp/);
});
