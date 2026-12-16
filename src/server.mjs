import http from 'node:http';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { constants, existsSync, readFileSync, rmSync } from 'node:fs';
import { chmod, link, mkdir, open, readFile, realpath, unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { atomic } from './storage.mjs';
import { lintCopy } from './copy/lint.mjs';
import { readConfig } from './config.mjs';
import { pausedAll, requireUnpaused, reviewDigest, setSwitch } from './app-controls.mjs';
import { commentsView, model, restart, services } from './app-model.mjs';
import { fail, media, stream } from './app-files.mjs';
import { copyCli, taskRunner } from './app-tasks.mjs';

import { createWorkbench } from './workbench.mjs';
import { routes as bots, start as startBots } from './wb-bots.mjs';
import { routes as topics, importTagged } from './wb-topics.mjs';
import { routes as retro } from './wb-retro.mjs';
import { routes as works } from './wb-works.mjs';
import { routes as usage } from './wb-usage.mjs';
import { routes as capture } from './wb-capture.mjs';
import { routes as boards } from './wb-boards.mjs';
import { routes as reviewRoutes } from './wb-review.mjs';
import { routes as copy } from './wb-copy.mjs';

import { helloProof, resourceSigner } from './app-signatures.mjs';
import { routes as assets } from './wb-assets.mjs';
import { routes as memory } from './wb-memory.mjs';
import { routes as accounts } from './wb-accounts.mjs';
import { routes as skills } from './wb-skills.mjs';
import { routes as acp, probeAgents } from './wb-acp.mjs';
import { registry } from './wb-acp-agents.mjs';

const workbenchFiles = new Map([
  ['/', ['index.html', 'text/html']],
  ['/wb/agent-icons/gemini.png', ['agent-icons/gemini.png', 'image/png']],
  ...['workbench.css', 'ui.js', 'chat.js', 'bot.js', 'shell.js', 'auth.js',
    'md.js', 'transcript.js', 'transcript.css', 'composer.js', 'composer-menus.js', 'composer.css',
    'agent-picker.js', 'agent-picker.css', 'agent-icons/glyphs.js',
    'layout-model.js', 'panes.css', 'palette.js', 'settings.js',
    'mod-accounts.js', 'mod-accounts.css',
    'mod-topics.js', 'mod-topics.css',
    ...['assets', 'skills', 'memory', 'acp', 'bots', 'retro', 'works', 'usage', 'capture', 'boards', 'review', 'copy'].flatMap(m => [`mod-${m}.js`, `mod-${m}.css`])].map(
    (f) => ['/wb/' + f, [f, f.endsWith('.css') ? 'text/css' : 'text/javascript']],
  ),
]);
const staticFiles = new Map([['/app.js', [
  'app.js',
  'text/javascript',
]], ['/app.css', ['app.css', 'text/css']]]);
async function tokenFor(dir) {
  const file = path.join(dir, 'token'), epoch = path.join(dir,'header-auth-v1');
  // A former browser may still send the legacy bearer as a cookie on other ports.
  // Retire that value too, not just the old HTTP authentication mechanism.
  if (!existsSync(epoch)) {
    atomic(file, randomBytes(16).toString('hex'));
    atomic(epoch, 'header-v1\n');
  }
  if (!existsSync(file)) {
    const tmp = path.join(dir, randomUUID());
    atomic(tmp, randomBytes(16).toString('hex'));
    try {
      await link(tmp, file);
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    } finally {
      await unlink(tmp);
    }
  }
  const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    await fd.chmod(0o600);
    const token = (await fd.readFile('utf8')).trim();
    if (!/^[a-f0-9]{32}$/.test(token)) throw Error('应用口令文件无效');
    return token;
  } finally {
    await fd.close();
  }
}
const same = (a, b) =>
  typeof a === 'string' && Buffer.byteLength(a) === 32 &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b));
const json = (res, obj, status = 200) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
};
async function body(req, limit = 131072) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) fail('需要 JSON', 415);
  let size = 0;
  const parts = [];
  for await (const b of req) {
    if ((size += b.length) > limit) fail('请求太大', 413);
    parts.push(b);
  }
  let value;
  try {
    value = JSON.parse(Buffer.concat(parts).toString());
  } catch {
    fail('JSON 不合法');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('需要 JSON 对象');
  return value;
}
export async function startServer({ home, port = 47321, now = Date.now }) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('端口不合法');
  const dir = path.join(home, 'app'), info = path.join(dir, 'server.json');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  let token;
  const env = { ...process.env },
    demo = existsSync(path.join(home, 'app-demo.json'));
  if (demo) {
    env.AUTOPUB_RUNNER = 'fake:' + path.join(home, 'fixtures');
    env.AUTOPUB_AI_CMD = fileURLToPath(new URL('../scripts/app-demo-ai.mjs', import.meta.url));
    delete env.AUTOPUB_NOTIFY_CMD;
    delete env.AUTOPUB_FAKE_NOW;
  }
  // Service probes are never on the summary request path.
  const demoRestarts = new Set();
  async function probe() {
    const current = await services(home, demo);
    for (const key of demoRestarts) current[key].state = 'running';
    return current;
  }
  let svc = await probe(), snapshot = await model(home, svc, demo), revision = 0;
  const refresh = async () => {
    const rev = ++revision;
    const s = await model(home, svc, demo);
    if (rev === revision) snapshot = s;
    return s;
  };
  let wb;
  const bench = () => wb ??= createWorkbench(home, demo);
  const signer = resourceSigner();
  const modules = [
    ...assets({home, ...(demo ? { download: async () => { throw Error('离线演示不会下载链接'); } } : {})}),
    ...memory({home}),
    ...bots({ home }), ...retro({ home }), ...works({ home }), ...usage({ home }),
    ...capture({ home, ...(demo ? { scan: async () => ({ status: 'unavailable' }),
      download: async () => { throw Error('离线'); } } : {}) }),
    ...boards({ home }), ...reviewRoutes({ home }), ...copy({ home }),
    ...skills({home, personalDir: demo ? path.join(home,'demo-skills') : undefined}),
    ...acp({ home, list: demo
      ? async () => registry.map(({ id, name }) => ({ id, name, available: false, capabilities: {} }))
      : options => probeAgents({ ...options, entries: registry.filter(a => a.id === 'gemini') }) }),
  ];
  const tasks = taskRunner(home, env, refresh), picked = new Map(), grants = new Map();
  modules.push(...accounts({ home, tasks }));
  const selected = (kind, id) => {
    const a = picked.get(kind);
    if (!a || a.id !== id) fail('请重新选择文件');
    return a;
  };
  const job = async (id) => {
    if (typeof id !== 'string' || !/^job-[\w-]+$/.test(id)) fail('找不到作品', 404);
    const j = JSON.parse(await readFile(path.join(home, 'data/jobs', id + '.json'), 'utf8'));
    if (j.id !== id) fail('任务数据不符');
    return j;
  };
  async function shot(j, p, i) {
    const file = j.targets.find((t) => t.platform === p)?.shots?.[i];
    if (!file) fail('未保存预填截图', 404);
    const root = await realpath(path.join(home, 'data/shots')), a = await media('image', file);
    if (!a.file.startsWith(root + path.sep)) fail('截图不属于本次任务', 403);
    return a;
  }
  async function review(id) {
    const j = await job(id);
    const remaining = j.targets.filter((t) => t.state !== 'cancelled'), config = readConfig(home);
    if (
      !remaining.length ||
      !remaining.every((t) =>
        t.state === 'dry_run_ok' && !t.holdReason && t.dryRun?.copyDigest && t.shots?.length
      )
    ) fail('须先完成所有平台的预填检查', 409);
    const targets = [];
    for (const t of remaining) {
      const shots = [];
      for (let i = 0; i < t.shots.length; i++) {
        await shot(j, t.platform, i);
        shots.push(`/api/shot/${id}/${t.platform}/${i}`);
      }
      targets.push({
        platform: t.platform,
        nickname: config.platforms[t.platform]?.nickname,
        title: t.title,
        desc: t.desc,
        tags: t.tags,
        scheduleAt: t.scheduleAt,
        visibility: t.visibility,
        shots,
      });
    }
    const proof = randomUUID();
    for (const [k, v] of grants) if (v.id === id || v.until < Date.now()) grants.delete(k);
    const commands = remaining.length === j.targets.length ? [null] : remaining.map((t) => t.platform);
    grants.set(proof, {
      id,
      digest: reviewDigest(j, config),
      until: Date.now() + 30 * 60_000,
      commands: commands.map((platform) => ({ platform, reviewed: reviewDigest(j, config, platform) })),
    });
    return { proof, targets };
  }
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; media-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'",
    );
    try {
      if (!token) fail('服务正在初始化',503);
      const hosts = [`localhost:${port}`, `127.0.0.1:${port}`];
      if (!hosts.includes(req.headers.host)) fail('主机不允许', 421);
      if (
        ['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method) && req.headers.origin !== undefined &&
        !hosts.some((h) => req.headers.origin === 'http://' + h)
      ) fail('来源不允许', 403);
      const u = new URL(req.url, 'http://127.0.0.1'), p = u.pathname, get = req.method === 'GET';
      if (get && p === '/api/hello') {
        const nonce = u.searchParams.get('nonce');
        if (u.searchParams.size !== 1 || !nonce || nonce.length > 256) fail('挑战无效');
        return json(res, { proof: helloProof(token, nonce) });
      }
      const publicFile = get && (workbenchFiles.has(p) || staticFiles.has(p) || p === '/panel');
      if (!publicFile && !same(req.headers['x-autopub-token'], token) && !((get || req.method === 'HEAD') && signer.accepts(u))) fail('未授权', 401);
      if (req.method === 'POST' && p === '/api/resource-url') return json(res, { url: signer.sign((await body(req)).path) });
      const video = p === '/api/wb/review/video';
      const method = video && req.method === 'HEAD' ? 'GET' : req.method;
      const route = modules.find(r => r.path === p && r.method === method);
      if (route) {
        const result = await route.handle(req, u, method === 'GET' ? undefined : await body(req));
        if (!result.file) return json(res, result.json, result.status);
        if (video) return await stream(req, res, await media('video', result.file));
        const fd = await open(result.file, constants.O_RDONLY | constants.O_NOFOLLOW);
        try { res.setHeader('Content-Type', result.mime); return res.end(await fd.readFile()); } finally { await fd.close(); }
      }
      if (get && workbenchFiles.has(p)) {
        const [f, mime] = workbenchFiles.get(p);
        res.setHeader(
          'Content-Security-Policy',
          "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; media-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'",
        );
        const content = await readFile(new URL('../app/workbench/' + f, import.meta.url));
        res.writeHead(200, { 'Content-Type': mime + '; charset=utf-8' });
        return res.end(content);
      }
      if (get && /^\/wb\/bot-yunying(?:-body|-shades)?\.svg$/.test(p)) {
        const fd = await open(
          path.join(dir, 'assets', path.basename(p)),
          constants.O_RDONLY | constants.O_NOFOLLOW,
        );
        try {
          const bytes = await fd.readFile();
          res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
          res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
          return res.end(bytes);
        } finally {
          await fd.close();
        }
      }
      if (p.startsWith('/api/workbench/')) {
        const action = p.slice('/api/workbench/'.length);
        if (get && action === 'events') return bench().listen(res);
        if (get && action === 'state') return json(res, bench().state());
        if (req.method === 'POST') return json(res, await bench().post(action,
          await body(req, action === 'draft' ? 2 * 1024 * 1024 : undefined)));
        fail('没有这个接口', 404);
      }
      if (get && p === '/panel') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(await readFile(new URL('../app/web/index.html', import.meta.url)));
        return;
      }
      if (get && staticFiles.has(p)) {
        const [f, mime] = staticFiles.get(p),
          content = await readFile(new URL('../app/web/' + f, import.meta.url));
        res.writeHead(200, { 'Content-Type': mime + '; charset=utf-8' });
        res.end(content);
        return;
      }
      if (get && p === '/favicon.ico') {
        res.writeHead(204);
        return res.end();
      }
      if (get && p === '/api/health') return json(res, { ok: true });
      if (get && p === '/api/summary') {
        return json(res, { ...snapshot.view.summary, pausedAll: pausedAll(home) });
      }
      if (get && p === '/api/view') return json(res, (await refresh()).view);
      if (get && p === '/api/comments') return json(res, await commentsView(home));
      if (get && p.startsWith('/api/tasks/')) return json(res, tasks.get(p.slice(11)));
      if (get || req.method === 'HEAD') {
        const [, api, kind, id, platform, index] = p.split('/');
        if (api === 'api' && kind === 'file' && id === picked.get('video')?.id && id) {
          return await stream(req, res, picked.get('video'));
        }
        if (api === 'api' && kind === 'cover') {
          return await stream(req, res, await media('image', (await job(id)).cover));
        }
        if (api === 'api' && kind === 'shot' && /^\d+$/.test(index)) {
          return await stream(req, res, await shot(await job(id), platform, Number(index)));
        }
      }
      if (req.method !== 'POST') fail('没有这个接口', 404);
      const b = await body(req), start = (label, fn) => json(res, tasks.start(label, fn), 202);
      if (p === '/api/pause-all' || p === '/api/auto-reply') {
        if (p === '/api/auto-reply' && b.enabled === true && b.confirmed !== true) {
          fail('请明确确认自动回复', 409);
        }
        return json(
          res,
          await setSwitch(
            home,
            p === '/api/pause-all' ? 'pausedAll' : 'commentsAutoReply',
            p === '/api/pause-all' ? b.paused : b.enabled,
          ),
        );
      }
      if (p === '/api/release-selection') {
        for (const [kind, asset] of picked) if (b[kind] === asset.id) picked.delete(kind);
        return json(res, { ok: true });
      }
      if (p === '/api/select') {
        if (!['video', 'image', 'card'].includes(b.kind)) fail('未知文件类型');
        picked.delete(b.kind);
        if (b.path === null) return json(res, { id: null });
        const a = await media(b.kind, b.path);
        picked.set(b.kind, a);
        return json(res, { id: a.id, url: b.kind === 'video' ? '/api/file/' + a.id : null });
      }
      if (p === '/api/lint') {
        return json(res, lintCopy(b.targets, { limits: readConfig(home).platforms }));
      }
      if (p === '/api/draft') {
        const card = selected('card', b.card).file;
        if (
          !Array.isArray(b.platforms) || !b.platforms.length ||
          !b.platforms.every((p) => snapshot.view.accounts.some((a) => a.platform === p && a.available))
        ) fail('请选择可用平台');
        return start(
          '正在起草文案',
          async ({ run }) =>
            JSON.parse(
              await run([card, '--platforms', b.platforms.join(',')], { bin: copyCli, accept: [0, 2] }),
            ),
        );
      }
      if (p === '/api/preflight') {
        const spec = {
          video: selected('video', b.video).file,
          cover: b.cover ? selected('image', b.cover).file : null,
          aiDeclared: b.aiDeclared,
          targets: b.targets,
        };
        if (
          !Array.isArray(b.targets) || !b.targets.length ||
          !b.targets.every((t) =>
            snapshot.view.accounts.some((a) => a.platform === t.platform && a.available)
          )
        ) fail('请选择可用平台');
        return start('正在建立任务', async ({ temporary, run, t }) => {
          const id = (await temporary(JSON.stringify(spec), (f) => run(['job', 'create', '--spec', f])))
            .trim();
          for (const [i, x] of spec.targets.entries()) {
            t.label = `预填 ${i + 1}/${spec.targets.length} · ${
              snapshot.view.accounts.find((a) => a.platform === x.platform).name
            }`;
            await run(['publish', id, '--platform', x.platform, '--dry-run']);
          }
          return review(id);
        });
      }
      if (p === '/api/review') return json(res, await review(b.jobId));
      if (p === '/api/confirm') {
        requireUnpaused(home);
        const g = grants.get(b.proof);
        if (
          !g || b.confirmed !== true || g.until < Date.now() ||
          reviewDigest(await job(g.id), readConfig(home)) !== g.digest
        ) {
          fail('请先查看最新预填结果并明确确认', 409);
        }
        if (!grants.delete(b.proof)) fail('已确认过此操作', 409);
        return start(
          '正在提交授权',
          async ({ run }) => {
            for (const { platform, reviewed } of g.commands) {
              await run(['publish', g.id, ...(platform ? ['--platform', platform] : []), '--live'], {
                live: true,
                reviewed,
              });
            }
          },
        );
      }
      if (p === '/api/action') {
        const { action, platform } = b;
        const account = snapshot.view.accounts.find((a) => a.platform === platform);
        if (['cancel', 'login', 'retry', 'preflight', 'reply', 'skip'].includes(action) && !account) {
          fail('平台不可用');
        }
        const byJob = ['cancel', 'retry', 'preflight'].includes(action);
        if (byJob) await job(b.jobId);
        const jp = [b.jobId, '--platform', platform];
        const cmds = {
          cancel: ['job', 'cancel', ...jp],
          retry: ['retry', ...jp, '--force'],
          preflight: ['publish', ...jp, '--dry-run'],
          login: ['login', '--platform', platform],
          reconcile: ['reconcile'],
          pull: ['comments', 'run', '--dry-run'],
        };
        if (Object.hasOwn(cmds, action)) {
          return start('正在处理', ({ run }) => run(cmds[action]).then(() => null));
        }
        if (action === 'restart') {
          return start('正在重启服务', async () => {
            await restart(b.service, demo);
            if (demo) demoRestarts.add(b.service);
            svc = await probe();
          });
        }
        if (action === 'skip' || action === 'reply') {
          if (
            ![b.post, b.comment].every((v) => typeof v === 'string' && v.length && !v.startsWith('-'))
          ) fail('评论编号无效');
          const args = [
            'comments',
            action,
            '--platform',
            platform,
            '--post',
            b.post,
            '--comment',
            b.comment,
          ];
          if (action === 'skip') return start('正在标记不回', ({ run }) => run(args).then(() => null));
          requireUnpaused(home);
          if (b.confirmed !== true || typeof b.text !== 'string' || !b.text.trim()) {
            fail('请明确确认回复内容', 409);
          }
          return start(
            '正在发送这条回复',
            ({ run, temporary }) =>
              temporary(b.text, (f) => run([...args, '--text-file', f, '--live'], { live: true })).then(
                () => null,
              ),
          );
        }
      }
      fail('没有这个接口', 404);
    } catch (e) {
      if (!res.headersSent && !res.destroyed) {
        json(
          res,
          { error: e.message },
          e.status ?? (e.code === 'ENOENT' ? 404 : /暂停|锁已占用/.test(e.message) ? 409 : 400),
        );
      } else res.destroy();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  port = server.address().port;
  const record = { port, pid: process.pid, startedAt: new Date().toISOString() };
  try {
    token = await tokenFor(dir); // bind first; never invalidate a running service on EADDRINUSE
    await bench().recover();
    modules.push(...topics({ home, workbench: bench() }));
    await importTagged(home).catch(() => console.error('选题导入失败，请检查素材和选题文件'));
    atomic(info, JSON.stringify(record));
  } catch (e) {
    server.close();
    throw e;
  }
  let botClock;
  try {
    botClock = startBots({ home, now, demo, workbench: bench(), patrol: async () => {
      const { accounts, upcoming, recent, attention } = snapshot;
      const { pending } = await commentsView(home);
      return { accounts, attention, upcoming, recent, pending: pending.slice(0, 30) };
    } });
  } catch (error) {
    server.close(); cleanup(); throw error;
  }
  let refreshing = false;
  const timer = setInterval(async () => {
    if (refreshing) return;
    refreshing = true;
    try {
      svc = await probe();
      await refresh();
    } catch (e) {
      console.error('刷新状态失败：' + e.message);
    } finally {
      refreshing = false;
    }
  }, 10000);
  timer.unref();
  function cleanup() {
    try {
      if (readFileSync(info, 'utf8') === JSON.stringify(record)) rmSync(info);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
  }
  process.once('exit', cleanup);
  return {
    port,
    async close() {
      clearInterval(timer);
      await Promise.all([botClock.stop(), wb?.close()]);
      await new Promise((r) => server.close(r));
      await tasks.idle;
      cleanup();
      process.off('exit', cleanup);
    },
  };
}
export async function serve(options) {
  const s = await startServer(options);
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await s.close();
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  return s;
}
