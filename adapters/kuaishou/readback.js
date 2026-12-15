const task = await taskSpace(SPACE_NAME);
const page = (await task.pages())[0];
const shots = [];
const manage = "https://cp.kuaishou.com/article/manage/video";
const deadline = Date.now() + 90000;
const beijing = instant => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(instant));

async function check() {
  const state = await page.evaluate(() => {
    const text = document.body?.innerText || "";
    if (/\/passport|\/login/.test(location.pathname) || /短信验证|安全验证|身份验证|实名核验|请先登录|登录已过期|拖动滑块/.test(text)) return "blocked";
    return document.querySelector(".video-item") || /共\d+个作品|暂无作品/.test(text) ? "ready" : "loading";
  });
  if (state === "blocked") throw Object.assign(new Error("快手要求登录或核验"), { needsUser: true });
  if (Date.now() >= deadline) throw new Error("读取作品管理超时");
  return state === "ready";
}

function statusOf(row, visible) {
  const text = visible || "";
  if (/未通过|审核失败|已驳回|违规/.test(text) || row.judgementStatus === 2) return "rejected";
  if (/审核中|待审核/.test(text)) return "reviewing";
  if (/待发布|定时/.test(text)) return "scheduled";
  if (/私密|仅自己可见/.test(text) || row.photoStatus === 1) return "private";
  if (/已发布/.test(text) || row.publishStatus === 4) return "published";
  return "unknown";
}

async function readPosts() {
  const hours = Number(P.sinceHours ?? 72);
  if (!Number.isFinite(hours) || hours <= 0) throw new Error("sinceHours 必须为正数");
  const cutoff = Date.now() - hours * 3600000;
  const wanted = (P.title || "").trim();
  await gotoSafe(page, manage);
  while (!await check()) await sleep(400);
  const rows = await page.evaluate(() => {
    let node = document.querySelector(".works-manage") || document.querySelector(".video-item");
    let list = null;
    for (let i = 0; node && i < 8 && !list; i += 1, node = node.parentElement) list = node.__vue__?.fetchListRest?.list;
    if (!Array.isArray(list)) throw new Error("作品列表未挂到页面");
    const visible = [...document.querySelectorAll(".video-item")].map(el => el.innerText);
    return list.map((row, index) => ({
      workId: row.workId, publishId: row.publishId, title: row.title, uploadTime: row.uploadTime,
      publishStatus: row.publishStatus, photoStatus: row.photoStatus, judgementStatus: row.judgementStatus,
      visible: visible[index] || "",
    }));
  });
  const posts = [];
  for (const row of rows) {
    const created = Number(row.uploadTime);
    if (!row.workId || !created || created < cutoff) continue;
    const title = String(row.title || "").split("\n")[0].trim();
    if (wanted && title !== wanted) continue;
    const status = statusOf(row, row.visible);
    const at = beijing(created);
    posts.push({ id: String(row.workId), url: `https://www.kuaishou.com/short-video/${row.workId}`, title, status,
      publishAt: at, createdAt: at });
  }
  await check();
  return posts;
}

let result, handed = false;
try {
  result = { ok: true, posts: await readPosts() };
} catch (error) {
  handed = /user now controls|EGO_USER_CONTROL|permission prompt/i.test(String(error));
  result = error.needsUser || handed ? { ok: false, status: "needs_user", reason: error.message } : { ok: false, status: "failed", error: error.message };
}
if (!handed && P.shotDir) {
  try { shots.push(await shot(page, result.status || "manage")); }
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
