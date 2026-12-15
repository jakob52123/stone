import { constants } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const types = {
  video: { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.m4v': 'video/mp4', '.webm': 'video/webm' },
  image: { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' },
  card: { '.md': 'text/markdown' },
};
export function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}
export async function media(kind, file) {
  if (!Object.hasOwn(types, kind) || typeof file !== 'string' || !path.isAbsolute(file)) {
    fail('请选择绝对路径');
  }
  const actual = await realpath(file), type = types[kind][path.extname(actual).toLowerCase()];
  if (!type) fail('文件格式不支持');
  const s = await stat(actual);
  if (!s.isFile()) fail('请选择普通文件');
  return { id: randomUUID(), file: actual, type, dev: s.dev, ino: s.ino };
}
export async function stream(req, res, asset) {
  if (!asset) fail('文件未选中', 404);
  const fd = await open(asset.file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const s = await fd.stat();
    if (!s.isFile() || s.dev !== asset.dev || s.ino !== asset.ino) fail('文件已更换，请重新选择', 409);
    let start = 0, end = s.size - 1, code = 200;
    const headers = { 'Content-Type': asset.type, 'Accept-Ranges': 'bytes' };
    if (req.headers.range) {
      const r = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
      if (r && (r[1] || r[2])) {
        start = r[1] ? Number(r[1]) : Math.max(0, s.size - Number(r[2]));
        end = r[1] && r[2] ? Math.min(Number(r[2]), end) : end;
      }
      if (
        !r || !(r[1] || r[2]) || start > end || !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end)
      ) {
        res.writeHead(416, { 'Content-Range': `bytes */${s.size}` });
        res.end();
        return;
      }
      code = 206;
      headers['Content-Range'] = `bytes ${start}-${end}/${s.size}`;
    }
    res.writeHead(code, { ...headers, 'Content-Length': end - start + 1 });
    if (req.method === 'HEAD' || s.size === 0) {
      res.end();
      return;
    }
    const input = fd.createReadStream({ start, end, autoClose: false });
    const { pipeline } = await import('node:stream/promises');
    await pipeline(input, res);
  } finally {
    await fd.close();
  }
}
