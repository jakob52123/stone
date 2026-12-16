#!/usr/bin/env node
import { readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { login, requireLive } from '../src/adapters.mjs';
import { commentAction, runComments } from '../src/comments.mjs';
import { reviewDigest } from '../src/app-controls.mjs';
import { createJob } from '../src/jobs.mjs';
import { readConfig } from '../src/config.mjs';
import { draftPlan, previewPlan } from '../src/plan.mjs';
import { preview } from '../src/launchd.mjs';
import { notify, retryNotifications } from '../src/notify.mjs';
import { publish, retry, retryAdvice } from '../src/publish.mjs';
import { change, recover, reconcile } from '../src/reconcile.mjs';
import { health, statusLine, writeReport } from '../src/report.mjs';
import { checkedReplay } from '../src/state.mjs';
import { browserLocked, locked, openStore } from '../src/storage.mjs';
import { browserBusy, heartbeat, tick, tickError } from '../src/tick.mjs';

const help = `autopub · 时间均为北京时间 Asia/Shanghai
  autopub job create --video <mp4> --card <制作卡或台词稿.md> [--at "YYYY-MM-DD HH:MM"]
                     [--platforms douyin,tencent] [--cover <图>] [--dry-copy] [--allow-duplicate <平台>[,<平台>]]
    省略 --at 使用下一次 defaultPublishTime；--dry-copy 只打印文案和排期，不建任务。
  autopub job create --spec <file.json> [--allow-duplicate <平台>[,<平台>]]
  autopub job cancel <job> --platform p
  autopub publish <job> [--platform p] (--dry-run | --live)
  autopub reconcile
  autopub retry <job> --platform p --force [--live]
  autopub comments run [--platform p] (--dry-run | --live)
  autopub comments reply --platform p --post id --comment id --text-file file --live
  autopub comments skip --platform p --post id --comment id
  autopub topic add "<链接或一句话>"
  autopub topic list
  autopub app-server [--port 47321]
  autopub login --platform p
  autopub tick [--live]
  autopub status [job] [--json]
  autopub report
  autopub notify --test
  autopub launchd install --print
--live 必须同时将 AUTOPUB_ALLOW_LIVE 设为 1；不带 --live 的 tick 不发送，retry 仅对账检查。
login 只核对昵称，不代为登录。`;

function parse(args) {
  const { positionals, values, tokens } = parseArgs({ args, allowPositionals: true, tokens: true, options: {
    port: { type:'string' }, post: {type:'string'}, comment: {type:'string'}, 'text-file': {type:'string'},
    spec: { type: 'string' }, platform: { type: 'string' }, live: { type: 'boolean' }, 'dry-run': { type: 'boolean' },
    test: { type: 'boolean' }, force: { type: 'boolean' }, json: { type: 'boolean' }, print: { type: 'boolean' },
    video: { type: 'string' }, card: { type: 'string' }, at: { type: 'string' },
    platforms: { type: 'string' }, cover: { type: 'string' }, 'dry-copy': { type: 'boolean' }, 'allow-duplicate': { type: 'string' },
  } });
  const [cmd, sub, id] = positionals;
  const cancel = cmd === 'job' && sub === 'cancel';
  const command = cancel ? 'cancel' : cmd, arg = cancel ? id : sub;
  const allowed = {
    cancel: ['platform'], job: ['spec', 'video', 'card', 'at', 'platforms', 'cover', 'dry-copy', 'allow-duplicate'], publish: ['platform', 'dry-run', 'live'], reconcile: [], retry: ['platform', 'force', 'live'],
    'app-server':['port'], comments: arg === 'run' ? ['platform', 'dry-run', 'live'] : ['platform','post','comment',...(arg === 'reply' ? ['text-file','live'] : [])], login: ['platform'], tick: ['live'], status: ['json'], report: [], notify:['test'], launchd: ['print'],
  };
  const invalid = () => { throw new Error('命令或参数错误，请查看 autopub --help'); };
  if (!Object.hasOwn(allowed, command) || (cancel ? positionals.length !== 3 || !values.platform : command === 'cancel' || positionals.length > 2) ||
      Object.keys(values).some(key => !allowed[command].includes(key)) ||
      tokens.filter(t => t.kind === 'option').length !== Object.keys(values).length ||
      ('platform' in values && !values.platform)) invalid();
  if (command === 'job') {
    if (arg !== 'create' || ('allow-duplicate' in values && !/^[a-z]+(?:,[a-z]+)*$/.test(values['allow-duplicate']))) invalid();
    if ('spec' in values ? !values.spec || Object.keys(values).some(k => !['spec', 'allow-duplicate'].includes(k)) : !values.video || !values.card) invalid();
  }
  if (command === 'notify' && (!values.test || arg)) invalid();
  if (command === 'comments' && arg !== 'run' && (!['skip','reply'].includes(arg) || allowed.comments.some(k => !values[k]))) invalid();
  if (command === 'app-server' && (arg || ('port' in values && !/^\d{1,5}$/.test(values.port)))) invalid();
  if (command === 'launchd' && (arg !== 'install' || !values.print)) invalid();
  if (['publish', 'retry'].includes(command) && !arg) invalid();
  if (command === 'login' && !values.platform) invalid();
  if (['reconcile', 'login', 'report', 'tick'].includes(command) && positionals.length !== 1) invalid();
  if ((command === 'publish' || command === 'comments' && arg === 'run') && !!values.live === !!values['dry-run']) {
    throw new Error('必须且只能选择 --dry-run 或 --live');
  }
  if (values.live && command !== 'comments') requireLive(values.live);
  return { command, arg, options: values };
}

async function execute(store, command, arg, options, plan) {
  const { live, platform } = options;
  switch (command) {
    case 'notify': {
      const {command,banner,delivered} = await notify(store,'autopub','test','通知投递测试',{queue:false,test:true});
      console.log(JSON.stringify({command,banner,delivered}));
      return delivered;
    }
    case 'job': {
      const spec = plan ? previewPlan(plan, store.config, store.now()) : JSON.parse(readFileSync(options.spec, 'utf8'));
      const base = plan ? process.cwd() : path.dirname(path.resolve(options.spec));
      const { id, warnings } = createJob(store, spec, base, { allowDuplicate: options['allow-duplicate'] });
      if (!plan) for (const warning of warnings) console.error(`提醒：${warning.platform} ${warning.reason}`);
      console.log(id);
      return true;
    }
    case 'cancel': {
      const job = store.job(arg);
      const t = job.targets.find(t => t.platform === platform);
      if (!t) throw new Error('任务不包含指定平台');
      const facts = checkedReplay(store, job.id, t);
      change(store, job, t, 'cancel', t.state === 'needs_attention' ? facts : { attemptAt: t.attemptAt });
      console.log(statusLine(job));
      return true;
    }
    case 'publish': case 'retry': {
      const job = store.job(arg);
      if (command === 'publish' && live && process.env.AUTOPUB_APP_REVIEW_DIGEST &&
          reviewDigest(job, store.config, platform) !== process.env.AUTOPUB_APP_REVIEW_DIGEST) {
        throw new Error('作品或账号已变更，请重新核对后确认');
      }
      const ok = await (command === 'retry' ? retry : publish)(store, job, options);
      console.log(statusLine(job));
      if (ok && command === 'retry' && !live) {
        const t = job.targets.find(t => t.platform === platform);
        if (t.state === 'needs_attention') console.log(checkedReplay(store, job.id, t).attempted
          ? '该目标点过发布，只能回读核对，不能重发；请到内容管理核实'
          : t.holdReason ? retryAdvice(job,t) : '本次 readback 确认空列表，未发送；live 时必须重新确认。');
      }
      return ok;
    }
    case 'reconcile': return reconcile(store);
    case 'comments': return arg === 'run' ? runComments(store, options) : commentAction(store,arg,options);
    case 'login': {
      const ok = await login(store, platform);
      const { nickname, message } = store.meta.logins[platform];
      if (ok) console.log(`${platform} 已登录 · ${nickname}`);
      else console.error(`${platform} ${message}`);
      return ok;
    }
    case 'tick': return tick(store, live);
    case 'status': {
      const data = arg ? store.job(arg) : store.jobs();
      const { summary, todo } = health(store);
      (options.json ? console.error : console.log)([summary, ...todo.map(item => `要你处理：${item}`)].join('\n'));
      console.log(options.json ? JSON.stringify(data, null, 2) : (arg ? statusLine(data) : data.map(statusLine).join('\n')));
      return true;
    }
    case 'report': return true;
  }
}

export async function main(args) {
  if (!args.length || ['--help', '-h'].includes(args[0])) return console.log(help);
  const home = path.resolve(process.env.AUTOPUB_HOME || path.join(homedir(), '.autopub'));
  let handled = false;
  try {
    await run(args, home, async (error, store, now) => {
      handled = true;
      await tickError(home, error, store, now, true, args.includes('--live'));
    });
  } catch (error) {
    if (args[0] === 'tick' && !handled && !(process.env.AUTOPUB_RUNNER && !process.env.AUTOPUB_HOME)) {
      await tickError(home, error);
    }
    throw error;
  }
}

async function run(args, home, onTickError) {
  if (args[0] === 'topic') {
    const { addTopic, listTopics } = await import('../src/wb-topics.mjs');
    if (args[1] === 'add' && args.length === 3) return console.log(JSON.stringify(await addTopic(home, args[2])));
    if (args[1] === 'list' && args.length === 2) return console.log(JSON.stringify(listTopics(home), null, 2));
    throw Error('用法：autopub topic add "<链接或一句话>" 或 autopub topic list');
  }
  const { command, arg, options } = parse(args);
  if (command === 'app-server') return (await import('../src/server.mjs')).serve({home,port:Number(options.port ?? 47321)});
  if (command === 'launchd') return console.log(preview(home));
  const fake = process.env.AUTOPUB_RUNNER?.startsWith('fake:');
  if (fake && !process.env.AUTOPUB_HOME) throw new Error('fake runner 必须使用单独的 AUTOPUB_HOME');
  let now = Date.now;
  if (process.env.AUTOPUB_FAKE_NOW) {
    const ms = Date.parse(process.env.AUTOPUB_FAKE_NOW);
    if (!fake || !Number.isFinite(ms) || !/(Z|[+-]\d\d:\d\d)$/.test(process.env.AUTOPUB_FAKE_NOW)) {
      throw new Error('AUTOPUB_FAKE_NOW 仅支持 fake runner 的带时区 ISO 时间');
    }
    now = () => ms;
  }
  let plan;
  if (command === 'job' && options.video) {
    const config = readConfig(home);
    plan = await draftPlan(options, config, now());
    if (options['dry-copy']) {
      previewPlan(plan, config, now());
      return;
    }
  }
  await locked(home, async () => {
    const scheduled = command === 'tick';
    let store;
    try {
      store = openStore(home, now);
      if (scheduled) {
        heartbeat(store, options.live, null);
        await retryNotifications(store);
      }
      recover(store);
      const work = () => execute(store, command, arg, options, plan);
      const needsBrowser = ['publish','retry','reconcile','comments','login','tick'].includes(command) && !(command === 'comments' && arg === 'skip');
      let ok;
      try {
        ok = await (needsBrowser ? browserLocked(work) : work());
      } catch (error) {
        if (!scheduled || error.code !== 'BROWSER_BUSY') throw error;
        store.event({ type:'tick_skipped', message:error.message });
        await browserBusy(store, error, options.live);
        heartbeat(store, options.live, false, error.message);
        writeReport(store);
        return;
      }
      if (scheduled) {
        heartbeat(store, options.live, ok, ok ? null : '有操作未确认成功，请核对报告');
        writeReport(store);
        if (ok) rmSync(path.join(home,'data/tick-error.json'),{force:true});
      }
      if (!ok) {
        process.exitCode = 1;
        console.error(`有操作未确认成功，请检查 ${path.join(home, 'data/report.md')} 和 events.jsonl，不要直接重发。`);
      }
    } catch (error) {
      if (scheduled) await onTickError(error, store, now);
      throw error;
    } finally {
      if (!scheduled && store) try {
        const report = writeReport(store);
        if (command === 'report') console.log(report);
      } catch (error) {
        console.error(`生成报告失败：${error.message}`);
        if (command === 'report') process.exitCode = 1;
      }
    }
  });
}

if (import.meta.main) main(process.argv.slice(2)).catch(error => {
  console.error(`autopub: ${error.message}`);
  process.exitCode = 1;
});
