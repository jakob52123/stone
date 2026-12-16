#!/usr/bin/env node
// Offline, explicit local import. No default destination and no evaluation of prototype JS.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

function extractAvatar(html, shape) {
  const pattern = new RegExp(`<svg\\b[^<>]*\\sdata-bot-shape="${shape}"[^<>]*>[\\s\\S]*?</svg>`);
  const svg = html.match(pattern)?.[0];
  if (!svg) throw Error(`未找到 ${shape} 头像`);
  if (
    svg.length > 100000 ||
    /<(?:script|foreignObject|image|use)\b|\bon\w+\s*=|\bhref\s*=/i.test(svg)
  ) throw Error(`${shape} 头像过大或含不安全内容`);
  const shades = svg.search(/<g\b[^<>]*\sdata-part="shades"/);
  if (shades < 0) throw Error(`${shape} 头像缺少墨镜图层`);
  return { svg, shades };
}

export function exportAvatar(source, home) {
  if (!source || !home) {
    throw Error('用法：node scripts/workbench-avatar.mjs <prototype.html> <运行时 home>');
  }
  const html = readFileSync(source, 'utf8');
  const xuanti = extractAvatar(html, 'squircle');
  const fupan = extractAvatar(html, 'shield');
  const { svg, shades } = extractAvatar(html, 'capsule');
  const header = svg.slice(0, svg.indexOf('>') + 1);
  const files = [
    ['bot-xuanti.svg', xuanti.svg],
    ['bot-fupan.svg', fupan.svg],
    ['bot-yunying.svg', svg],
    ['bot-yunying-body.svg', svg.slice(0, shades) + '</svg>'],
    ['bot-yunying-shades.svg', header + svg.slice(shades)],
  ];
  const out = path.join(home, 'app/assets');
  mkdirSync(out, { recursive: true, mode: 0o700 });
  for (const [name, bytes] of files) {
    try {
      writeFileSync(path.join(out, name), bytes, { flag: 'wx', mode: 0o600 });
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      console.log(`已存在：${name}`);
      continue;
    }
    console.log(`已写入：${name}`);
  }
}
if (import.meta.main) {
  try {
    exportAvatar(...process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
