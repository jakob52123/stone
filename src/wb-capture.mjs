import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { routes as assets } from './wb-assets.mjs';
import { remoteMedia, webURL } from './wb-assets-media.mjs';
import { scanPage } from './wb-capture-ego.mjs';

const root = '/api/wb/capture/';
const text = (s, n = 300) => typeof s === 'string' ? s.trim().slice(0, n) : '';
function bad(message, status = 400) { throw Object.assign(Error(message), { status }); }
function address(value) {
  if (typeof value !== 'string' || !value || value.length > 4096) bad('请粘贴一个网页链接');
  try { return webURL(value); } catch { bad('只接受不含凭据的 http(s) 网页链接'); }
}
function publicAddress(value) {
  const u = address(value);
  for (const k of [...u.searchParams.keys()]) {
    if (/token|secret|password|signature|credential|auth|api[_-]?key/i.test(k)) u.searchParams.delete(k);
  }
  if (/token|password|credential|auth/i.test(u.hash)) u.hash = '';
  return u.href;
}
function numeral(s) {
  if (/^\d+$/.test(s)) return Number(s);
  const digit = c => c === '两' ? 2 : '零一二三四五六七八九'.indexOf(c);
  if (!s.includes('十')) return digit(s);
  const [t, u] = s.split('十');
  return (t ? digit(t) : 1) * 10 + (u ? digit(u) : 0);
}
function choose(items, prompt, index) {
  if (index != null) return items.find(i => i.index === index);
  const matches = [...prompt.matchAll(/第\s*([\d零一二三四五六七八九十两]+)\s*(张|段|个)?/g)];
  if (matches.length > 1 || /[、和及与或]\s*[\d一二三四五六七八九十两]/.test(prompt)) return;
  if (matches.length) {
    const [, n, unit] = matches[0];
    const type = unit === '张' || /图片|照片/.test(prompt) ? 'image' : unit === '段' || /视频/.test(prompt) ? 'video' : '';
    return items.filter(i => !type || i.type === type)[numeral(n) - 1];
  }
  const type = /视频|短片/.test(prompt) ? 'video' : /图片|照片/.test(prompt) ? 'image' : '';
  const candidates = items.filter(i => !type || i.type === type);
  if (candidates.length === 1) return candidates[0];
  const exact = candidates.filter(i => i.alt && prompt.includes(i.alt));
  if (exact.length === 1) return exact[0];
}

// wb-assets owns the index, its writer lock, project directories, validation,
// hashing and location refresh. Only the origin fields its API cannot accept
// live here. The index is append-only within each asset's origins array.
function extensions(home) {
  const dir = path.join(home, 'workbench', 'capture-origins');
  const file = (id, seq) => path.join(dir, `${id}-${seq}.json`);
  return {
    async add(asset, extra) {
      const seq = asset.origins.length - 1, dest = file(asset.id, seq), tmp = `${dest}.${randomUUID()}`;
      await mkdir(dir, { recursive: true, mode: 0o700 });
      try {
        await writeFile(tmp, JSON.stringify({ addedAt: asset.origins[seq].addedAt, ...extra }), { mode: 0o600 });
        await rename(tmp, dest);
      } finally { await rm(tmp, { force: true }); }
    },
    async join(asset) {
      for (const [seq, origin] of asset.origins.entries()) {
        try {
          const extra = JSON.parse(await readFile(file(asset.id, seq), 'utf8'));
          if (origin.addedAt === extra.addedAt) Object.assign(origin, extra);
        } catch (e) { if (e.code !== 'ENOENT') throw e; }
      }
      return asset;
    },
  };
}

export function routes({ home, runAgent, scan = scanPage, download = remoteMedia, inspect, allowLoopback = false }) {
  const pending = new Map(), extra = extensions(home);
  async function library(action, body, getMedia) {
    const set = assets({ home, inspect, download: getMedia || (async () => { throw Error('不请求受限来源'); }) });
    const route = set.find(r => r.path === '/api/wb/assets/' + action);
    const r = await route.handle(null, null, body);
    if (r.status !== 200) bad(r.json.error, r.status);
    return r.json;
  }
  async function list() {
    const result = await library('list');
    for (const a of result.assets) await extra.join(a);
    return result;
  }
  async function collect(input) {
    let b = input, item, author, title, source = '', reason = '', status, spaceId, shots;
    const local = b.path != null;
    if (local) {
      if (b.source) source = publicAddress(b.source);
    } else if (b.selection) {
      const saved = pending.get(b.selection);
      if (!saved || saved.until < Date.now()) bad('选择已过期，请重新发送链接', 410);
      item = choose(saved.items, text(b.prompt), b.index);
      if (!item) bad('请选择页面上的一张图或一段视频');
      pending.delete(b.selection);
      ({ b, source, title, author } = saved);
    } else {
      const url = address(b.url);
      if (!(allowLoopback && url.hostname === '127.0.0.1') && (url.port || !url.hostname.includes('.') ||
          /(?:^|\.)(?:localhost|internal|local|lan|home|\d+)\.?$/i.test(url.hostname))) bad('请使用公网网页链接');
      source = publicAddress(url.href);
      let page;
      try { page = await scan(home, url.href); }
      catch (e) {
        if (e.code === 'BROWSER_BUSY') bad('浏览器正在使用中，请稍后再试', 409);
        page = { status: 'failed' };
      }
      author = text(page.author, 150);
      title = text(page.title, 160);
      if (page.status === 'needs_user') {
        status = 'needs_user'; reason = '需要登录、验证或取得访问权限，已停止读取。';
        spaceId = page.spaceId; shots = page.shots || [];
      } else if (page.status !== 'ready') {
        reason = 'Ego Lite 没能读取这个页面。';
      } else {
        const items = page.items.slice(0, 48).map((i, n) => {
          let url = '';
          try { url = address(i.url).href; } catch { /* No usable direct link. */ }
          const thumb = typeof i.thumb === 'string' && i.thumb.length <= 196608 && /^\/9j\/[A-Za-z0-9+/=]+$/.test(i.thumb) ? i.thumb : '';
          return { index: n + 1, type: i.type === 'video' ? 'video' : 'image', width: Number(i.width) || 0,
            height: Number(i.height) || 0, alt: text(i.alt), author: text(i.author, 150) || author,
            url, thumb, preview: !url || !!i.preview, restricted: !!i.restricted };
        });
        item = choose(items, text(b.prompt), b.index);
        if (!items.length) reason = '没找到可收的图片或视频。';
        else if (!item) {
          for (const [key, v] of pending) if (v.until < Date.now()) pending.delete(key);
          while (pending.size >= 8) pending.delete(pending.keys().next().value);
          const selection = randomUUID();
          pending.set(selection, { b: { ...b, url: source }, items, source, author, title, until: Date.now() + 300000 });
          return { status: 'choose', selection, items: items.map(({ url, ...rest }) => rest) };
        }
      }
    }
    const fragment = item?.url && address(item.url).hash.match(/^#t=([\d:.,-]+)$/)?.[1];
    const base = { project: b.project || null, name: text(b.name, 160) || item?.alt || title,
      source, author: text(b.author, 150) || item?.author || author, clip: text(b.clip || fragment, 100), license: text(b.license, 1000) };
    const origin = { originalUrl: item?.url ? publicAddress(item.url) : '',
      commercialUse: ['可商用', '不可商用'].includes(b.commercialUse) ? b.commercialUse : '未知' };
    let result;
    if (local) {
      result = await library('collect', { ...base, kind: 'file', path: b.path, reference: b.reference !== false });
    } else if (item?.restricted) {
      reason = '来源不允许下载，已停止收取。';
      result = await library('collect', { ...base, kind: 'link', url: source });
    } else if (item?.preview && item.thumb) {
      result = await library('collect', { ...base, kind: 'image', preview: true, base64: item.thumb });
    } else if (item?.url && !item.preview) {
      // assets.collect skips .html pages before invoking its download hook. For
      // those pages send the media URL and retain the page in the extension.
      const url = /\.(?:html?|aspx?|php)\/?$/i.test(address(source).pathname) ? origin.originalUrl : source;
      if (url !== source) origin.source = source;
      result = await library('collect', { ...base, kind: 'link', url }, () => download(item.url));
      if (result.asset.status === '仅存出处') reason = '没能取得可核验的原件。';
    } else {
      reason ||= '这个页面没有可保存的原件或参考图。';
      result = await library('collect', { ...base, kind: 'link', url: source });
    }
    let { asset, merged } = result;
    const originIndex = asset.origins.length - 1;
    await extra.add(asset, origin);
    if (runAgent && asset.path && !merged) {
      try {
        const signal = AbortSignal.timeout(30000);
        const ai = await Promise.race([
          runAgent({ path: asset.path, type: asset.type, project: asset.project, signal }),
          new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })),
        ]);
        if (text(ai?.description) || Array.isArray(ai?.tags)) {
          ({ asset } = await library('update', { id: asset.id, ...(text(ai.description) && { description: ai.description }),
            ...(Array.isArray(ai.tags) && { tags: ai.tags }) }));
        }
      } catch { /* Annotation is optional; never undo an already committed asset. */ }
    }
    await extra.join(asset);
    const ok = asset.status !== '仅存出处';
    return { ok, status: status || (ok ? 'collected' : 'unavailable'), asset, originIndex, merged, reason, spaceId, shots };
  }
  function route(method, name, fn) {
    return { method, path: root + name, async handle(req, url, body) {
      try { return { status: 200, json: await fn(body || {}) }; }
      catch (e) { return { status: e.status || 400, json: { error: e.message } }; }
    } };
  }
  return [route('POST', 'collect', collect), route('GET', 'list', list)];
}
