const task = await taskSpace(SPACE_NAME);
let page = (await task.pages())[0];
const shots = [];
const editor = '.note-detail-mask .engage-bar.active #content-textarea[contenteditable=true]';
const human = e => /needs_user|permission|prompt|delegat|user.control|hand.?off|inactive|unassigned/i.test(String(e));
let attempted = false, editing = false, result;
async function capture(name) {
  const file = await shot(page, name);
  if (file) shots.push(file);
}
async function guard() {
  const blocked = await page.evaluate(() => /login|captcha|verify/.test(location.pathname) ||
    [...document.querySelectorAll('[class*=login-box],.login-container,iframe[src*=captcha],#captcha,.login-modal,.login-mask')].some(n => n.offsetWidth) ||
    /扫码登录|请先登录|登录后查看|短信验证|安全验证|拖动滑块|验证码|实名核验|实名认证后|请完成验证/.test(document.body.innerText));
  if (blocked) throw Error('needs_user: 小红书需要登录或安全验证');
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
async function open(selector) {
  await guard();
  const r = await page.click(selector);
  if (r.popups?.length) {
    page = task.page(r.popups[0].label);
    await noPrompts(page);
  }
}
async function findPost() {
  await gotoSafe(page, 'https://creator.xiaohongshu.com/new/note-manager');
  const creator = await wait('创作账号', () => document.querySelector('.user-info .name-box')?.innerText.trim());
  checkNickname(creator);
  if (!isLive() && P.expectedNickname && P.expectedNickname !== creator) throw Error('账号与预期昵称不一致');
  await gotoSafe(page, 'https://www.xiaohongshu.com/explore');
  await wait('我', () => document.querySelector('li.user a.link-wrapper')?.innerText.trim() === '我');
  await open('li.user a.link-wrapper');
  const selector = `.note-item a.cover[href*="/${P.postId}"]`;
  const mine = await wait('本人笔记', ({ creator, selector, postId }) => {
    const me = document.querySelector('.user-name')?.innerText.trim();
    if (!me || !/^\/user\/profile\/[a-f0-9]+$/.test(location.pathname)) return null;
    if (me !== creator) throw Error('创作后台与「我」的昵称不一致');
    const link = document.querySelector(selector);
    if (link?.pathname === `${location.pathname}/${postId}` && link.offsetWidth) return location.pathname;
    [...document.querySelectorAll('.note-item')].filter(n => n.offsetWidth).at(-1)?.scrollIntoView();
  }, { creator, selector, postId: P.postId }, 30000);
  await open(selector);
  await wait('本人笔记详情', ({ mine, postId }) => location.pathname.endsWith('/' + postId) &&
    document.querySelector('.note-detail-mask .author-wrapper a.name')?.pathname === mine &&
    !!document.querySelector('.note-detail-mask .comments-container'), { mine, postId: P.postId });
  return mine;
}
async function clearReply() {
  await guard();
  await page.focus(editor);
  if (!await page.evaluate(s => document.activeElement === document.querySelector(s), editor)) throw Error('回复框焦点异常');
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Backspace');
  await wait('清空回复', s => document.querySelector(s)?.innerText.trim() === '', editor, 4000);
  await page.click('.note-detail-mask .engage-bar.active button.btn.cancel');
  await wait('退出回复', () => !document.querySelector('.note-detail-mask .engage-bar .reply-content')?.offsetWidth &&
    !document.querySelector('.note-detail-mask #content-textarea')?.innerText.trim(), null, 5000);
  editing = false;
  await capture('cleared');
}
async function run() {
  assertLiveAllowed();
  requireNickname();
  const { postId, commentId, text } = P;
  if (!['dry-run', 'live'].includes(P.mode) || ![postId, commentId].every(id => /^[a-f0-9]{24}$/.test(id)) ||
      typeof text !== 'string' || !text.trim()) throw Error('回复参数无效');
  const mine = await findPost();
  const selector = `.note-detail-mask .comments-container #comment-${commentId}`;
  const context = await wait('原评论', ({ selector, mine }) => {
    const root = document.querySelector('.note-detail-mask .comments-container');
    const row = document.querySelector(selector);
    const more = [...root.querySelectorAll('.show-more,.more-replies,.expand-replies')]
      .find(n => n.offsetWidth && /展开|更多回复/.test(n.innerText));
    if (more) { more.click(); return null; }
    if (!row) {
      if (root.querySelector('.end-container')) throw Error('未找到目标评论');
      [...root.querySelectorAll('.comment-item')].at(-1)?.scrollIntoView({ block: 'start' });
      return null;
    }
    const author = row.querySelector('.author a.name');
    const thread = row.closest('.parent-comment');
    if (!author || !thread || !row.querySelector('.interactions .reply')?.offsetWidth) throw Error('评论不可回复');
    if ([...thread.querySelectorAll('.comment-item .author a.name')].some(n => n.pathname === mine)) throw Error('该讨论已有本人发言，拒绝重复回复');
    if (document.querySelector('.note-detail-mask #content-textarea')?.innerText.trim()) throw Error('已有输入内容，停止');
    return { author: author.innerText.trim(), seen: [...thread.querySelectorAll('.comment-item')].map(n => n.id) };
  }, { selector, mine }, 45000);
  await page.click(selector + ' .interactions .reply');
  await wait('核对回复对象', ({ editor, author }) => {
    const input = document.querySelector(editor);
    const name = document.querySelector('.note-detail-mask .engage-bar.active .reply-content .reply')?.innerText.trim();
    return input && document.activeElement === input && !input.innerText.trim() && name?.replace(/^回复\s*/, '') === author;
  }, { editor, author: context.author });
  editing = true;
  // insertText 不模拟 Enter，避免多行文本意外触发发送。
  await page.keyboard.insertText(text);
  await wait('回复文字回读', ({ editor, text }) => document.querySelector(editor)?.innerText === text, { editor, text }, 5000);
  await capture('filled');
  if (!isLive()) {
    await clearReply();
    return { ok: true, status: 'dry_run_filled', cleared: true };
  }
  await guard();
  const send = '.note-detail-mask .engage-bar.active button.btn.submit';
  const ready = await page.evaluate(({ selector, editor, author, mine, postId, text, send }) => {
    const thread = document.querySelector(selector)?.closest('.parent-comment');
    const button = document.querySelector(send);
    return location.pathname.endsWith('/' + postId) && thread && document.querySelector('.note-detail-mask .author-wrapper a.name')?.pathname === mine &&
      ![...thread.querySelectorAll('.comment-item .author a.name')].some(n => n.pathname === mine) &&
      document.querySelector('.engage-bar.active .reply-content .reply')?.innerText.trim().replace(/^回复\s*/, '') === author &&
      document.querySelector(editor)?.innerText === text && button?.innerText.trim() === '发送' && !button.disabled && !button.classList.contains('gray');
  }, { selector, editor, author: context.author, mine, postId, text, send });
  if (!ready) throw Error('发送前复核失败');
  assertLiveAllowed();
  attempted = true;
  await page.click(send);
  await wait('同一讨论中本人的新回复', ({ selector, mine, text, seen }) => {
    const thread = document.querySelector(selector)?.closest('.parent-comment');
    return thread && [...thread.querySelectorAll('.comment-item')].some(n => n.id && !seen.includes(n.id) &&
      n.querySelector('.author a.name')?.pathname === mine && n.querySelector('.content .note-text')?.innerText.trim() === text.trim());
  }, { selector, mine, text, seen: context.seen }, 30000);
  await capture('replied');
  return { ok: true, status: 'replied' };
}
try { result = await run(); }
catch (e) {
  if (!human(e)) { try { await guard(); } catch (g) { if (human(g)) e = g; } }
  result = human(e) ? { ok: false, status: 'needs_user', reason: String(e) }
    : { ok: false, status: attempted ? 'unknown' : 'failed', error: String(e), accountMismatch: e.accountMismatch };
  try { await capture(result.status); } catch (err) { result.shotError = String(err); }
  if (editing && !attempted && !human(e)) {
    try { await clearReply(); }
    catch (err) {
      if (human(err)) result = { ok: false, status: 'needs_user', reason: String(err) };
      else result.cleanupError = String(err);
    }
  }
}
emit({ ...result, shots });
if (result.status === 'needs_user') await task.handOff();
else await task.finish({ keep: [] });
