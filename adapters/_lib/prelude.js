// ===== autopub adapter prelude（runner 会把 P、SPACE_NAME 和本文件拼在每个适配器脚本前面）=====
// 运行环境是 `ego-browser nodejs`：全局有 taskSpace / listTaskSpaces 等，不是 Playwright。
const __fs = await import("node:fs/promises");
const __path = await import("node:path");
function emit(result) { console.log("AUTOPUB_RESULT " + JSON.stringify(result)); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 网站要位置/通知时直接答「拒绝」，免得浏览器弹窗把任务交给用户（用户 12-14 明确：不给位置）
const __noPromptPages = new WeakSet();
async function noPrompts(page) {
  if (__noPromptPages.has(page)) return;
  __noPromptPages.add(page);
  const src = `(() => { try {
    const deny = (ok, err) => { if (typeof err === "function") setTimeout(() => err({ code: 1, message: "User denied Geolocation", PERMISSION_DENIED: 1 }), 0); };
    if (navigator.geolocation) { navigator.geolocation.getCurrentPosition = deny; navigator.geolocation.watchPosition = (ok, err) => { deny(ok, err); return 0; }; }
    if (window.Notification) { Notification.requestPermission = (cb) => { if (typeof cb === "function") cb("denied"); return Promise.resolve("denied"); }; }
    if (window.PushManager) { PushManager.prototype.subscribe = () => Promise.reject(new DOMException("denied", "NotAllowedError")); }
  } catch (e) {} })();`;
  try { await page.cdp("Page.addScriptToEvaluateOnNewDocument", { source: src }); } catch (e) {}
}
async function gotoSafe(page, url, until) {
  await noPrompts(page);
  const remaining = until == null ? undefined : until - Date.now() - 1500;
  if (remaining <= 0) throw new Error('页面导航超时');
  try { await page.goto(url, remaining == null ? undefined : { timeout: remaining }); }
  catch (e) { if (!String(e).includes("committed")) throw e; }
  await sleep(1500);
  return await page.url();
}
async function shot(page, name) {
  if (!P.shotDir) return null;
  await __fs.mkdir(P.shotDir, { recursive: true });
  const file = __path.join(P.shotDir, `${P.platform}-${P.action}-${name}.png`);
  // ego-browser：screenshot({ path }) 直接写到绝对路径，返回值是文件路径
  const r = await page.screenshot({ path: file });
  if (typeof r === "string" && r !== file) await __fs.copyFile(r, file);
  return file;
}
// 真发布 / 真回复的唯一闸门：runner 要求环境授权和命令开关同时满足。
function assertLiveAllowed() {
  if (P.mode === "live" && P.allowLive !== true) throw new Error("live mode refused: allowLive not granted by runner");
}
const isLive = () => P.mode === "live" && P.allowLive === true;
function requireNickname() {
  if (P.mode === 'live' && (typeof P.expectedNickname !== 'string' || !P.expectedNickname.trim())) {
    throw new Error(`缺少 expectedNickname，先在 ~/.autopub/config.json 填 platforms.${P.platform}.nickname`);
  }
}
function checkNickname(actual) {
  requireNickname();
  if (P.mode === 'live' && actual !== P.expectedNickname) {
    throw Object.assign(new Error('页面昵称无法核对或与本人账号不符，未发送'), { accountMismatch: true });
  }
}
async function checkDouyinNickname(page) {
  if (!isLive()) return;
  // Upload and comment pages use the compact avatar menu, not the home name label.
  await page.hover('[class*="avatar-wrapper-"]', { label: '核对当前账号昵称' });
  const selected = '[class*="avatar-wrapper-"] button[class^="account-item-"][class*=" selected-"] [class^="account-name-"]';
  await page.waitForFunction(s => document.querySelector(s)?.textContent.trim(), selected, { timeout: 5000 });
  checkNickname(await page.evaluate(s => {
    const names = document.querySelectorAll(s);
    return names.length === 1 ? names[0].textContent.trim() : null;
  }, selected));
}
// Adapter contract: resolve the platform's current type_list, never a guessed default ID.
function resolveBilibiliTid(typeList, extra = P.platformExtra) {
  const { category, tid } = extra ?? {};
  if (category === undefined) {
    if (!Number.isSafeInteger(tid) || tid <= 0) throw new Error('必须提供 B 站 category 或 tid');
    return tid;
  }
  const matches = Array.isArray(typeList) ? typeList.filter(t => t.name === category) : [];
  const id = Number(matches[0]?.id);
  if (!category || matches.length !== 1 || !Number.isSafeInteger(id) || id <= 0) throw new Error('B 站分区不存在或匹配不唯一');
  return id;
}
// ===== prelude end =====
