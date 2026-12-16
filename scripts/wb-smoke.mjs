import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../src/server.mjs';

const home = await mkdtemp(join(tmpdir(), 'wb-smoke-'));
let server;
try {
  // Demo mode disables service/ACP probes, remote downloads and scheduled CLI calls.
  await writeFile(join(home, 'app-demo.json'), '{}');
  const path = join(home, 'project');
  await mkdir(path);
  server = await startServer({ home, port: 0 });
  const token = (await readFile(join(home, 'app/token'), 'utf8')).trim();
  async function call(url, body) {
    const response = await fetch(`http://127.0.0.1:${server.port}${url}`, {
      headers: { 'X-Autopub-Token': token, 'Content-Type': 'application/json' },
      method: body ? 'POST' : 'GET', body: JSON.stringify(body), redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    console.log(response.status, url.split('?')[0]);
    if (!response.ok) throw Error('Unexpected response: ' + response.status);
    return response.json();
  }
  await call('/api/workbench/state');
  await call('/api/wb/accounts/view');
  const project = await call('/api/workbench/projects', { path });
  const session = await call('/api/workbench/sessions', { project: project.id });
  const query = '?projectId=' + project.id;
  const topic = await call('/api/wb/topics/add', { text: '雨天怎么拍？' });
  await call('/api/wb/topics/get?id=' + topic.id);
  await call('/api/wb/topics/update', { id: topic.id, gaps: '现场声音' });
  await call('/api/wb/topics/drop', { id: topic.id, reason: '已有同题' });
  await call('/api/wb/topics/import-tagged', {});
  await call('/api/wb/topics/list');
  for (const url of [
    '/api/wb/bots/list', '/api/wb/retro/works', '/api/wb/works/recent',
    '/api/wb/usage/session?id=' + session.id, '/api/wb/capture/list',
    '/api/wb/boards/list' + query, '/api/wb/review/state' + query, '/api/wb/copy/state' + query,
    '/api/wb/assets/list', '/api/wb/memory/list', '/api/wb/skills/list', '/api/wb/acp/agents',
  ]) await call(url);
} finally {
  try { await server?.close(); } finally { await rm(home, { recursive: true, force: true }); }
}
console.log('SMOKE_ALL_OK');
