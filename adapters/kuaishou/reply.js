const task = await taskSpace(SPACE_NAME);
const page = (await task.pages())[0];
const shots = [];
const commentPage = "https://cp.kuaishou.com/article/comment";
let deadline = Date.now() + 120000;
let attempted = false, typed = false;

async function capture(name) {
  if (P.shotDir) shots.push(await shot(page, name));
}
async function check() {
  const blocked = await page.evaluate(() => /\/passport|\/login/.test(location.pathname) ||
    /短信验证|安全验证|身份验证|实名核验|请先登录|登录已过期|拖动滑块/.test(document.body?.innerText || ""));
  if (blocked) throw Object.assign(new Error("快手要求登录或核验"), { needsUser: true });
  if (Date.now() >= deadline) throw new Error("回复操作超时");
}
async function openVideo() {
  await page.click("button.comment__header__video-btn", { label: "打开作品列表" });
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    await check();
    const found = await page.evaluate(id => {
      const item = [...document.querySelectorAll(".video-list .video-item")].find(el => String(el.__vue__?.photoInfo?.photoId || el.__vue__?.$props?.photoInfo?.photoId) === id);
      if (typeof item?.__vue__?.onClickVideo !== "function") return false;
      item.__vue__.onClickVideo();
      return true;
    }, String(P.postId));
    if (found) return;
    await sleep(400);
  }
  throw new Error("未找到指定作品");
}
async function targetRow() {
  return page.evaluate(commentId => {
    const item = [...document.querySelectorAll(".comment-item")].find(el => String(el.__vue__?.$props?.commentInfo?.commentId) === commentId);
    if (!item) return null;
    const input = item.querySelector(".comment-input");
    return { ready: !!item.querySelector(".icon-reply"), open: !!input && input.offsetHeight > 0 };
  }, String(P.commentId));
}

async function run() {
  assertLiveAllowed();
  requireNickname();
  if (!P.postId || !P.commentId || !P.text?.trim() || P.text.trim() !== P.text) throw new Error("需指定作品、评论和无首尾空白的回复内容");
  await gotoSafe(page, commentPage);
  await check();
  if (isLive()) {
    const nickname = await page.evaluate(() => document.querySelector(".user-info-name")?.innerText?.trim() || "");
    checkNickname(nickname);
  }
  await openVideo();
  const end = Date.now() + 20000;
  let row = null;
  while (Date.now() < end) {
    await check();
    row = await targetRow();
    if (row?.ready) break;
    await sleep(400);
  }
  if (!row?.ready) throw new Error("未找到指定评论");
  await page.evaluate(commentId => {
    const item = [...document.querySelectorAll(".comment-item")].find(el => String(el.__vue__?.$props?.commentInfo?.commentId) === commentId);
    item?.querySelector(".icon-reply")?.closest(".comment-content__btns__btn")?.click();
  }, String(P.commentId));
  const opened = Date.now() + 10000;
  while (Date.now() < opened) {
    await check();
    if ((await targetRow())?.open) break;
    await sleep(300);
  }
  if (!(await targetRow())?.open) throw new Error("回复框没有打开");
  await page.click(".comment-item .comment-input", { label: "聚焦这条评论的回复框" });
  typed = true;
  await page.keyboard.insertText(P.text);
  await capture("filled");
  if (!isLive()) {
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    typed = false;
    await page.evaluate(commentId => {
      const item = [...document.querySelectorAll(".comment-item")].find(el => String(el.__vue__?.$props?.commentInfo?.commentId) === commentId);
      const cancel = [...item?.querySelectorAll(".comment-btn") || []].find(el => el.innerText.trim() === "取消");
      cancel?.click();
    }, String(P.commentId));
    return { ok: true, status: "dry_run_filled" };
  }
  assertLiveAllowed();
  if (attempted) throw new Error("拒绝重复发送");
  attempted = true;
  await page.evaluate(commentId => {
    const item = [...document.querySelectorAll(".comment-item")].find(el => String(el.__vue__?.$props?.commentInfo?.commentId) === commentId);
    const send = [...item?.querySelectorAll(".comment-btn") || []].find(el => el.innerText.trim() === "确认");
    if (!send) throw new Error("找不到确认发送");
    send.click();
  }, String(P.commentId));
  await capture("replied");
  return { ok: true, status: "replied" };
}

let result, handed = false;
try {
  result = await run();
} catch (error) {
  handed = /user now controls|EGO_USER_CONTROL|permission prompt/i.test(String(error));
  const needsUser = error.needsUser || handed;
  result = needsUser
    ? { ok: false, status: "needs_user", attempted, reason: error.message }
    : { ok: false, status: attempted ? "unknown" : "failed", attempted, error: error.message, accountMismatch: error.accountMismatch };
  if (!handed && typed && !attempted) {
    try {
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.press("Backspace");
    } catch { result.reason = `${result.reason || result.error || ""}；回复框留有未发送文字，请删除，勿点确认`; }
  }
  if (!handed) {
    try { await capture(result.status); } catch (err) { result.shotError = err.message; }
  }
}
emit({ ...result, shots });
if (!handed) {
  if (result.status === "needs_user") await task.handOff();
  else await task.finish({ keep: [] });
}
