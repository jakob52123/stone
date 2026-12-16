import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportAvatar } from '../scripts/workbench-avatar.mjs';

const script = fileURLToPath(new URL('../scripts/workbench-avatar.mjs', import.meta.url));
const shades = '<g data-part="shades"><rect width="4" height="1"/></g>';
const svg = (shape, body) => `<svg data-bot-shape="${shape}">${body}</svg>`;
const expected = {
  'bot-xuanti.svg': svg('squircle', '<rect/>' + shades),
  'bot-fupan.svg': svg('shield', '<polygon/>' + shades),
  'bot-yunying.svg': svg('capsule', '<ellipse/>' + shades),
  'bot-yunying-body.svg': svg('capsule', '<ellipse/>'),
  'bot-yunying-shades.svg': svg('capsule', shades),
};
const html = `<main>${expected['bot-fupan.svg']}${expected['bot-yunying.svg']}${expected['bot-xuanti.svg']}</main>`;

function fixture(t) {
  const home = mkdtempSync(path.join(tmpdir(), 'av01-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const source = path.join(home, 'prototype.html');
  const assets = path.join(home, 'app/assets');
  writeFileSync(source, html);
  const run = () => execFileSync(process.execPath, [script, source, home], { encoding: 'utf8' }).trim().split('\n').sort();
  const read = () => Object.fromEntries(readdirSync(assets).map(name => [name, readFileSync(path.join(assets, name), 'utf8')]));
  return { source, home, assets, run, read };
}

test('按形状导出三个墨镜头像，另拆运营 Bot 的身体和墨镜', t => {
  const { run, read } = fixture(t);
  assert.deepEqual(run(), Object.keys(expected).map(name => `已写入：${name}`).sort());
  assert.deepEqual(read(), expected);
});

test('重跑逐个报告已存在，保留本地修改', t => {
  const { assets, run, read } = fixture(t);
  run();
  writeFileSync(path.join(assets, 'bot-xuanti.svg'), '<svg/>');
  const before = read();
  assert.deepEqual(run(), Object.keys(expected).map(name => `已存在：${name}`).sort());
  assert.deepEqual(read(), before);
});

test('只缺复盘时只补复盘，不覆盖其他文件', t => {
  const { assets, run, read } = fixture(t);
  run();
  const missing = 'bot-fupan.svg';
  rmSync(path.join(assets, missing));
  writeFileSync(path.join(assets, 'bot-yunying.svg'), '<svg/>');
  const before = read();
  assert.deepEqual(run(), [...Object.keys(before).map(name => `已存在：${name}`), `已写入：${missing}`].sort());
  assert.deepEqual(read(), { ...before, [missing]: expected[missing] });
});

test('任一头像含 script 或缺少墨镜时拒绝整批导出', t => {
  const { source, home, assets } = fixture(t);
  for (const shape of ['squircle', 'shield', 'capsule']) {
    const header = `<svg data-bot-shape="${shape}">`;
    writeFileSync(source, html.replace(header, header + '<script>alert(1)</script>'));
    assert.throws(() => exportAvatar(source, home), /不安全/);
    writeFileSync(source, html.replace(new RegExp(`${header}.*?</svg>`), svg(shape, '<rect/>')));
    assert.throws(() => exportAvatar(source, home), /缺少墨镜图层/);
    assert.equal(existsSync(assets), false);
  }
});
