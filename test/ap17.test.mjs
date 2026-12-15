import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { openStore } from '../src/storage.mjs';
import { withKuaishouScan } from '../src/adapters.mjs';

const dir = new URL('../adapters/kuaishou/', import.meta.url);
const source = readFileSync(new URL('publish.js', dir), 'utf8');
const helpers = source.split('/* AP16K_HELPERS_END */')[0];
const watchUploadScan = new Function(`${helpers}\nreturn watchUploadScan;`)();
const line = '2030-01-02T15:55:00.000Z /mock/shots/快手 scan.png\n';

function setup(t, delivered) {
  const home = mkdtempSync(path.join(tmpdir(), 'ap17-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  for (const [key, value] of Object.entries({ AUTOPUB_RUNNER: 'fake:offline', AUTOPUB_NOTIFY_CMD: delivered ? '/usr/bin/true' : '/usr/bin/false' })) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  const store = openStore(home, () => Date.parse('2030-01-02T12:00:00+08:00'));
  store.config.platforms.kuaishou.nickname = '测试小满';
  t.mock.timers.enable({ apis: ['setInterval'] });
  return { store, file: path.join(home, 'data', 'need-scan-kuaishou') };
}

test('ap17：运行中只通知一次，含配置昵称、扫一扫、北京时间和截图', async t => {
  const { store, file } = setup(t, true);
  const result = await withKuaishouScan(store, async marker => {
    assert.equal(marker, file);
    t.mock.timers.tick(3000); // no marker yet
    writeFileSync(marker, line);
    t.mock.timers.tick(3000);
    rmSync(marker);
    writeFileSync(marker, line);
    t.mock.timers.tick(6000);
    return { ok: true };
  });
  assert.deepEqual(result, { ok: true });
  assert.equal(existsSync(file), false);
  const events = store.events().filter(e => e.type === 'notification');
  assert.equal(events.length, 1);
  assert.equal(events[0].delivered, true);
  for (const part of ['autopub kuaishou publish', '测试小满', '首页左上角 → 更多 → 扫一扫', '北京时间 00:10', '/mock/shots/快手 scan.png']) assert.ok(events[0].message.includes(part), part);
});

test('ap17：启动清残留，runner 抛错也清标记并停轮询', async t => {
  const { store, file } = setup(t, true);
  writeFileSync(file, line);
  await assert.rejects(withKuaishouScan(store, async marker => {
    assert.equal(existsSync(marker), false);
    t.mock.timers.tick(3000);
    writeFileSync(marker, line);
    throw new Error('fake runner error');
  }), /fake runner error/);
  assert.equal(existsSync(file), false);
  writeFileSync(file, line);
  t.mock.timers.tick(3000);
  assert.equal(store.events().length, 0);
});

test('ap17：通知失败留记录，不改变运行结果也不补发过期码', async t => {
  const { store } = setup(t, false);
  assert.equal(await withKuaishouScan(store, async marker => {
    writeFileSync(marker, line);
    t.mock.timers.tick(3000);
    return 'dry_run_filled';
  }), 'dry_run_filled');
  assert.equal(store.meta.notifyFailures.count, 1);
  assert.equal(store.events().at(-1).delivered, false);
  assert.equal(Object.keys(store.meta.pendingNotifications ?? {}).length, 0);
});

test('ap17：快手适配器不含开发机绝对路径', () => {
  for (const file of readdirSync(dir).filter(name => name.endsWith('.js'))) {
    assert.doesNotMatch(readFileSync(new URL(file, dir), 'utf8'), /\/Users\//);
  }
});

test('ap17：killAt 收紧空白码等待和扫码轮询，未传标记路径也能交接', async () => {
  for (const blank of [true, false]) {
    let now = 1000;
    const page = { evaluate: async () => ({ blank }) };
    await assert.rejects(watchUploadScan(page, {
      killAt: now + 60000 + 7000, now: () => now, sleep: async ms => { now += ms; },
      clip: async () => 'qr.png', shot: async () => 'scan.png',
    }), e => e.needsUser && e.scan && e.message === '快手上传扫码验证');
    assert.equal(now, 8000);
  }
});

test('ap17：没有标记路径时扫码消失仍继续', async () => {
  let now = 0, visible = true;
  const r = await watchUploadScan({ evaluate: async () => visible ? { blank: false } : null }, {
    now: () => now, sleep: async ms => { now += ms; visible = false; },
    clip: async () => 'qr.png', shot: async () => 'scan.png',
  });
  assert.equal(now, 15000);
  assert.equal(r.cleared, true);
});
