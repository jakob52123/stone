import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { configFor } from '../src/config.mjs';
import { notify, quietUntil, retryNotifications } from '../src/notify.mjs';
import { openStore } from '../src/storage.mjs';

function fixture(t) {
  const home = mkdtempSync(path.join(tmpdir(), 'ap19-'));
  t.after(() => rmSync(home, { recursive:true, force:true }));
  const file = name => path.join(home, name);
  writeFileSync(file('config.json'), JSON.stringify({ platforms:{ douyin:{enabled:false}, tencent:{enabled:false} } }));
  const cmd = file('notify');
  writeFileSync(cmd, '#!/bin/sh\nprintf "%s\\0" "$1" >> "$AUTOPUB_HOME/messages"\n', {mode:0o700});
  const instant = time => `2030-01-02T${time}:00+08:00`;
  const store = openStore(home, () => Date.parse(instant('02:00')));
  function cli(args, time, command = cmd) {
    const env = { HOME:home, AUTOPUB_HOME:home, TZ:'America/Los_Angeles', AUTOPUB_RUNNER:'fake:offline',
      AUTOPUB_NOTIFY_CMD:command, AUTOPUB_FAKE_NOW:instant(time) };
    const r = spawnSync(process.execPath, ['bin/autopub.mjs', ...args], {env, encoding:'utf8', timeout:10000});
    assert.ifError(r.error); assert.equal(r.status, 0, r.stderr); return r.stdout;
  }
  const messages = () => readFileSync(file('messages'), 'utf8').split('\0').slice(0,-1);
  const meta = () => JSON.parse(readFileSync(file('data/runtime.json')));
  return { store, cli, messages, meta };
}
const noSend = async file => { assert.equal(file, '/usr/bin/osascript'); return { delivered:false, error:'模拟横幅失败' }; };
function channels(t) {
  const old = { cmd:process.env.AUTOPUB_NOTIFY_CMD, runner:process.env.AUTOPUB_RUNNER };
  process.env.AUTOPUB_NOTIFY_CMD = '/mock/notify'; delete process.env.AUTOPUB_RUNNER;
  t.after(() => {
    for (const [key, value] of [['AUTOPUB_NOTIFY_CMD',old.cmd],['AUTOPUB_RUNNER',old.runner]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
}

test('ap19 北京时间跨零点和同日时段均左闭右开', () => {
  function end(time, hours) {
    return quietUntil({config:configFor(hours ? {quietHours:hours} : {}), now:()=>Date.parse(`2030-01-02T${time}:00+08:00`)});
  }
  for (const time of ['23:00','23:30']) assert.equal(end(time), '2030-01-03 09:00');
  for (const time of ['02:00','08:59']) assert.equal(end(time), '2030-01-02 09:00');
  for (const time of ['09:00','22:59']) assert.equal(end(time), null);
  assert.equal(end('12:30','12:30-13:15'), '2030-01-02 13:15');
  assert.equal(end('13:15','12:30-13:15'), null);
});

test('ap19 夜间只弹横幅，暂存去重且横幅失败不计失败', async t => {
  const {store, meta} = fixture(t); channels(t);
  const row = ['douyin','needs_user','登录已失效'];
  const seen = [];
  for (const delivered of [true,false]) {
    const r = await notify(store, ...row, {run:async file => { seen.push(file); return {delivered}; }});
    assert.equal(r.command, null); assert.equal(r.delivered, delivered && process.platform === 'darwin');
  }
  assert.deepEqual(seen, process.platform === 'darwin' ? ['/usr/bin/osascript','/usr/bin/osascript'] : []);
  assert.ok(store.events().every(e => e.quietHours && e.deferred));
  assert.deepEqual(Object.values(meta().nightNotifications), [row]);
  assert.equal(meta().notifyFailures, undefined); assert.equal(meta().pendingNotifications, undefined);
});

test('ap19 即时扫码不暂存，notify --test 夜间仍投递', async t => {
  const {store, cli, messages, meta} = fixture(t); channels(t);
  const r = await notify(store,'kuaishou','上传扫码','测试码',{queue:false,run:noSend});
  assert.equal(r.deferred,false); assert.equal(meta().nightNotifications,undefined);
  const probe = JSON.parse(cli(['notify','--test'],'23:30'));
  assert.equal(probe.command.delivered,true); assert.equal(probe.banner,null);
  assert.deepEqual(messages(),['autopub · test：通知投递测试']); assert.equal(meta().nightNotifications,undefined);
});

test('ap19 早晨 tick 合并补发，命令失败保留、成功清空', async t => {
  const {store, cli, messages, meta} = fixture(t); channels(t);
  for (const [p,msg] of [['douyin','登录已失效'],['tencent','有评论待核对']]) await notify(store,p,'提醒',msg,{run:noSend});
  const status = '夜间暂存：2 条 · 2030-01-02 09:00 起的首次 tick（北京时间）';
  assert.ok(cli(['status'],'02:00').includes(status)); assert.ok(cli(['report'],'02:00').includes(status));
  cli(['tick'],'08:59'); assert.equal(meta().notifyFailures,undefined);
  cli(['tick'],'09:00','/usr/bin/false');
  assert.equal(meta().notifyFailures.count,1); assert.equal(Object.keys(meta().nightNotifications).length,2);
  cli(['tick'],'09:10'); cli(['tick'],'09:20');
  assert.deepEqual(messages(), ['夜里有 2 条提醒\ndouyin：登录已失效\ntencent：有评论待核对']);
  assert.equal(meta().nightNotifications,undefined); assert.ok(!cli(['status'],'09:20').includes('夜间暂存'));
});

test('ap19 补发截断长正文，保留平台且不切断代理对', async t => {
  const {store, cli, messages} = fixture(t); channels(t);
  for (const p of ['douyin','tencent']) await notify(store,p,'提醒','🌙'.repeat(1500),{run:noSend});
  cli(['tick'],'09:00'); const [text] = messages();
  assert.ok(text.isWellFormed() && text.length <= 1500); assert.match(text,/douyin：🌙+…\ntencent：🌙+…$/u);
});

test('ap19 关闭免打扰沿用失败重试，非法格式报配置错误', async t => {
  const {store} = fixture(t); channels(t);
  for (const value of [true,null,5,'9:00-12:00','22:00-24:00','23:00-09:60','12:00-12:00']) {
    assert.throws(()=>configFor({quietHours:value}), /config\.quietHours/);
  }
  store.config.quietHours = configFor({quietHours:false}).quietHours;
  const row = ['tick','提醒','失败后重试'];
  const r = await notify(store,...row,{run:async () => ({delivered:false,error:'测试失败'})});
  assert.equal(r.command.delivered,false); assert.equal(store.meta.notifyFailures.count,1);
  assert.deepEqual(Object.values(store.meta.pendingNotifications),[row]); assert.equal(store.meta.nightNotifications,undefined);
  // A failed daytime retry entering quiet hours should not be sent twice next morning.
  store.config.quietHours = '23:00-09:00'; process.env.AUTOPUB_RUNNER = 'fake:offline';
  await retryNotifications(store);
  assert.deepEqual(Object.values(store.meta.nightNotifications),[row]); assert.deepEqual(store.meta.pendingNotifications,{});
  assert.equal(store.meta.notifyFailures.count,1);
});
