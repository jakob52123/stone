const task = await taskSpace(SPACE_NAME);
const page = (await task.pages())[0];
const shots = [];
let result;
try {
  const hours = P.sinceHours ?? 72;
  if (!Number.isFinite(hours) || hours < 0) throw Error('无效 sinceHours');
  const cutoff = Date.now() - hours * 3600000;
  await gotoSafe(page, 'https://creator.xiaohongshu.com/new/note-manager');
  const deadline = Date.now() + 45000;
  const posts = new Map();
  while (Date.now() < deadline) {
    const { blocked, rows, complete } = await page.evaluate(() => {
      const text = document.body.innerText;
      if (/login|captcha|verify/.test(location.pathname) ||
          [...document.querySelectorAll('[class*=login-box],.login-container,iframe[src*=captcha],#captcha')].some(n => n.offsetWidth) ||
          /扫码登录|请先登录|短信验证|安全验证|拖动滑块|验证码|实名核验|实名认证后/.test(text)) return { blocked: true };
      const cards = [...document.querySelectorAll('.note-card')];
      const rows = cards.map(n => {
        const id = JSON.parse(n.dataset.impression).noteTarget.value.noteId;
        const title = n.querySelector('.note-card__title')?.innerText.trim();
        const when = n.querySelector('.note-card__time')?.innerText || '';
        const stamp = when.match(/\d{4}-\d\d-\d\d \d\d:\d\d/)?.[0];
        const labels = n.innerText.split('\n').filter(t => t !== title).join('\n');
        const status = /未通过|已拒绝|违规/.test(labels) ? 'rejected' : /审核中|审核未完成/.test(labels) ? 'reviewing' :
          /定时|待发布|将于/.test(labels) ? 'scheduled' : /仅自己可见/.test(labels) ? 'private' :
          /已下架|异常|已隐藏/.test(labels) || !stamp ? 'unknown' : 'published';
        // 笔记管理显示北京时间，卡片不另列创建时间。
        return { id, url: `https://www.xiaohongshu.com/explore/${id}`, title, status,
          publishAt: stamp ? stamp.replace(' ', 'T') + ':00+08:00' : null, createdAt: null };
      });
      const total = text.match(/全部\s*\(?(\d+)/)?.[1];
      const complete = (total != null && cards.length >= Number(total) && !!document.querySelector('.user-info .name-box')) ||
        /没有更多了|暂无笔记|还没有发布笔记/.test(text);
      if (!complete) cards.at(-1)?.scrollIntoView({ block: 'start' });
      return { rows, complete };
    });
    if (blocked) throw Error('needs_user: 小红书需要登录或安全验证');
    for (const post of rows) {
      if (!post.id || post.title == null) throw Error('笔记卡片缺少 ID 或标题');
      if (P.title && post.title !== P.title.trim()) continue;
      if (post.publishAt && Date.parse(post.publishAt) < cutoff) continue;
      posts.set(post.id, post);
    }
    if (complete || (rows.at(-1)?.publishAt && Date.parse(rows.at(-1).publishAt) < cutoff)) {
      result = { ok: true, posts: [...posts.values()] };
      break;
    }
    await sleep(500);
  }
  if (!result) throw Error('读取笔记列表超时');
} catch (e) {
  const error = String(e);
  result = /needs_user|permission|prompt|delegat|user.control|hand.?off|inactive|unassigned/i.test(error)
    ? { ok: false, status: 'needs_user', reason: error }
    : { ok: false, status: 'failed', error };
}
try {
  const file = await shot(page, result.status || 'notes');
  if (file) shots.push(file);
} catch (e) { result.shotError = String(e); }
emit({ ...result, shots });
if (result.status === 'needs_user') await task.handOff();
else await task.finish({ keep: [] });
