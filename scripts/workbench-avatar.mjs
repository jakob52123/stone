#!/usr/bin/env node
// Offline, explicit local import. No default destination and no evaluation of prototype JS.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
export function exportAvatar(source, home) {
  if (!source || !home) {
    throw Error('用法：node scripts/workbench-avatar.mjs <prototype.html> <运行时 home>');
  }
  const svg = readFileSync(source, 'utf8').match(
    /<svg\b[^<>]*\bdata-bot-shape="capsule"[^<>]*>[\s\S]*?<\/svg>/,
  )?.[0];
  if (
    !svg || svg.length > 100000 ||
    /<(?:script|foreignObject|image|use)\b|\bon\w+\s*=|\bhref\s*=/i.test(svg)
  ) throw Error('未找到预期的独立运营头像');
  const start = svg.indexOf('<g data-part="shades"'), header = svg.slice(0, svg.indexOf('>') + 1);
  if (start < 0) throw Error('头像缺少墨镜图层');
  const out = path.join(home, 'app/assets');
  mkdirSync(out, { recursive: true, mode: 0o700 });
  for (
    const [suffix, bytes] of [['', svg], ['-body', svg.slice(0, start) + '</svg>'], [
      '-shades',
      header + svg.slice(start),
    ]]
  ) writeFileSync(path.join(out, 'bot-yunying' + suffix + '.svg'), bytes, { flag: 'wx', mode: 0o600 });
}
if (import.meta.main) {
  try {
    exportAvatar(...process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
