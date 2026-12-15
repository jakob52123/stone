const task = await taskSpace(SPACE_NAME);
const page = (await task.pages())[0];
const shots = [];
const home = "https://cp.kuaishou.com/article/publish/video";
const nameSelector = ".user-info-name";

async function inspect() {
  return page.evaluate(selector => {
    const text = document.body?.innerText || "";
    const blocked = /\/passport|\/login/.test(location.pathname) ||
      /短信验证|安全验证|身份验证|实名核验|请先登录|登录已过期|拖动滑块/.test(text);
    const names = [...document.querySelectorAll(selector)].map(el => el.innerText.trim()).filter(Boolean);
    return { url: location.origin + location.pathname, blocked, nickname: names.length === 1 ? names[0] : "" };
  }, nameSelector);
}

let result, handed = false;
try {
  await gotoSafe(page, home);
  const deadline = Date.now() + 45000;
  while (!result) {
    const { url, blocked, nickname } = await inspect();
    if (blocked) result = { ok: false, loggedIn: false, status: "needs_user", reason: "快手要求登录或身份核验", url };
    else if (nickname) result = { ok: true, loggedIn: true, nickname, url };
    else if (Date.now() >= deadline) throw new Error("创作者页未显示账号昵称");
    else await sleep(500);
  }
  if (result.ok && P.checkDraft) {
    const end = Date.now() + 8000;
    let state = "loading";
    let emptySince = 0;
    while (Date.now() < end && state !== "resume") {
      state = await page.evaluate(() => {
        if (/还有上次未发布的视频/.test(document.body?.innerText || "")) return "resume";
        if (document.querySelector('input[type=file][accept*="video"]')) return "empty";
        return "loading";
      });
      if (state === "empty") {
        if (!emptySince) emptySince = Date.now();
        if (Date.now() - emptySince >= 2000) break;
      } else emptySince = 0;
      await sleep(400);
    }
    if (state === "loading") throw new Error("无法确认上传页继续编辑提示");
    result.draftBlocked = state === "resume";
  }
} catch (error) {
  handed = /user now controls|EGO_USER_CONTROL|permission prompt/i.test(String(error));
  result = handed ? { ok: false, status: "needs_user", reason: error.message } : { ok: false, status: "failed", error: error.message };
}
if (!handed && P.shotDir) {
  try { shots.push(await shot(page, result.status || "home")); }
  catch (error) {
    handed = /user now controls|EGO_USER_CONTROL|permission prompt/i.test(String(error));
    if (handed) result = { ok: false, status: "needs_user", reason: error.message };
    else if (result.status !== "needs_user") result = { ok: false, status: "failed", error: error.message };
    else result.shotError = error.message;
  }
}
emit({ ...result, shots });
if (!handed) {
  if (result.status === "needs_user") await task.handOff();
  else await task.finish({ keep: [] });
}
