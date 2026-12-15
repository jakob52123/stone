import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { browserLocked } from './storage.mjs';

// Serialized into page.evaluate. Only visible document media, in DOM order;
// no network inspection, account APIs, clicking, or guessed full-size URLs.
export function readMediaPage() {
  const meta = selector => document.querySelector(selector)?.content || '';
  const author = meta('meta[name="author" i]') || meta('meta[property="article:author"]') ||
    document.querySelector('[rel="author"], [itemprop="author"]')?.textContent?.trim() || '';
  const http = performance.getEntriesByType('navigation')[0]?.responseStatus;
  const text = `${document.title}\n${document.body?.innerText || ''}`.slice(0, 12000);
  const gate = /请先?登录|登录后|扫码登录|需要登录|登录以|登录即可|验证码|安全验证|人机验证|短信验证|身份验证|实名核验|访问受限|权限不足|无权访问|没有权限|付费|会员专享|订阅后|解锁全文|captcha|verify (?:you|your)|access denied|forbidden|sign in to|log in to|login required|subscribe to|paywall/i;
  if ([401, 402, 403, 407, 429, 451].includes(http) || gate.test(text) ||
      /\/(?:login|signin|sign-in|captcha|verify|paywall)(?:\/|$)/i.test(location.pathname) ||
      /^(?:登录|sign in|log in|login)\s*(?:$|[-|·])/im.test(document.title) ||
      document.querySelector('input[type="password"], input[autocomplete="one-time-code"], iframe[src*="captcha" i], [aria-modal="true"] [class*="login" i]')) {
    return { status: 'needs_user', author };
  }
  if (http >= 400 || /禁止下载|不允许下载|无下载权限|downloads? (?:disabled|not allowed)/i.test(text)) return { status: 'unavailable', author };
  const items = [];
  for (const el of document.querySelectorAll('img, video')) {
    if (items.length >= 48) break;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || getComputedStyle(el).visibility === 'hidden') continue;
    const video = el.tagName === 'VIDEO';
    const width = (video ? el.videoWidth : el.naturalWidth) || el.width || Math.round(r.width);
    const height = (video ? el.videoHeight : el.naturalHeight) || el.height || Math.round(r.height);
    const src = el.currentSrc || el.src || el.querySelector('source')?.src;
    const anchor = el.closest('a[href]');
    const linked = anchor && (anchor.hasAttribute('download') || /\.(?:png|jpe?g|gif|webp|avif|mp4|mov|webm)$/i.test(anchor.pathname));
    const download = (linked && anchor.href) || el.dataset.original || el.dataset.full;
    const original = download || src;
    const restricted = !!el.getAttribute('controlslist')?.toLowerCase().split(/\s+/).includes('nodownload');
    let url = '';
    try { if (original) url = new URL(original, document.baseURI).href; } catch { /* unaddressable media */ }
    const preview = !/^https?:/i.test(url) || (!download && (el.dataset.preview === 'true' ||
      /(?:^|[\/_-])(?:thumb(?:nail)?s?|preview)(?:[\/_-]|\.)/i.test(url.split('?')[0])));
    const alt = el.alt || el.getAttribute('aria-label') || el.title || el.closest('figure')?.querySelector('figcaption')?.textContent || '';
    const credit = el.dataset.author || el.closest('[data-author]')?.dataset.author || author;
    let thumb = '';
    try {
      if (video ? !el.videoWidth : !el.naturalWidth) throw Error('No frame');
      const canvas = document.createElement('canvas'), scale = Math.min(1, 320 / Math.max(width, height));
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      canvas.getContext('2d').drawImage(el, 0, 0, canvas.width, canvas.height);
      thumb = canvas.toDataURL('image/jpeg', 0.8).split(',')[1];
    } catch { /* Cross-origin pixels: use only the visible on-screen rectangle below. */ }
    const clip = !thumb && r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth ?
      { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height, scale: Math.min(1, 320 / Math.max(r.width, r.height)) } : null;
    items.push({ type: video ? 'video' : 'image', width, height, alt: alt.slice(0, 300), author: credit.slice(0, 150),
      url: /^https?:/i.test(url) ? url : '', preview: !!preview, restricted, thumb, clip });
  }
  return { status: 'ready', items, author: author.slice(0, 150), title: document.title.slice(0, 160) };
}

// Runs in ego-browser nodejs. Never print a page dump or use a user's own tab.
async function browse(input, inspect) {
  const task = await taskSpace(input.name);
  let handOff = false;
  try {
    const page = task.page('p1');
    await page.goto(input.url, { timeout: 18000 });
    await page.waitForFunction(() => document.readyState === 'complete' &&
      !!document.querySelector('img,video,input[type=password]'), undefined, { timeout: 2600 }).catch(() => {});
    const result = await page.evaluate(inspect);
    if (result.status === 'needs_user') {
      handOff = true;
      result.shots = [];
      try { await page.screenshot({ path: input.shot }); result.shots.push(input.shot); }
      catch { /* hand off even if the screenshot failed */ }
      result.spaceId = task.spaceId;
    } else {
      for (const item of (result.items || []).filter(i => i.clip).slice(0, 12)) {
        try {
          const { x, y, width, height, scale } = item.clip;
          if (![x, y, width, height, scale].every(Number.isFinite) || width * height > 16000000 || scale > 1) continue;
          item.thumb = (await page.cdp('Page.captureScreenshot', { format: 'jpeg', quality: 78,
            clip: { x, y, width, height, scale } })).data;
        } catch { /* A missing thumbnail must not invalidate the source. */ }
      }
    }
    console.log('WB_CAPTURE ' + JSON.stringify(result));
  } finally {
    if (handOff) await task.handOff();
    else await task.finish({ keep: [] });
  }
}

export async function scanPage(home, url, lock = browserLocked) {
  const id = randomUUID(), dir = path.resolve(home, 'workbench', 'capture-shots');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const input = { name: `autopub capture ${id}`, url, shot: path.join(dir, `${id}.png`) };
  const script = `await (${browse})(${JSON.stringify(input)}, ${readMediaPage});`;
  return lock(() => new Promise((resolve, reject) => {
    const child = execFile(process.env.AUTOPUB_EGO_BIN || 'ego-browser', ['nodejs'],
      { timeout: 60000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
        try {
          if (err) throw err;
          const line = stdout.split('\n').findLast(s => s.startsWith('WB_CAPTURE '));
          resolve(JSON.parse(line.slice(11)));
        } catch { reject(Error('Ego Lite 没能读取这个页面')); }
      });
    child.stdin.on('error', reject);
    child.stdin.end(script);
  }));
}
