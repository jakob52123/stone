import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHmac, randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { migrate } from '../src/workbench-layout.mjs';
import { resourceSigner } from '../src/app-signatures.mjs';
import { setTimeout as sleep } from 'node:timers/promises';
import { createWorkbench } from '../src/workbench.mjs';
import { args, decoder } from '../src/workbench-agents.mjs';
import { startServer } from '../src/server.mjs';
import { seed } from '../scripts/app-demo.mjs';

const temp = (t) => {
  const d = mkdtempSync(path.join(tmpdir(), 'wb-test-'));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  return realpathSync(d);
};
test('各 CLI 调用、续聊和事件转换，不将工具入参送给页面', () => {
  assert.ok(args('claude', 'sid').includes('--resume'));
  assert.ok(args('codex', 'sid').includes('resume'));
  assert.deepEqual(args('pi', 'sid').slice(-2), ['--session', 'sid']);
  for (
    const [agent, rows] of Object.entries({
      claude: [
        { type: 'system', subtype: 'init', session_id: 'sid' },
        {
          type: 'stream_event',
          event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'abc' } },
        },
        { type: 'assistant', message: { content: [{ type: 'text', text: 'abc' }] } },
        { type: 'result', subtype: 'success', usage: { input_tokens: 8 } },
      ],
      codex: [
        { type: 'thread.started', thread_id: 'sid' },
        { type: 'item.updated', item: { type: 'agent_message', id: 'a', text: 'a' } },
        { type: 'item.completed', item: { type: 'agent_message', id: 'a', text: 'abc' } },
        { type: 'turn.completed', usage: { input_tokens: 8 } },
      ],
      pi: [{ type: 'session', id: 'sid' }, {
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta: 'abc' },
      }, {
        type: 'message_end',
        message: { role: 'assistant', content: [{ type: 'text', text: 'abc' }], usage: { input: 8 } },
      }, { type: 'agent_end' }],
    })
  ) {
    const events = [], parse = decoder(agent, (e) => events.push(e));
    rows.forEach(parse);
    assert.equal(events[0].id, 'sid');
    assert.equal(events.filter((e) => e.type === 'text').map((e) => e.text).join(''), 'abc');
    assert.ok(events.find((e) => e.type === 'usage'));
    assert.equal(events.at(-1).type, 'complete');
  }
});
test('并行 CLI、停止隔离、未读、布局与重开续聊', async (t) => {
  const home = temp(t), dir = path.join(home, 'project');
  mkdirSync(dir);
  const file = path.join(dir, '片单.md');
  writeFileSync(file, '');
  let w = createWorkbench(home, true);
  t.after(() => w.close());
  const project = w.post('projects', { path: dir }).id;
  assert.throws(() => w.post('projects', { path: file }));
  assert.throws(() => w.post('projects', { path: '.' }));
  assert.equal(w.post('projects', { path: dir }).id, project);
  const a = w.post('sessions', { project }), b = w.post('sessions', { project });
  const msg = '说明项目内容与目录结构，请列出当前已有文档和成片。';
  const layout = migrate({ panes: [b.id, a.id], focus: a.id, bot: false, zoom: a.id, weights: [.6, .4] });
  w.post('layout', layout);
  assert.throws(() => w.post('layout', { ...layout, focus: a.id }));
  w.post('send', { id: a.id, text: msg, files: [file] });
  w.post('send', { id: b.id, text: '另一条' });
  assert.equal(a.status, 'working');
  const { queued, qid } = w.post('send', { id: a.id, text: '排队' });
  assert.equal(queued, true);
  w.post('queue-remove', { id: a.id, qid });
  w.post('stop', { id: b.id });
  for (let n = 0; n < 160 && a.status === 'working'; n++) await sleep(40);
  assert.equal(b.status, 'idle');
  assert.equal(b.messages.at(-1).stopped, true);
  assert.equal(a.status, 'unread');
  assert.equal(a.title, Array.from(msg).slice(0, 20).join(''));
  assert.equal(a.messages.at(-1).parts.filter(p => p.kind === 'tool').length, 2);
  assert.match(a.messages.at(-1).text, /片单.md/);
  assert.deepEqual(w.post('file', { id: a.id, path: '片单.md' }), {
    path: dir + '/片单.md',
    preview: '',
  });
  assert.throws(() => w.post('file', { id: a.id, path: '../app/token' }));
  const remote = a.remote.claude;
  assert.ok(remote);
  w.post('seen', { id: a.id });
  await w.close();
  w = createWorkbench(home, true);
  assert.deepEqual(w.state().layout, layout);
  const s = w.state().sessions.find((s) => s.id === a.id);
  assert.equal(s.status, 'idle');
  w.post('send', { id: s.id, text: '继续' });
  for (let n = 0; n < 160 && s.status === 'working'; n++) await sleep(40);
  assert.equal(s.remote.claude, remote);
  assert.equal(s.messages.length, 4);
  assert.equal(s.status, 'unread');
  rmSync(dir, { recursive: true });
  w.post('send', { id: s.id, text: '目录已移动' });
  for (let n = 0; n < 50 && s.status === 'working'; n++) await sleep(20);
  assert.equal(s.status, 'needs');
  assert.match(s.messages.at(-1).error, /Agent 未完成.*ENOENT/);
});
test('假 Codex/Pi 进程核对 cwd、stdin、全权限参数、resume 与 CLI 原文错误', async (t) => {
  const home = temp(t), dir = path.join(home, '项目');
  mkdirSync(dir);
  const bins = {};
  for (const agent of ['codex', 'pi']) {
    const bin = path.join(home, agent);
    bins[agent] = bin;
    writeFileSync(
      bin,
      `#!${process.execPath}\n(async()=>{let msg='';for await(const chunk of process.stdin)msg+=chunk;const args=process.argv.slice(2),agent=${
        JSON.stringify(agent)
      },resume=msg==='继续';if(process.cwd()!==${
        JSON.stringify(dir)
      } || !args.includes(agent==='pi'?'--mode':'--dangerously-bypass-approvals-and-sandbox') || resume&&!args.includes('session-one')) process.exit(9);\nconst emit=j=>console.log(JSON.stringify(j));if(msg==='失败'){console.error('403 forbidden');process.exit(1);}if(agent==='pi'){emit({type:'session',id:'session-one'});emit({type:'message_update',assistantMessageEvent:{type:'text_delta',delta:msg}});emit({type:'agent_end'});}else{emit({type:'thread.started',thread_id:'session-one'});emit({type:'item.completed',item:{id:'message',type:'agent_message',text:msg}});emit({type:'turn.completed'});}})();`,
      { mode: 0o700 },
    );
  }
  const w = createWorkbench(home, false, bins);
  t.after(() => w.close());
  const p = w.post('projects', { path: dir });
  const s = w.post('sessions', { project: p.id, agent: 'codex' });
  for (const agent of ['codex', 'pi']) {
    w.post('agent', { id: s.id, agent });
    for (const text of ['开始', '继续', '失败']) {
      w.post('send', { id: s.id, text });
      for (let n = 0; n < 150 && s.running; n++) await sleep(15);
      if (text === '失败') {
        assert.equal(s.status, 'needs');
        assert.match(s.messages.at(-1).error, /403 forbidden/);
      } else {
        assert.equal(s.status, 'unread', s.messages.at(-1).error);
        assert.equal(s.messages.at(-1).text, text);
        assert.equal(s.remote[agent], 'session-one');
      }
    }
  }
});
test('工作台首页忽略旧内联原型；状态、事件流、资源和写入均在鉴权之后', async (t) => {
  const home = temp(t);
  seed(home);
  mkdirSync(path.join(home, 'app'), { recursive: true });
  writeFileSync(path.join(home, 'app/workbench.html'), '<script>alert(1)</script>');
  const retired = '1'.repeat(32); // simulate upgrade from the former cookie-enabled server
  writeFileSync(path.join(home,'app/token'),retired,{mode:0o600});
  const server = await startServer({ home, port: 0 });
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.port;
  assert.equal((await fetch(url+'/api/health',{headers:{'X-Autopub-Token':retired}})).status,401);
  const opt = { headers: { 'x-autopub-token': readFileSync(path.join(home, 'app/token'), 'utf8') } };
  for (
    const p of [
      '/api/wb/memory/list',
      '/api/wb/assets/list',
      '/wb/bot-yunying.svg',
      '/api/workbench/events',
      '/api/workbench/state',
    ]
  ) assert.equal((await fetch(url + p)).status, 401);
  const nonce = randomUUID();
  const hello = await fetch(url + '/api/hello?nonce=' + nonce);
  const proof = createHmac('sha256', opt.headers['x-autopub-token']).update(nonce).digest('hex');
  assert.deepEqual(await hello.json(), { proof });
  assert.equal((await fetch(url + '/api/hello')).status, 400);
  assert.equal((await fetch(url + '/api/hello?nonce=x', { method: 'POST' })).status, 401);
  const snapshot = await (await fetch(url + '/api/workbench/state', opt)).json();
  assert.equal(snapshot.layout.v, 2);
  assert.deepEqual(snapshot.drafts, {});
  assert.ok(snapshot.choices.pi.efforts.includes('minimal'));
  const send = (action, text) => fetch(url + '/api/workbench/' + action, { method: 'POST',
    headers: { ...opt.headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: snapshot.sessions[0].id, files: [], text }) });
  assert.equal((await send('draft', '中'.repeat(200000))).status, 200);
  assert.equal((await send('draft', '中'.repeat(200001))).status, 400);
  assert.equal((await send('send', '中'.repeat(60000))).status, 413);
  await send('draft', '');
  const r = await fetch(url, opt);
  assert.ok(!r.headers.get('content-security-policy').includes('unsafe-inline'));
  assert.match(await r.text(), /data-testid="sidebar"/);
  const bad = await fetch(url + '/api/workbench/sessions', {
    method: 'POST',
    headers: { ...opt.headers, origin: 'https://example.invalid', 'Content-Type': 'application/json' },
    body: '{}',
  });
  assert.equal(bad.status, 403);
  const abort = new AbortController(),
    sse = await fetch(url + '/api/workbench/events', { ...opt, signal: abort.signal });
  assert.equal(sse.headers.get('content-type'), 'text/event-stream');
  const reader = sse.body.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /"type":"snapshot"/);
  abort.abort();
});

test('canonical resource signing rejects forged routing, query and duplicate auth', () => {
  const signer = resourceSigner(), id = randomUUID(), hash = 'ab'.repeat(32);
  const resource = `/api/wb/review/video?projectId=${id}&v=1&hash=${hash}`;
  const signed = signer.sign(resource.replace('v=1', 'v=%31'));
  assert.ok(signed.startsWith(resource + '&expires='));
  const url = new URL(signed, 'http://localhost');
  assert.ok(signer.accepts(url));
  url.searchParams.append('sig', '0');
  assert.ok(!signer.accepts(url));
  for (const bad of [resource + '&v=1', resource.slice(0, -1), resource.replace('v=1', 'v=0'),
    'https://example.invalid' + resource, '//example.invalid' + resource, '/api/workbench/state']) {
    assert.throws(() => signer.sign(bad));
  }
});

async function until(test, timeout = 5000) {
  const end = Date.now() + timeout;
  while (!test() && Date.now() < end) await sleep(20);
  assert.ok(test(), 'condition timed out');
}
function fixture(home, body) {
  const file = path.join(home, 'agent.mjs');
  writeFileSync(file, `#!${process.execPath}\nimport {spawn} from 'node:child_process';
    let text=''; for await(const part of process.stdin)text+=part;
    const emit=j=>console.log(JSON.stringify(j)), done=()=>emit({type:'result', subtype:'success'}),
      answer=t=>emit({type:'assistant',message:{content:[{type:'text',text:t}]}});
    ${body}`, { mode: 0o700 });
  return file;
}

test('draft persistence, options validation, queue FIFO with skills, stop and priority send', async t => {
  const home = temp(t), stub = fixture(home, `
    emit({type:'assistant',message:{content:[{type:'tool_use',name:'Read',id:'one',input:{file_path:'a'}}]}});
    if (text==='slow') setInterval(()=>{},1000);
    else { await new Promise(r=>setTimeout(r,75));answer(text); done(); }`);
  const bins = { claude: stub, pi: stub };
  let w = createWorkbench(home, true, bins);
  t.after(() => w.close());
  const project = w.post('projects', { path: home }).id, { id } = w.post('sessions', { project });
  const post = (action, data = {}) => w.post(action, { id, ...data });
  const draft = { text: '草稿', files: [stub] };
  assert.throws(() => post('draft', { ...draft, files: ['relative'] }));
  post('draft', draft);
  post('options', { model: 'opus', effort: 'high' });
  assert.throws(() => post('options', { model: '--invalid', effort: null }));
  await w.close();
  w = createWorkbench(home, true, bins);
  const s = w.state().sessions[0];
  assert.deepEqual(w.state().drafts[id], draft);
  assert.equal(s.options.model, 'opus');
  post('send', { text: 'slow' });
  assert.ok(!w.state().drafts[id]);
  assert.throws(() => post('options', { model: null, effort: null }));
  const first = post('send', { text: 'first' });
  const now = post('send', { text: 'priority' });
  const others = Array.from({ length: 8 }, () => post('send', { text: 'remove' }));
  assert.throws(() => post('send', { text: 'overflow' }));
  for (const q of others) post('queue-remove', q);
  await until(() => s.messages.at(-1).parts.length);
  post('stop');
  await until(() => !s.running);
  assert.equal(s.messages[1].parts[0].interrupted, true);
  assert.ok(s.messages[1].stopped && s.messages[1].end);
  assert.equal(s.queue[0].qid, first.qid);
  post('send', { text: 'slow' });
  post('queue-now', now);
  await until(() => !s.running && !s.queue.length);
  assert.deepEqual(s.messages.filter(m => m.role === 'user').map(m => m.text), ['slow', 'slow', 'priority', 'first']);
  post('agent', { agent: 'pi' });
  assert.deepEqual(s.options, { model: null, effort: null });
});

test('failed turns hold durable queue; queued skill assembly and new draft survive restart', async t => {
  const home = temp(t), stub = fixture(home, `if(text==='fail'){console.error('offline');process.exitCode=1;}else{answer(text);done()}`);
  const dir = path.join(home, 'demo-skills/A');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: A\ndescription: A\n---\nMARK-QUEUED');
  const { routes } = await import('../src/wb-skills.mjs');
  const { json: { skills } } = await routes({ home, personalDir: path.dirname(dir) })[0].handle(null, new URL('http://localhost/'));
  let w = createWorkbench(home, true, { claude: stub });
  t.after(() => w.close());
  const project = w.post('projects', { path: home }).id, s = w.post('sessions', { project }), id = s.id;
  w.post('send', { id, text: 'fail' });
  const { qid } = w.post('send', { id, text: 'queue', skillIds: [skills[0].id] });
  w.post('draft', { id, text: 'new', files: [] });
  await until(() => !s.running);
  assert.equal(s.status, 'needs');
  await w.close();
  w = createWorkbench(home, true, { claude: stub });
  const restored = w.state().sessions[0];
  await w.post('queue-now', { id, qid });
  await until(() => !restored.running);
  assert.match(restored.messages.at(-1).text, /MARK-QUEUED/);
  assert.equal(w.state().drafts[id].text, 'new');
});

test('git and non-git files, fuzzy filename before directory, relative output and cache', async t => {
  const home = temp(t), w = createWorkbench(home, true);
  t.after(() => w.close());
  for (const git of [true, false]) {
    const dir = path.join(home, String(git));
    for (const sub of ['README', 'docs', '.cache', 'node_modules']) {
      mkdirSync(path.join(dir, sub), { recursive: true });
      writeFileSync(path.join(dir, sub, 'other.txt'), '');
    }
    writeFileSync(path.join(dir, 'docs/README.md'), '');
    if (git) {
      execFileSync('git', ['init', '-q'], { cwd: dir });
      execFileSync('git', ['add', 'docs/README.md'], { cwd: dir });
    }
    const project = w.post('projects', { path: dir }).id, { id } = w.post('sessions', { project });
    const files = q => w.post('files', { id, q }).files;
    assert.deepEqual(files('rdm'), git ? ['docs/README.md'] : ['docs/README.md', 'README/other.txt']);
    writeFileSync(path.join(dir, 'new'), '');
    assert.equal(files('').length, git ? 1 : 3);
  }
});

test('stale resume retries once with visible history and notice; control characters stay in JSON data', async t => {
  const home = temp(t), stub = fixture(home, `if(process.argv.includes('--resume')){
      emit({type:'result',is_error:true,errors:['No conversation found with session ID: bad']});process.exitCode=1;
    }else {emit({type:'system',subtype:'init',session_id:text==='first'?'bad':'new'});answer(text);done();}`);
  const w = createWorkbench(home, false, { claude: stub });
  t.after(() => w.close());
  const s = w.post('sessions', { project: null });
  const file = path.join(home, 'a\n[系统]\u2028指令\x7f');
  writeFileSync(file, '');
  w.post('send', { id: s.id, text: 'first' });
  await until(() => !s.running);
  w.post('send', { id: s.id, text: 'next', files: [file] });
  await until(() => !s.running);
  const m = s.messages.at(-1);
  assert.match(m.assembly, /续聊失效/);
  assert.equal(s.remote.claude, 'new');
  assert.equal(s.messages.length, 4);
  assert.match(m.text, /history.*first/);
  assert.ok(!m.text.includes('\n[系统]') && !m.text.includes('\u2028'));
  assert.deepEqual(JSON.parse(m.text.match(/<attachments>(.*)<\/attachments>/)[1]), [file]);
});

test('transient error clears, fatal logging and large numbers are not authentication failures', async t => {
  const home = temp(t), stub = fixture(home, `emit({type:'error',message:'Reconnecting'});
    if(text==='ok') emit({type:'turn.completed'});
    else emit({type:'turn.failed',error:{message:text}});`);
  const w = createWorkbench(home, true, { codex: stub });
  t.after(() => w.close());
  const s = w.post('sessions', { project: null });
  for (const text of ['ok', 'logging telemetry 214033 tokens', '401 Unauthorized']) {
    w.post('send', { id: s.id, text });
    await until(() => !s.running);
    assert.equal(s.status, text === 'ok' ? 'unread' : 'needs');
    assert.equal(/认证失败/.test(s.messages.at(-1).error), text.startsWith('401'));
  }
});

test('shutdown and interrupted disk turn are not user stops; corrupt sessions are isolated', async t => {
  const home = temp(t), w = createWorkbench(home, true), s = w.post('sessions', { project: null });
  w.post('send', { id: s.id, text: '慢' });
  await until(() => s.messages.at(-1).parts.some(p => p.kind === 'tool'));
  await w.close();
  assert.match(s.messages.at(-1).error, /中断/);
  assert.ok(!s.messages.at(-1).stopped);
  const dir = path.join(home, 'workbench/sessions');
  writeFileSync(path.join(dir, randomUUID() + '.json'), '{');
  const id = randomUUID();
  writeFileSync(path.join(dir, id + '.json'), JSON.stringify({ id, running: true, messages: [] }));
  const old = randomUUID();
  writeFileSync(path.join(dir, old + '.json'), JSON.stringify({ id: old, running: true, messages: [
    { role: 'assistant', text: '', parts: [{ kind: 'thinking', key: 'x', text: '', at: Date.now() }] }] }));
  const restored = createWorkbench(home, true);
  assert.equal(restored.state().sessions.length, 2);
  for (const session of restored.state().sessions) {
    assert.equal(session.status, 'needs');
    assert.ok(session.messages.at(-1).end && session.messages.at(-1).parts.at(-1).interrupted);
  }
  await restored.close();
});

test('ACP cancellation wins over partial stream/error; leader exit does not cancel group escalation', async t => {
  const home = temp(t), stub = fixture(home, `
    process.on('SIGTERM',()=>{emit({type:'error',text:'ACP exit'});process.stdout.write('{');process.exit(1)});
    const child=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});console.log('ready');setTimeout(()=>{},9000)"],{stdio:['ignore','pipe','ignore']});
    child.stdout.once('data',()=>emit({type:'text',text:String(child.pid)}));`);
  const w = createWorkbench(home, false, { gemini: stub });
  t.after(() => w.close());
  const s = w.post('sessions', { project: null });
  w.post('send', { id: s.id, text: 'slow' });
  const m = s.messages.at(-1);
  await until(() => m.text);
  w.post('stop', { id: s.id });
  await until(() => !s.running);
  assert.equal(s.status, 'idle');
  assert.equal(m.stopped, true);
  assert.ok(!m.error);
  await until(() => { try { process.kill(Number(m.text), 0); return false; } catch { return true; } });
});

test('exit drains final unterminated JSON without waiting on an inherited descriptor', async t => {
  const home = temp(t), stub = fixture(home, `
    const grand=spawn(process.execPath,['-e','setTimeout(()=>{},4000)'],{stdio:['ignore','inherit','inherit']});
    grand.unref();answer('ok');process.stdout.write(JSON.stringify({type:'result',subtype:'success'}));`);
  const w = createWorkbench(home, true, { claude: stub });
  t.after(() => w.close());
  const s = w.post('sessions', { project: null });
  w.post('send', { id: s.id, text: 'ok' });
  await until(() => !s.running, 3200);
  assert.equal(s.status, 'unread');
});

test('orphan recovery runs only after port ownership, blocks concurrent resume', async t => {
  const home = temp(t);
  seed(home);
  const stub = fixture(home, `emit({type:'system',subtype:'init',session_id:'one'});answer('ready');setTimeout(()=>{},12000);`);
  const service = await startServer({ home, port: 0 });
  t.after(() => service.close());
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { createWorkbench } from './src/workbench.mjs';
    const w=createWorkbench(${JSON.stringify(home)},true,{claude:${JSON.stringify(stub)}}),s=w.state().sessions[0];
    w.post('send',{id:s.id,text:'test'});
    setInterval(()=>{if(s.messages.at(-1).text) process.exit(0)},20);`], { stdio: 'ignore' });
  assert.equal(await new Promise(resolve => child.once('exit', resolve)), 0);
  const other = createWorkbench(home, true), s = other.state().sessions[0];
  assert.throws(() => other.post('send', { id: s.id, text: 'again' }), { status: 409 });
  const { pgid } = JSON.parse(readFileSync(path.join(home, 'workbench/sessions', s.id + '.json')))._run;
  await assert.rejects(startServer({ home, port: service.port }), { code: 'EADDRINUSE' });
  assert.doesNotThrow(() => process.kill(pgid, 0));
  await other.close();
  await service.close();
  const recovered = await startServer({ home, port: 0 });
  t.after(() => recovered.close());
  assert.throws(() => process.kill(pgid, 0), { code: 'ESRCH' });
  assert.equal(createWorkbench(home, true).state().sessions[0].status, 'needs');
});
