const task = await taskSpace(SPACE_NAME);
const page = (await task.pages())[0];
const shots = [];
// Ego 2.2 returns a path, not a PNG buffer. Give it the destination directly.
async function capture(name) {
  if (P.shotDir) shots.push(await page.screenshot({ path: __path.join(P.shotDir, `tencent-login-${name}.png`) }));
}
async function inspect() {
  return page.evaluate(() => {
    const root = document.querySelector('wujie-app')?.shadowRoot;
    const url = location.origin + location.pathname;
    if ([document, root].some(d => d?.querySelector('iframe[src*="captcha" i],iframe[src*="verify" i]')?.offsetWidth)) return { url, reason: '需要人工验证' };
    const text = [document, root].flatMap(d => [...(d?.querySelectorAll('.weui-desktop-dialog__wrp,[role=dialog],.login,.login-wrap,.weui-desktop-toast,.verify-wrap,.captcha') || [])])
      .filter(e => e.offsetWidth).map(e => e.innerText).join('\n');
    const reason = /login|qrconnect/i.test(location.pathname) || document.querySelector('iframe[src*="qrconnect"]') || /扫码登录|登录已过期/.test(document.body.innerText)
      ? '视频号需要登录' : text.match(/扫码登录|重新登录|登录失效|实名(?:核验|验证|认证)|验证码|短信验证|安全验证|身份验证|滑块|扫码验证|人机验证|微信扫码/)?.[0];
    const nickname = root?.querySelector('.user-nickname')?.innerText.trim();
    return { url, reason, nickname };
  });
}
let result;
try {
  await gotoSafe(page, 'https://channels.weixin.qq.com/platform');
  const until = Date.now() + 30000;
  while (true) {
    const { url, reason, nickname } = await inspect();
    if (reason) {
      result = { ok: false, loggedIn: false, status: 'needs_user', reason, url, shots };
      break;
    }
    if (nickname) {
      result = { ok: true, loggedIn: true, nickname, url, shots };
      break;
    }
    if (Date.now() >= until) throw new Error('首页未加载出视频号昵称');
    await sleep(350);
  }
  await capture(result.ok ? 'home' : 'needs-user');
} catch (e) {
  const state = await inspect().catch(() => ({}));
  result = { ok: false, loggedIn: false, url: state.url, error: e.message, shots,
    ...(state.reason ? { status: 'needs_user', reason: state.reason } : { status: 'failed' }) };
  await capture(result.status).catch(err => { result.shotError = err.message; });
}
emit(result);
if (result.status === 'needs_user') await task.handOff();
else await task.finish({ keep: [] });
