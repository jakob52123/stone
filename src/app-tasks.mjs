import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { fail } from './app-files.mjs';
import { requireUnpaused } from './app-controls.mjs';
import { locked, openStore } from './storage.mjs';
import { splitReviewTarget } from './publish.mjs';

const cli = fileURLToPath(new URL('../bin/autopub.mjs', import.meta.url));
export const copyCli = fileURLToPath(new URL('../bin/copy-draft.mjs', import.meta.url));
export function taskRunner(home, env, refresh) {
  const tasks = new Map();
  let active = null;
  return {
    get idle() {
      return active;
    },
    get: (id) => tasks.get(id) ?? fail('找不到操作记录', 404),
    start(label, work) {
      if (active) fail('另一项操作正在进行，请稍后再试', 409);
      if (tasks.size >= 100) tasks.delete(tasks.keys().next().value);
      const id = randomUUID(), t = { id, label, status: 'running', tail: '' };
      tasks.set(id, t);
      async function run(args, { live = false, reviewed, bin = cli, accept = [0] } = {}) {
        if (bin === cli && args[0] === 'comments' && args[1] === 'run') requireUnpaused(home);
        const publishing = bin === cli && args[0] === 'publish';
        if (publishing && !live && args[2] === '--platform' && args[4] === '--dry-run') {
          const jobId = await locked(home, () => {
            const store = openStore(home);
            return splitReviewTarget(store, store.job(args[1]), args[3]);
          });
          if (jobId) {
            t.result = { jobId };
            return '';
          }
        }
        const childEnv = { ...env, AUTOPUB_HOME: home };
        delete childEnv.AUTOPUB_ALLOW_LIVE;
        delete childEnv.AUTOPUB_APP_REVIEW_DIGEST;
        if (reviewed) childEnv.AUTOPUB_APP_REVIEW_DIGEST = reviewed;
        if (live) childEnv.AUTOPUB_ALLOW_LIVE = '1';
        return new Promise((resolve, reject) => {
          const cp = spawn(process.execPath, [bin, ...args], {
            env: childEnv,
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          let stdout = '', stderr = '';
          for (const [key, s] of [['out', cp.stdout], ['err', cp.stderr]]) {
            s.setEncoding('utf8');
            s.on('data', (v) => {
              if (key === 'out') stdout = (stdout + v).slice(-262144);
              else stderr = (stderr + v).slice(-8192);
              t.tail = (t.tail + v).slice(-8192);
            });
          }
          cp.on('error', reject);
          cp.on('close', (code) => {
            const prefix = 'AUTOPUB_TARGETS ';
            if (publishing && live && stdout.startsWith(prefix)) {
              let targets;
              try { targets = JSON.parse(stdout.split('\n', 1)[0].slice(prefix.length)); }
              catch (error) { reject(error); return; }
              (t.result ??= { jobId:args[1], targets:[] }).targets.push(...targets);
              // A grant may have several platform-scoped commands (cancelled
              // siblings). Only a scheduling deferral may yield to the next.
              if (code === 1 && targets.some(x => x.deferred) && targets.every(x => x.ok || x.deferred)) {
                t.error = '本机定时优先';
                resolve(stdout);
                return;
              }
            }
            if (accept.includes(code)) resolve(stdout);
            else reject(new Error(stderr.trim().split('\n')[0] || '操作未确认成功，请核对报告'));
          });
        });
      }
      async function temporary(content, fn) {
        const f = path.join(home, 'app', randomUUID());
        await writeFile(f, content, { flag: 'wx', mode: 0o600 });
        try {
          return await fn(f);
        } finally {
          await rm(f, { force: true });
        }
      }
      active = Promise.resolve().then(() => work({ run, temporary, t })).then((result) => {
        t.result ??= result;
      }, (e) => {
        t.error = e.message;
      }).finally(async () => {
        try {
          await refresh();
        } catch (e) {
          t.error ??= e.message;
        }
        t.status = t.error ? 'failed' : 'done';
        active = null;
      });
      return { id };
    },
  };
}
