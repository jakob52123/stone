#!/usr/bin/env node
import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { draftCopy } from '../src/copy/draft.mjs';

const usage = '用法：copy-draft.mjs [制作卡路径] [--script 剧本] [--platforms douyin,tencent] [--out 文件.json]';
try {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      script: { type: 'string' }, platforms: { type: 'string' },
      out: { type: 'string' }, help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(usage);
  } else {
    if (positionals.length > 1 || (!positionals.length && !values.script)) throw new Error(usage);
    const draft = await draftCopy({
      cardPath: positionals[0], scriptPath: values.script,
      platforms: values.platforms?.split(',').map(p => p.trim()),
    });
    const json = JSON.stringify(draft, null, 2) + '\n';
    if (values.out) await writeFile(values.out, json);
    else process.stdout.write(json);
    if (!draft.lint.ok) process.exitCode = 2;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
