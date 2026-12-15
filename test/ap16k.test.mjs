import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { checkLimits } from '../src/copy/limits.mjs';

const source = readFileSync(new URL('../adapters/kuaishou/publish.js', import.meta.url), 'utf8');
const block = source.slice(source.indexOf('/* AP16K_HELPERS_START */'), source.indexOf('/* AP16K_HELPERS_END */'));
const load = new Function(`return (async () => { ${block}\nreturn { composeCaption, civil, splitCaption, checkCaption, watchUploadScan }; })()`);
const helpers = await load();

function tempScan() {
  const dir = mkdtempSync(path.join(tmpdir(), 'ap16k-scan-'));
  return { dir, file: path.join(dir, 'NEED_SCAN') };
}

test('ap16k: 描述按标题换行正文和话题来回拆开', () => {
  const title = 'autopub-dryrun-1';
  const desc = '第二行';
  const tags = ['甲', '乙'];
  const back = helpers.splitCaption(helpers.composeCaption(title, desc, tags), tags.length);
  assert.deepEqual(back, { title, desc, tags });
});

test('ap16k: 话题连同正文里的 # 超过 3 个就拒绝', () => {
  const limits = { tagsMax: 3, descMax: 500 };
  assert.throws(() => helpers.checkCaption('标题', '描述', ['甲', '乙', '丙', '丁'], limits), /话题超过上限/);
  assert.throws(() => helpers.checkCaption('标题#甲', '描述', ['乙', '丙', '丁'], limits), /话题超过上限/);
});

test('ap16k: 描述超过 descMax 拒绝', () => {
  const limits = { tagsMax: 3, descMax: 500 };
  assert.throws(() => helpers.checkCaption('标', '字'.repeat(500), [], limits), /描述超过字数上限/);
  const issues = [];
  checkLimits({ platform: 'kuaishou', title: '标', desc: '字'.repeat(500), tags: [] }, limits, (_field, reason) => issues.push(reason));
  assert.match(issues.join('\n'), /超过 500/);
});

test('ap16k: 北京时间换成美西再换回去', () => {
  const instant = Date.parse('2026-12-16T20:00:00+08:00');
  assert.equal(helpers.civil(instant, 'America/Los_Angeles'), '2026-12-16 04:00');
  assert.equal(helpers.civil(instant, 'Asia/Shanghai'), '2026-12-16 20:00');
  const back = Date.parse(helpers.civil(instant, 'America/Los_Angeles').replace(' ', 'T') + ':00-08:00');
  assert.equal(helpers.civil(back, 'Asia/Shanghai'), '2026-12-16 20:00');
});

test('ap16k: 没有扫码弹框时不写 NEED_SCAN', async () => {
  const { dir, file } = tempScan();
  try {
    const page = { evaluate: async () => null };
    const result = await helpers.watchUploadScan(page, {
      sleep: async () => { throw new Error('不该等待'); }, shot: async () => 'full.png', clip: async () => 'qr.png',
      fs: { writeFile, unlink }, now: () => Date.now(), needScanFile: file,
    });
    assert.equal(result.appeared, false);
    assert.equal(existsSync(file), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('ap16k: 扫码弹框消失后删除 NEED_SCAN', async () => {
  const { dir, file } = tempScan();
  let calls = 0;
  try {
    const page = { evaluate: async () => (++calls === 1 ? { blank: false, box: null } : null) };
    const result = await helpers.watchUploadScan(page, {
      sleep: async () => {}, shot: async () => 'full.png', clip: async () => 'qr.png',
      fs: { writeFile, unlink }, now: () => Date.now(), needScanFile: file, intervalMs: 0, maxMs: 60000,
    });
    assert.equal(result.cleared, true);
    assert.equal(existsSync(file), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('ap16k: 扫码超时 needs_user 且原因是快手上传扫码验证', async () => {
  const { dir, file } = tempScan();
  try {
    const page = { evaluate: async () => ({ blank: true, box: { x: 1, y: 2, width: 120, height: 120 } }) };
    await assert.rejects(() => helpers.watchUploadScan(page, {
      sleep: async () => {}, shot: async () => 'full.png', clip: async () => 'qr.png',
      fs: { writeFile, unlink }, now: () => Date.now(), needScanFile: file, blankWaitMs: 0, maxMs: 0,
    }), error => error.message === '快手上传扫码验证' && error.needsUser === true);
    assert.match(await readFile(file, 'utf8'), /qr\.png/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
