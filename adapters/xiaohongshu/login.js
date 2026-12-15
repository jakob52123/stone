const task = await taskSpace(SPACE_NAME);
const page = (await task.pages())[0];
const shots = [];
let result;
try {
  await gotoSafe(page, 'https://creator.xiaohongshu.com/new/note-manager');
  const until = Date.now() + 15000;
  do {
    const state = await page.evaluate(() => {
      const url = location.origin + location.pathname;
      const blocked = /login|captcha|verify/.test(location.pathname) ||
        [...document.querySelectorAll('[class*=login-box],.login-container,iframe[src*=captcha],#captcha')].some(n => n.offsetWidth) ||
        /扫码登录|请先登录|短信验证|安全验证|拖动滑块|验证码|实名核验|实名认证后/.test(document.body.innerText);
      return { url, blocked, nickname: document.querySelector('.user-info .name-box')?.innerText.trim() };
    });
    if (state.blocked) {
      result = { ok: false, loggedIn: false, url: state.url, status: 'needs_user', reason: '小红书需要登录或安全验证' };
    } else if (state.nickname && state.url === 'https://creator.xiaohongshu.com/new/note-manager') {
      result = { ok: true, loggedIn: true, nickname: state.nickname, url: state.url };
    } else await sleep(350);
  } while (!result && Date.now() < until);
  if (!result) throw Error('未确认笔记管理页账号昵称');
} catch (e) {
  const error = String(e);
  result = /permission|prompt|delegat|user.control|hand.?off|inactive|unassigned/i.test(error)
    ? { ok: false, loggedIn: false, status: 'needs_user', reason: error }
    : { ok: false, loggedIn: false, status: 'failed', error };
}
try {
  const file = await shot(page, result.status || 'account');
  if (file) shots.push(file);
} catch (e) { result.shotError = String(e); }
emit({ ...result, shots });
if (result.status === 'needs_user') await task.handOff();
else await task.finish({ keep: [] });
