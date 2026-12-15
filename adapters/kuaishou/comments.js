const task = await taskSpace(SPACE_NAME);
const page = (await task.pages())[0];
const shots = [];
const commentPage = "https://cp.kuaishou.com/article/comment";
const deadline = Date.now() + 120000;

async function check() {
  const blocked = await page.evaluate(() => /\/passport|\/login/.test(location.pathname) ||
    /短信验证|安全验证|身份验证|实名核验|请先登录|登录已过期|拖动滑块/.test(document.body?.innerText || ""));
  if (blocked) throw Object.assign(new Error("快手要求登录或核验"), { needsUser: true });
  if (Date.now() >= deadline) throw new Error("评论读取超时");
}

async function videos() {
  return page.evaluate(() => [...document.querySelectorAll(".video-list .video-item")].map(el => {
    const info = el.__vue__?.$props?.photoInfo;
    if (!info?.photoId) return null;
    return { photoId: String(info.photoId), title: String(info.title || "").split("\n")[0].trim(), commentCount: Number(info.commentCount) || 0 };
  }).filter(Boolean));
}

async function commentsOf() {
  return page.evaluate(() => {
    const fromRow = info => info?.commentId ? info : null;
    const rows = [...document.querySelectorAll(".comment-item")].map(el => fromRow(el.__vue__?.$props?.commentInfo)).filter(Boolean);
    const data = document.querySelector(".comment-list")?.__vue__;
    const list = Array.isArray(data?.$data?.commentList) ? data.$data.commentList : Array.isArray(data?.commentList) ? data.commentList : [];
    const source = rows.length ? rows : list;
    if (!source.length && !document.querySelector(".comment-list__empty,.comment-item")) return null;
    const me = document.querySelector(".user-info-name")?.innerText?.trim() || "";
    return source.map(row => ({
      commentId: String(row.commentId), author: row.authorName || "", text: row.content || "",
      time: row.timestamp, authorId: String(row.authorId ?? ""), sub: Number(row.subCommentCount) || 0,
      mine: !!(me && row.authorName === me),
    }));
  });
}

async function collect() {
  const max = Number(P.maxPosts ?? 20);
  const hours = Number(P.sinceHours ?? 72);
  if (!Number.isSafeInteger(max) || max < 1 || !Number.isFinite(hours) || hours <= 0) throw new Error("maxPosts / sinceHours 无效");
  const cutoff = Date.now() - hours * 3600000;
  await gotoSafe(page, commentPage);
  await check();
  await page.click("button.comment__header__video-btn", { label: "打开作品列表" });
  const rows = await (async () => {
    const end = Date.now() + 20000;
    while (Date.now() < end) {
      await check();
      const list = await videos();
      if (list.length) return list;
      await sleep(400);
    }
    throw new Error("等待作品列表超时");
  })();
  const comments = [];
  for (const video of rows.slice(0, max)) {
    await check();
    if (!await page.evaluate(() => document.querySelectorAll(".video-list .video-item").length)) {
      await page.click("button.comment__header__video-btn", { label: "打开作品列表" });
      await (async () => {
        const until = Date.now() + 15000;
        while (Date.now() < until) {
          if (await page.evaluate(() => document.querySelectorAll(".video-list .video-item").length)) return;
          await sleep(300);
        }
        throw new Error("作品列表没有打开");
      })();
    }
    const picked = await page.evaluate(id => {
      const item = [...document.querySelectorAll(".video-list .video-item")].find(el => String(el.__vue__?.photoInfo?.photoId || el.__vue__?.$props?.photoInfo?.photoId) === id);
      if (typeof item?.__vue__?.onClickVideo !== "function") return false;
      item.__vue__.onClickVideo();
      return true;
    }, video.photoId);
    if (!picked) throw new Error(`未找到作品 ${video.photoId}`);
    const end = Date.now() + 15000;
    let list = null;
    while (Date.now() < end) {
      await check();
      const settled = await page.evaluate(id => {
        const shown = el => el?.getClientRects?.().length;
        let node = document.querySelector(".comment__content");
        let selected = "";
        for (let i = 0; node && i < 8; i += 1, node = node.parentElement) {
          const photo = node.__vue__?.commentHome?.photo?.photoId;
          if (photo) { selected = String(photo); break; }
        }
        if (selected !== id) return false;
        return [...document.querySelectorAll(".comment-item,.comment-list__empty")].some(shown);
      }, video.photoId);
      if (!settled) { await sleep(400); continue; }
      await sleep(600);
      list = await commentsOf();
      if (Array.isArray(list)) break;
      await sleep(400);
    }
    if (!Array.isArray(list)) throw new Error("评论列表没有加载");
    for (const row of list) {
      const ms = Number(row.time);
      if (!row.commentId || !ms || ms < cutoff) continue;
      const replied = row.sub > 0 && row.mine;
      comments.push({
        postId: video.photoId, postTitle: video.title, postUrl: `https://www.kuaishou.com/short-video/${video.photoId}`,
        commentId: row.commentId, author: row.author, text: row.text, time: new Date(ms).toISOString(),
        replied: row.mine || replied, replyable: !row.mine && row.sub === 0 && !!row.author && !!row.text,
      });
    }
  }
  await check();
  return comments;
}

let result, handed = false;
try {
  result = { ok: true, comments: await collect() };
} catch (error) {
  handed = /user now controls|EGO_USER_CONTROL|permission prompt/i.test(String(error));
  result = error.needsUser || handed ? { ok: false, status: "needs_user", reason: error.message } : { ok: false, status: "failed", error: error.message };
}
if (!handed && P.shotDir) {
  try { shots.push(await shot(page, result.status || "list")); }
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
