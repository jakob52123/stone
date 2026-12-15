import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { startServer } from '../src/server.mjs';
import { createWorkbench } from '../src/workbench.mjs';
import { routes as usage } from '../src/wb-usage.mjs';
import { commitWork } from '../src/wb-works.mjs';

function temporary(t) {
  const home = mkdtempSync(path.join(tmpdir(), 'wb-host-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

test('app-server: plan lifecycle, scoped signatures, video HEAD and Range', async t => {
  const home = temporary(t);
  writeFileSync(path.join(home, 'app-demo.json'), '{}');
  const now = () => Date.parse('2026-01-15T08:00:00+08:00');
  const server = await startServer({ home, port: 0, now });
  try {
    const base = 'http://127.0.0.1:' + server.port;
    const headers = { 'X-Autopub-Token': readFileSync(path.join(home, 'app/token'), 'utf8').trim(),
      'Content-Type': 'application/json' };
    async function post(url, body, status = 200) {
      const r = await fetch(base + url, { method: 'POST', headers, body: JSON.stringify(body) });
      assert.equal(r.status, status, url);
      return r.json();
    }
    const project = path.join(home, 'film');
    mkdirSync(project);
    const { id } = await post('/api/workbench/projects', { path: project });
    const video = path.join(project, 'one.mp4');
    writeFileSync(video, readFileSync(new URL('./fixtures/wb-review/blue.mp4', import.meta.url)));
    const { asset } = await post('/api/wb/assets/collect', { kind: 'file', path: video, project: id, reference: true });
    const { versions: [v] } = await post('/api/wb/review/version', { projectId: id, assetId: asset.id, base: null, changes: [] });
    assert.equal((await fetch(base + v.video)).status, 401);
    const { url } = await post('/api/resource-url', { path: v.video });
    await post('/api/resource-url', { path: '/api/wb/review/state' }, 400);
    assert.equal((await fetch(base + url.replace('&v=1', '&v=2'))).status, 401);
    const head = await fetch(base + url, { method: 'HEAD' });
    assert.equal(head.headers.get('accept-ranges'), 'bytes');
    const range = await fetch(base + url, { headers: { Range: 'bytes=1-6' } });
    assert.equal(range.status, 206);
    assert.deepEqual(Buffer.from(await range.arrayBuffer()), readFileSync(video).subarray(1, 7));
    const plan = await post('/api/wb/bots/plan', { botId: 'topic', paused: true });
    assert.equal(Date.parse(plan.effectiveAt), now());
    const { status } = await fetch(base + '/api/wb/bots/inbox?projectId=' + id, { headers });
    assert.equal(status, 200);
  } finally { await server.close(); }
  const reopened = await startServer({ home, port: 0, now });
  await reopened.close();
});

test('plan uses ordinary permissions without resuming; closed workbench cannot spawn', async t => {
  const home = temporary(t), stub = path.join(home, 'claude');
  writeFileSync(stub, `#!${process.execPath}\nconst fs = require('node:fs');
    const text = JSON.stringify([process.argv.slice(2), fs.readFileSync(0, 'utf8')]);
    console.log(JSON.stringify({type:'assistant',message:{content:[{type:'text',text}]}}));
    console.log(JSON.stringify({type:'result',subtype:'success'}));`, { mode: 0o700 });
  const wb = createWorkbench(home, false, { claude: stub });
  const { generate } = wb.attachBot({ id:'bot-topic', botId:'topic', agent:'claude', messages:[], remote:{claude:'old'} }, {});
  const [args, input] = JSON.parse(await generate('topic'));
  assert.equal(input, 'topic');
  assert.equal(args[0], '-p');
  assert.ok(!args.includes('--tools') && !args.includes('--resume') && args.includes('bypassPermissions'));
  await wb.close();
  await assert.rejects(generate('topic'), { status: 409 });
});

test('workbench: completed board, context persistence/reset, stale handoff and projectless ask', async t => {
  const home = temporary(t), stub = path.join(home, 'offline');
  const table = '| 镜号 | 画面 | 台词 | 时长 | 引用素材 |\n|---|---|---|---|---|\n| 1 | 云 | 风 | 2 | |';
  writeFileSync(stub, `#!${process.execPath}\nrequire('node:fs').readFileSync(0);\n` + [
    { type: 'assistant', message: { content: [{ type: 'text', text: table }] } },
    { type: 'result', subtype: 'success', contextUsage: { usedTokens: 24, windowTokens: 100 } },
  ].map(e => `console.log(${JSON.stringify(JSON.stringify(e))});`).join('\n'), { mode: 0o700 });
  const wb = createWorkbench(home, true, { claude: stub, codex: stub });
  t.after(() => wb.close());
  const { id: project } = wb.post('projects', { path: home });
  const s = wb.post('sessions', { project });
  await wb.post('send', { id: s.id, text: '写分镜', skillIds: [], board: {} });
  for (let i = 0; i < 300 && s.running; i++) await wait(20);
  assert.equal(s.messages.at(-1).board.structured, true);
  const reading = async () => (await usage({ home })[0].handle(null, new URL('http://localhost/?id=' + s.id))).json;
  assert.equal((await reading()).percentage, 24);
  wb.post('agent', { id: s.id, agent: 'codex' });
  wb.post('agent', { id: s.id, agent: 'claude' });
  assert.equal((await reading()).known, false);
  const handoff = wb.post('sessions', { project, handoffBase: null });
  commitWork({ home, projectId: project, baseHash: null, content: 'v1' });
  await assert.rejects(async () => wb.post('send', { id: handoff.id, text: '改稿' }), { status: 409 });
  assert.equal(handoff.messages.length, 0);
  assert.equal(wb.post('sessions', { project: null }).project, null);
  assert.equal(wb.state().projects.length, 1);
});
