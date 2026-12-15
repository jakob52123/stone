import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { closeSync, fstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs';

// Read in bounded chunks. Both ends of the read must refer to the same unchanged file.
export function fingerprint(file) {
  const realpath = realpathSync(file);
  const fd = openSync(realpath, 'r');
  try {
    const before = fstatSync(fd);
    if (!before.isFile()) throw new Error('媒体必须是普通文件');
    const hash = createHash('sha256');
    const chunk = Buffer.allocUnsafe(1024 * 1024);
    let size = 0;
    for (;;) {
      const n = readSync(fd, chunk);
      if (!n) break;
      size += n;
      hash.update(chunk.subarray(0, n));
    }
    const after = statSync(file);
    if (size !== before.size || ['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs'].some(k => before[k] !== after[k])) {
      throw new Error('计算指纹期间媒体发生变化');
    }
    return { realpath, size, mtimeMs: before.mtimeMs, sha256: hash.digest('hex') };
  } finally { closeSync(fd); }
}

export function mediaFor(job) {
  return { video: fingerprint(job.video), cover: job.cover ? fingerprint(job.cover) : null };
}

export function mediaMatches(job, expected) {
  try {
    const actual = mediaFor(job);
    return ['video', 'cover'].every(k => actual[k] === null ? expected?.[k] === null :
      Object.entries(actual[k]).every(([field, value]) => expected?.[k]?.[field] === value));
  } catch (error) {
    if (['EPERM', 'EACCES'].includes(error.code)) throw error;
    return false;
  }
}

export const permissionAdvice = '多半是 launchd 下的 node 没有文稿/桌面/下载的访问权限，请把成片放到非受保护目录后重新授权';
export function protectedMedia(media, home = homedir()) {
  const dirs = ['/Volumes', ...['Documents', 'Desktop', 'Downloads'].map(dir => `${home}/${dir}`)];
  return [media?.video, media?.cover].map(entry => entry?.realpath).filter(file => dirs.some(dir => file?.startsWith(dir + '/')));
}
