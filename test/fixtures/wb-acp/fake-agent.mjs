import { createInterface } from 'node:readline';
const mode = process.argv[2], sessionId = 'fixture-session';
const send = v => process.stdout.write(JSON.stringify({jsonrpc:'2.0',...v})+'\n');
const result = (id,r) => send({id,result:r});
const update = u => send({method:'session/update',params:{sessionId,update:u}});
const text = text => update({sessionUpdate:'agent_message_chunk',content:{type:'text',text}});
let active, action;
for await (const line of createInterface({input:process.stdin})) {
  const {id,method,params:p,result:r} = JSON.parse(line);
  if (method === 'initialize') {
    result(id,{protocolVersion:mode === 'v2' ? 2 : 1,agentCapabilities:mode === 'none' ? {} : {
      loadSession:mode !== 'resume',sessionCapabilities:{resume:{}},promptCapabilities:{image:true,embeddedContext:true}}});
  } else if (['session/new','session/load','session/resume'].includes(method)) {
    if (p.cwd !== process.cwd() || p.mcpServers?.length !== 0) throw Error('bad workspace');
    if (method !== 'session/new') {
      if (p.sessionId !== sessionId || (mode === 'resume') !== (method === 'session/resume')) throw Error('bad restoration');
      text('历史');
    }
    result(id,method === 'session/new' ? {sessionId} : {});
  } else if (method === 'session/prompt') {
    if (p.sessionId !== sessionId) throw Error('wrong session');
    active = id; action = p.prompt[0].text;
    if (action === 'hang') continue;
    if (action === 'crash') process.exit(17);
    if (action === 'error') { send({id,error:{code:-32000,message:'fixture error'}}); continue; }
    if (action.startsWith('perm')) {
      send({id:1,method:'session/request_permission',params:{sessionId:action === 'perm-foreign' ? 'other' : sessionId,
        toolCall:{toolCallId:'t1',title:'读取文件'},options:[{optionId:'no',name:'拒绝',kind:'reject_once'},{optionId:'yes',name:'允许一次',kind:'allow_once'}]}}); continue;
    }
    if (action === 'attachments') text(p.prompt.map(x=>x.type).join(','));
    else {
      update({sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'hidden'}});
      text('O'); text('K');
      update({sessionUpdate:'tool_call',toolCallId:'t1',title:'读取文件',status:'pending'});
      update({sessionUpdate:'tool_call_update',toolCallId:'t1',status:'completed'});
      update({sessionUpdate:'plan',entries:[{content:'检查',status:'completed',priority:'high'}]});
      update({sessionUpdate:'usage_update',used:12,size:100});
    }
    result(id,{stopReason:'end_turn',usage:{inputTokens:10,outputTokens:2}});
  } else if (!method && id === 1) {
    text(r.outcome.optionId || r.outcome.outcome);
    if (action !== 'perm-wait') result(active,{stopReason:'end_turn'});
  } else if (method === 'session/cancel') {
    if (id != null) throw Error('cancel must be a notification');
    result(active,{stopReason:'cancelled'});
  }
}
