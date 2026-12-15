const task = await taskSpace(SPACE_NAME);
const page = (await task.pages())[0];
const shots = [];
const nameSelector = 'button[class*="account-trigger-"] span[class^="name-"]';

async function inspect() {
  return page.evaluate(selector => {
    const text = document.body?.innerText || '';
    const verify = /登录|验证码|短信验证|安全验证|身份验证|实名核验|实名认证|拖动滑块|扫码验证|扫码确认/;
    const blocked = /login|passport|captcha/.test(location.pathname) ||
      verify.test(text) || [...document.querySelectorAll('iframe[src*="captcha"],input[placeholder*="验证码"]')].some(e => e.getClientRects().length);
    return { url: location.origin + location.pathname, blocked,
      nickname: document.querySelector(selector)?.innerText.trim() || '' };
  }, nameSelector);
}

let result, handed = false;
try {
  await gotoSafe(page, 'https://creator.douyin.com/creator-micro/home');
  const deadline = Date.now() + 45000;
  while (!result) {
    const { url, blocked, nickname } = await inspect();
    if (blocked) result = { ok: false, loggedIn: false, status: 'needs_user', reason: '抖音要求登录或身份核验', url };
    else if (nickname && url === 'https://creator.douyin.com/creator-micro/home') result = { ok: true, loggedIn: true, nickname, url };
    else if (Date.now() >= deadline) throw new Error('创作者首页未显示账号昵称');
    else await sleep(500);
  }
  if (result.ok && P.checkDraft) {
    const upload = 'https://creator.douyin.com/creator-micro/content/upload';
    await gotoSafe(page, upload);
    const end = Date.now() + 45000;
    let readyAt;
    for (;;) {
      const { url, blocked } = await inspect();
      if (blocked) {
        result = { ok:false, loggedIn:false, status:'needs_user', reason:'抖音上传页要求登录或身份核验', url };
        break;
      }
      const state = await page.evaluate(() => ({
        ready: document.querySelectorAll('input[type=file][accept*="video"]').length === 1,
        draft: !!document.querySelector('[class^="form-hint-"]') || /继续编辑|恢复草稿|未发布的作品|未发布的视频|继续创作|继续上次/.test(document.body.innerText),
      }));
      if (url === upload && state.ready) readyAt ??= Date.now();
      else readyAt = undefined;
      if (state.draft || Date.now() - readyAt >= 1800) {
        result.draftBlocked = state.draft;
        break;
      }
      if (Date.now() >= end) throw new Error('无法确认上传页续编提示，请本人核对草稿');
      await sleep(400);
    }
  }
} catch (e) {
  handed = /user now controls|EGO_USER_CONTROL|permission prompt/i.test(String(e));
  result = handed ? { ok: false, status: 'needs_user', reason: e.message } : { ok: false, status: 'failed', error: e.message };
}
if (!handed && P.shotDir) {
  try {
    shots.push(await shot(page, result.status || 'home'));
  } catch (e) {
    handed = /user now controls|EGO_USER_CONTROL|permission prompt/i.test(String(e));
    if (handed) result = { ok: false, status: 'needs_user', reason: e.message };
    else if (result.status !== 'needs_user') result = { ok: false, status: 'failed', error: e.message };
    else result.shotError = e.message;
  }
}
emit({ ...result, shots });
if (!handed) {
  if (result.status === 'needs_user') await task.handOff();
  else await task.finish({ keep: [] });
}
