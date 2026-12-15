import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,mkdirSync,writeFileSync,rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { resourceSigner } from '../src/app-signatures.mjs';
import { createWorkbench } from '../src/workbench.mjs';
import { routes } from '../src/wb-skills.mjs';

test('资源签名绑定完整缩略图 id、路径和有效期',()=>{
  let clock=100000;const s=resourceSigner(()=>clock), root='http://localhost';
  const url=new URL(s.sign('/api/wb/assets/thumb?id='+ 'a'.repeat(36)),root);
  assert.ok(s.accepts(url)); const other=new URL(url);other.searchParams.set('id','b'.repeat(36));assert.ok(!s.accepts(other));
  clock+=59999;assert.ok(s.accepts(url));clock++;assert.ok(!s.accepts(url));
  assert.throws(()=>s.sign('/api/workbench/state'));
});

test('工作台通过 Gemini 子进程桥收流、恢复会话，不回放重复正文',async t=>{
  const home=mkdtempSync(path.join(tmpdir(),'wb-gemini-')),before=process.env.PATH;
  t.after(()=>{process.env.PATH=before;rmSync(home,{recursive:true,force:true});});
  const fixture=fileURLToPath(new URL('./fixtures/wb-acp/fake-agent.mjs',import.meta.url));
  writeFileSync(path.join(home,'gemini'),`#!/bin/sh\nexec "${process.execPath}" "${fixture}" "$@"\n`,{mode:0o700});
  process.env.PATH=home+path.delimiter+before;
  const wb=createWorkbench(home,false,{gemini:process.execPath});t.after(()=>wb.close());
  const project=wb.post('projects',{path:home}),s=wb.post('sessions',{project:project.id,agent:'gemini'});
  for (const text of ['第一轮','接着说']) {
    wb.post('send',{id:s.id,text}); for(let i=0;i<400 && s.running;i++) await sleep(20);
    assert.equal(s.messages.at(-1).text,'OK');assert.equal(s.remote.gemini,'fixture-session');assert.equal(s.status,'unread');
  }
});

test('实际 CLI stdin 只含本格所选正文；装配和移除时不用旧会话号',async t=>{
  const home=mkdtempSync(path.join(tmpdir(),'wb-turn-')),dir=path.join(home,'demo-skills'),cli=path.join(home,'cli');
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  for(const name of ['A','B']){const pkg=path.join(dir,name);mkdirSync(pkg,{recursive:true});writeFileSync(path.join(pkg,'SKILL.md'),`---\nname: ${name}\nversion: v1\n---\nMARK-${name}`);}
  writeFileSync(cli,`#!${process.execPath}\n(async()=>{let text='';for await(const chunk of process.stdin)text+=chunk;console.log(JSON.stringify({type:'system',subtype:'init',session_id:'sid'}));console.log(JSON.stringify({type:'assistant',message:{content:[{type:'text',text:JSON.stringify([process.argv.slice(2),text])}]}}));console.log(JSON.stringify({type:'result',subtype:'success'}));})();`,{mode:0o700});
  const wb=createWorkbench(home,true,{claude:cli});t.after(()=>wb.close());
  const project=wb.post('projects',{path:home}),s=wb.post('sessions',{project:project.id});
  const list=routes({home,personalDir:dir})[0],{json:{skills}}=await list.handle(null,new URL('http://localhost/'));
  for(const [ids,resume] of [[[],false],[[],true],[[skills.find(s=>s.name==='A').id],false],[[],false]]){
    await wb.post('send',{id:s.id,text:'我的消息',skillIds:ids});
    for(let i=0;i<400 && s.running;i++) await sleep(20);
    const m=s.messages.at(-1),[argv,stdin]=JSON.parse(m.text);
    assert.equal(argv.includes('--resume'),resume);assert.equal(stdin.includes('MARK-A'),!!ids.length);assert.ok(!stdin.includes('MARK-B'));assert.ok(stdin.endsWith('我的消息'));
    if(ids.length) assert.equal(m.assembly,'本轮装配：A v1 · 新开干净上下文');
  }
});
