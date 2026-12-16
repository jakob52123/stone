import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { publicationView } from './app-model.mjs';
import { link } from './wb-retro-snapshot.mjs';
import { fail } from './app-files.mjs';
import { readConfig } from './config.mjs';

const base = '/api/wb/accounts/';
const key = item => `${item.jobId}:${item.platform}`;
// GET retro/works registers newly verified posts. Here we only link existing reports.
async function existingReports(home) {
  const index = new Map();
  let file;
  try {
    file = await open(join(home, 'workbench/retro/works.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    if (!(await file.stat()).isFile()) return index;
    const works = JSON.parse(await file.readFile('utf8'));
    for (const w of works) {
      if (/^w-[\da-f-]{36}$/.test(w?.id) && Date.parse(w.publishedAt) <= Date.now()) {
        index.set(`${w.platform}\n${w.url}`, w.id);
      }
    }
  } catch { /* Missing or unreadable reports must not prevent checking a login. */ }
  finally { await file?.close(); }
  return index;
}

async function accountView(home) {
  const { config, accounts, upcoming, recent, issues } = await publicationView(home);
  const enabled = new Set(accounts.map(a => a.platform));
  const reports = await existingReports(home);
  function work({ jobId, platform, name, title, cover, at, url }) {
    const item = { jobId, platform, name, title, cover, at };
    if (url) {
      try { item.reportId = reports.get(`${platform}\n${link(url)}`); }
      catch { /* An invalid or incomplete URL cannot identify a work. */ }
    }
    return item;
  }
  // A held target can also be queued or submitted. Show it once, as an issue.
  const problems = new Set(issues.map(key));
  const regular = item => enabled.has(item.platform) && !problems.has(key(item));
  const history = recent.filter(regular).map(item => ({ ...work(item), state: '已发' }));
  for (const item of issues) {
    if (enabled.has(item.platform)) {
      history.push({ ...work(item), state: item.state === '失败' ? '失败' : '要处理' });
    }
  }
  history.sort((a, b) => (b.at || '').localeCompare(a.at || ''));
  return {
    identity: config.brand.trim() || '账号',
    platforms: accounts.map(({ platform, name, nickname, status, reason }) => ({ platform, name, nickname, status, reason })),
    upcoming: upcoming.filter(regular).map(work),
    recent: history.slice(0, 30),
  };
}

export function routes({ home, tasks }) {
  return [
    { method: 'GET', path: base + 'view', async handle() {
      return { status: 200, json: await accountView(home) };
    } },
    { method: 'POST', path: base + 'login', handle(_req, _url, { platform }) {
      const { platforms } = readConfig(home);
      if (typeof platform !== 'string' || !Object.hasOwn(platforms, platform) || !platforms[platform].enabled) {
        fail('平台未启用');
      }
      const task = tasks.start('登录中', async ({ run }) => {
        await run(['login', '--platform', platform]);
      });
      return { status: 202, json: task };
    } },
  ];
}
