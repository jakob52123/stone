const key = 'autopub.session';
function consumeFragment() {
  if (!location.hash.startsWith('#token=')) return;
  const token = new URLSearchParams(location.hash.slice(1)).get('token');
  history.replaceState(history.state, '', location.pathname + location.search);
  if (!sessionStorage.getItem(key) && /^[a-f0-9]{32}$/.test(token)) sessionStorage.setItem(key, token);
}
consumeFragment();
window.addEventListener('hashchange', consumeFragment);
let unauthorized = 0;
// Keep server diagnostics out of the UI, including native and network errors.
export function shortError(message, fallback = '操作失败') {
  const text = String(message || '');
  const has = (...terms) => terms.some(term => text.includes(term));
  if (has('未授权', '认证失败', '未登录', '登录失效')) return '未登录';
  if (has('交接稿', '原稿已变化')) return '原稿已变更';
  if (has('冲突', '已变化', '重新查看', '已被修改', '版本不匹配')) return '版本冲突';
  if (/没有变化/.test(text)) return '未修改';
  if (/时间码|时间点/.test(text)) return '时间码无效';
  if (/没有第|镜号/.test(text)) return '镜号无效';
  if (/时间|日期/.test(text)) return '时间无效';
  if (/链接/.test(text)) return '链接无效';
  if (/超过.*限制/.test(text)) return '内容过长';
  const states = ['失败', '无效', '为空', '未加载', '不支持', '不存在', '不可用'];
  if (/^[\u4e00-\u9fff]{2,7}$/.test(text) && states.some(state => text.endsWith(state))) return text;
  if (['未选制作卡', '未选视频', '未选平台'].includes(text)) return text;
  if (/Failed to fetch|NetworkError|Load failed/i.test(text)) return '连接失败';
  if (/ENOENT|找不到文件/.test(text)) return '文件不存在';
  if (/EACCES|EPERM|无权|没有权限/.test(text)) return '权限不足';
  if (has('绝对路径', '请选择文件夹')) return '路径无效';
  if (/重复/.test(text)) return '内容重复';
  if (/已暂停|暂停中/.test(text)) return '已暂停';
  if (has('正在进行', '锁已占用')) return '忙碌中';
  if (/超时/.test(text)) return '已超时';
  if (has('请求太大', '大小限制')) return '内容过大';
  return fallback;
}
export function request(path, init = {}) {
  if (!path.startsWith('/api/')) throw Error('请求地址无效');
  return fetch(path, { ...init, redirect: 'error', credentials: 'omit', headers: { ...init.headers, 'X-Autopub-Token': sessionStorage.getItem(key) || '' } }).then(response => {
    if (response.status !== 401) unauthorized = 0;
    else if (++unauthorized === 2) window.webkit?.messageHandlers?.autopub?.postMessage({ cmd: 'authExpired' });
    return response;
  });
}
export async function moduleApi(method, path, body) {
  const r = await request(path, { method, ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
  const v = await r.json();
  if (!r.ok) throw Object.assign(Error(v.error || '读取失败'), { status: r.status, diff: v.diff });
  return v;
}
const cache = new Map();
export async function signed(path) {
  // A restarted service has a new signing key. Never reuse the previous stream URL.
  if (path === '/api/workbench/events') return (await moduleApi('POST', '/api/resource-url', { path })).url;
  const last = cache.get(path);
  if (last?.until > Date.now()) return last.result;
  const result = moduleApi('POST', '/api/resource-url', { path }).then(v => v.url);
  cache.set(path, { result, until: Date.now() + 45000 });
  try { return await result; } catch (e) { if (cache.get(path)?.result === result) cache.delete(path); throw e; }
}
export function mediaSource(el, path) {
  let retried = false;
  function load() {
    const url = signed(path), entry = cache.get(path);
    function failed() {
      if (el.onerror !== failed) return;
      if (entry === cache.get(path)) cache.delete(path);
      if (retried) {
        el.onerror = null;
        el.title = el.matches('video,audio') ? '无法播放' : '加载失败';
        if (el.matches('img')) el.alt = el.title;
        return;
      }
      retried = true;
      setTimeout(() => { if (el.isConnected && el.onerror === failed) load(); }, 300);
    }
    el.onerror = failed;
    url.then(src => { if (el.onerror === failed) el.src = src; }, failed);
  }
  load();
}
// Sign lazy thumbnails when they enter the viewport, not when their list loaded.
const visible = new IntersectionObserver(entries => {
  for (const {target, isIntersecting} of entries) if (isIntersecting) { visible.unobserve(target); mediaSource(target, target.dataset.resource); }
});
new MutationObserver(records => {
  for (const record of records) for (const [nodes, fn] of [[record.removedNodes,'unobserve'],[record.addedNodes,'observe']]) for (const n of nodes) {
    if (n.matches?.('img[data-resource]')) visible[fn](n);
    n.querySelectorAll?.('img[data-resource]').forEach(el => visible[fn](el));
  }
}).observe(document.documentElement, { childList: true, subtree: true });
