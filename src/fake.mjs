import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Fixtures are immutable. Sequence cursors are isolated by test home, fixture path and mode.
export function fakeResult(P) {
  const dir = process.env.AUTOPUB_RUNNER.slice('fake:'.length);
  const home = process.env.AUTOPUB_HOME;
  if (!home || !dir || !/^[a-z]+$/.test(P.platform) || !/^[a-z]+$/.test(P.action)) {
    throw new Error('fake runner 需要 AUTOPUB_HOME、夹具目录和有效的平台/动作');
  }
  const file = path.resolve(dir, `${P.platform}.${P.action}.json`);
  const vars = { ...P, coverKind: P.cover ? 'custom' : undefined, shortTitle: P.platformExtra?.shortTitle, category: P.platformExtra?.category, tid: P.platformExtra?.tid, now: process.env.AUTOPUB_FAKE_NOW || new Date().toISOString() };
  let result = JSON.parse(readFileSync(file, 'utf8'), (_, v) =>
    typeof v === 'string' && v.startsWith('$') && Object.hasOwn(vars, v.slice(1)) ? vars[v.slice(1)] : v);
  const split = P.mode && Object.hasOwn(result, P.mode);
  if (split) result = result[P.mode];
  const sequence = Array.isArray(result) ? result : result.sequence;
  if (Array.isArray(sequence)) {
    const cursors = path.join(home, 'data', 'fake');
    mkdirSync(cursors, { recursive: true });
    const key = createHash('sha256').update(file + ':' + (split ? P.mode : '')).digest('hex');
    const cursor = path.join(cursors, key);
    const i = existsSync(cursor) ? Number(readFileSync(cursor, 'utf8')) : 0;
    writeFileSync(cursor, String(i + 1));
    result = sequence[Math.min(i, sequence.length - 1)];
  }
  if (typeof result?.ok !== 'boolean') throw new Error(`fake 夹具无效: ${file}`);
  // Desktop demo fixtures keep a private content list, so pre-send lookup is
  // empty and the subsequent readback observes the exact fake submission.
  if (existsSync(path.join(home, 'app-demo.json'))) {
    const postsFile = path.join(home, 'data', `demo-posts-${P.platform}.json`);
    const posts = existsSync(postsFile) ? JSON.parse(readFileSync(postsFile, 'utf8')) : [];
    if (P.action === 'publish' && P.mode === 'live' && result.status === 'submitted') {
      posts.push({id:P.jobId, title:P.title, createdAt:vars.now, publishAt:P.scheduleAt || vars.now,
        status:P.scheduleAt ? 'scheduled' : P.visibility === 'private' ? 'private' : 'published', url:'https://example.invalid/preview'});
      writeFileSync(postsFile, JSON.stringify(posts), {mode:0o600});
    }
    if (P.action === 'readback' && result.demoPosts) result.posts = posts.filter(p => p.title === P.title);
  }
  return result;
}
