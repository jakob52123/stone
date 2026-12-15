const task = await taskSpace(SPACE_NAME);
let page = (await task.pages())[0];
const shots = [], comments = [], scanned = [];
const deadline = Date.now() + 300000;
let result;
async function guard() {
  const blocked = await page.evaluate(() => /login|captcha|verify/.test(location.pathname) ||
    [...document.querySelectorAll('[class*=login-box],.login-container,iframe[src*=captcha],#captcha,.login-modal,.login-mask')].some(n => n.offsetWidth) ||
    /扫码登录|请先登录|登录后查看|短信验证|安全验证|拖动滑块|验证码|实名核验|实名认证后|请完成验证/.test(document.body.innerText));
  if (blocked) throw Error('needs_user: 小红书需要登录或安全验证');
  if (Date.now() >= deadline) throw Error('评论读取超过 5 分钟');
}
async function wait(label, fn, arg = null, ms = 15000) {
  const until = Date.now() + ms;
  do {
    await guard();
    const value = await page.evaluate(fn, arg);
    if (value) return value;
    await sleep(400);
  } while (Date.now() < until);
  throw Error(`${label}超时`);
}
async function capture(name) {
  const file = await shot(page, name);
  if (file) shots.push(file);
}
async function click(selector) {
  await guard();
  const r = await page.click(selector);
  if (r.popups?.length) {
    page = task.page(r.popups[0].label);
    await noPrompts(page);
  }
}
// 先按创作后台的评论计数筛选，不能按作品发布时间过滤：旧笔记也有新评论。
async function manager(max) {
  await gotoSafe(page, 'https://creator.xiaohongshu.com/new/note-manager');
  return wait('笔记管理列表', max => {
    const me = document.querySelector('.user-info .name-box')?.innerText.trim();
    const text = document.body.innerText;
    const total = text.match(/全部\s*\(?(\d+)/)?.[1];
    const cards = [...document.querySelectorAll('.note-card')];
    if (!me) return null;
    if (total == null && /暂无笔记|还没有发布笔记/.test(text)) return { me, posts: [] };
    if (total == null || cards.length < Math.min(max, Number(total))) {
      cards.at(-1)?.scrollIntoView({ block: 'start' });
      return null;
    }
    const posts = cards.slice(0, max).map(n => {
      const postId = JSON.parse(n.dataset.impression).noteTarget.value.noteId;
      if (!/^[a-f0-9]{24}$/.test(postId)) throw Error('无效笔记 ID');
      return { postId, postTitle: n.querySelector('.note-card__title')?.innerText.trim(),
        postUrl: `https://www.xiaohongshu.com/explore/${postId}`,
        count: n.querySelectorAll('.note-card__stat')[1]?.innerText.trim() };
    });
    return { me, posts };
  }, max, 30000);
}
async function profile(me) {
  // 裸 /explore/:id 会跳 404。只从「我」的卡片进入，不取链接查询参数。
  await gotoSafe(page, 'https://www.xiaohongshu.com/explore');
  await wait('我', () => document.querySelector('li.user a.link-wrapper')?.innerText.trim() === '我');
  await click('li.user a.link-wrapper');
  const info = await wait('本人主页', () => {
    const name = document.querySelector('.user-name')?.innerText.trim();
    if (name && /^\/user\/profile\/[a-f0-9]+$/.test(location.pathname) && document.querySelector('.note-item'))
      return { name, path: location.pathname };
  });
  if (info.name !== me) throw Error('创作后台与「我」的昵称不一致');
  return info.path;
}
async function readPost({ postId, postTitle, postUrl }, mine, sinceHours) {
  const selector = `.note-item a.cover[href*="/${postId}"]`;
  await wait('本人笔记卡片', ({ selector, mine, postId }) => {
    const link = document.querySelector(selector);
    if (link?.pathname === `${mine}/${postId}` && link.offsetWidth) return true;
    [...document.querySelectorAll('.note-item')].filter(n => n.offsetWidth).at(-1)?.scrollIntoView();
  }, { selector, mine, postId });
  const previous = page;
  await click(selector);
  await wait('笔记详情评论区', ({ postId, mine }) => location.pathname.endsWith('/' + postId) &&
    document.querySelector('.note-detail-mask .author-wrapper a.name')?.pathname === mine &&
    !!document.querySelector('.note-detail-mask .comments-container .comment-item'), { postId, mine });
  // 懒加载到末尾；逐个展开折叠回复，以免误把作者已回的评论标为可回复。
  await wait('评论和楼中楼', () => {
    const root = document.querySelector('.note-detail-mask .comments-container');
    const more = [...root.querySelectorAll('.show-more,.more-replies,.expand-replies')]
      .find(n => n.offsetWidth && /展开|更多回复/.test(n.innerText));
    if (more) { more.click(); return false; }
    const total = Number(root.querySelector('.total')?.innerText.match(/\d+/)?.[0]);
    const items = [...root.querySelectorAll('.comment-item')];
    if (root.querySelector('.end-container') || items.length >= total) return true;
    items.at(-1)?.scrollIntoView({ block: 'start' });
  }, null, 30000);
  const rows = await page.evaluate(({ mine, sinceHours }) => {
    const cutoff = Date.now() - sinceHours * 3600000;
    const items = [...document.querySelectorAll('.note-detail-mask .comments-container .comment-item')];
    const authorLink = n => n.querySelector('.author a.name');
    const rows = [];
    for (const n of items) {
      const author = authorLink(n);
      const commentId = n.id.replace(/^comment-/, '');
      if (!author || !/^[a-f\d]{24}$/.test(commentId)) throw Error('评论缺少作者或 ID');
      if (author.pathname === mine) continue;
      const time = n.querySelector('.date span:first-child')?.innerText.trim() || '';
      // 详情页只给月日时按当地日末过滤，保留边界日，绝不编造秒级时间。
      const date = time.match(/^(?:(\d{4})-)?(\d\d?)-(\d\d?)/);
      let end = Date.now();
      if (date) {
        const d = new Date(Number(date[1] || new Date().getFullYear()), +date[2] - 1, +date[3], 23, 59, 59);
        if (!date[1] && d.getTime() > Date.now() + 86400000) d.setFullYear(d.getFullYear() - 1);
        end = d.getTime();
      } else if (/^昨天/.test(time)) end = new Date().setHours(0, 0, 0, 0);
      else if (/^\d+\s*(分钟|小时|天)前/.test(time)) end -= parseInt(time, 10) * (/天/.test(time) ? 86400000 : /小时/.test(time) ? 3600000 : 60000);
      if (end < cutoff) continue;
      const thread = n.closest('.parent-comment');
      const replied = !!thread && [...thread.querySelectorAll('.comment-item')].some(other => authorLink(other)?.pathname === mine);
      const text = n.querySelector('.content')?.innerText.trim() || '';
      const button = n.querySelector('.interactions .reply');
      const replyable = !replied && !!button?.offsetWidth && button.innerText.trim() === '回复' && !button.classList.contains('disabled');
      rows.push({ commentId, author: author.innerText.trim(), uid: author.pathname, text, time, replied, replyable });
    }
    return rows;
  }, { mine, sinceHours });
  comments.push(...rows.map(row => ({ postId, postTitle, postUrl, ...row })));
  scanned.push(postId);
  await capture(`note-${postId}`);
  if (page !== previous) { await page.close(); page = previous; }
  else await click('.note-detail-mask .close-circle');
  await wait('返回主页', () => !document.querySelector('.note-detail-mask')?.offsetWidth);
}
try {
  const max = P.maxPosts ?? 20, hours = P.sinceHours ?? 72;
  if (!Number.isInteger(max) || max < 0 || !Number.isFinite(hours) || hours < 0) throw Error('无效 maxPosts 或 sinceHours');
  const { me, posts } = await manager(max);
  await capture('manager');
  const candidates = posts.filter(p => p.count !== '0');
  if (candidates.length) {
    const mine = await profile(me);
    for (const post of candidates) await readPost(post, mine, hours);
  }
  result = { ok: true, comments, scanned, checkedPosts: posts.length };
} catch (e) {
  const error = String(e);
  result = /needs_user|permission|prompt|delegat|user.control|hand.?off|inactive|unassigned/i.test(error)
    ? { ok: false, status: 'needs_user', reason: error }
    : { ok: false, status: 'failed', error, scanned };
  try { await capture(result.status); } catch (err) { result.shotError = String(err); }
}
emit({ ...result, shots });
if (result.status === 'needs_user') await task.handOff();
else await task.finish({ keep: [] });
