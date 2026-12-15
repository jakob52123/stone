const task = await taskSpace(SPACE_NAME);
const page = (await task.pages())[0];
const shots = [];
const postUrl = ''; // The list page cannot identify a particular post.
async function capture(name) {
  if (P.shotDir) shots.push(await page.screenshot({ path: __path.join(P.shotDir, `tencent-comments-${name}.png`) }));
}
// Read only the feed and comment rows used by the visible Wujie view. No replay of authenticated requests.
async function inspect(postId, offset, limit, cutoff) {
  return page.evaluate(({ postId, offset, limit, cutoff }) => {
    const d = document.querySelector('wujie-app')?.shadowRoot;
    if ([document, d].some(root => root?.querySelector('iframe[src*="captcha" i],iframe[src*="verify" i]')?.offsetWidth)) return { reason: '需要人工验证' };
    const prompts = [document, d].flatMap(root => [...(root?.querySelectorAll('.weui-desktop-dialog__wrp,[role=dialog],.login,.login-wrap,.weui-desktop-toast,.verify-wrap,.captcha') || [])])
      .filter(e => e.offsetWidth).map(e => e.innerText).join('\n');
    const reason = /login|qrconnect/i.test(location.pathname) || document.querySelector('iframe[src*="qrconnect"]') || /扫码登录|登录已过期/.test(document.body.innerText)
      ? '视频号需要登录' : prompts.match(/扫码登录|重新登录|登录失效|实名(?:核验|验证|认证)|验证码|短信验证|安全验证|身份验证|滑块|扫码验证|人机验证|微信扫码/)?.[0];
    if (reason) return { reason };
    const container = d?.querySelector('.feeds-container');
    const vm = container?.__vue__;
    const feeds = vm?.$parent.commentFeeds;
    if (!Array.isArray(feeds) || vm.loading) return null;
    const items = [...container.querySelectorAll('.comment-feed-wrap')];
    if (!postId) {
      if (!feeds.length && !vm.noMore) return null;
      if (feeds.length < limit && !vm.noMore) {
        container.scrollTop = container.scrollHeight;
        return null;
      }
      const ids = feeds.slice(0, limit).map(f => f.objectId);
      if (ids.some(id => !id)) throw new Error('评论列表缺少作品 ID');
      return { ids };
    }
    const i = feeds.findIndex(f => f.objectId === postId);
    if (!items[i]) throw new Error('评论管理作品列表已变化');
    if (!items[i].classList.contains('active-feed')) {
      items[i].click();
      return null;
    }
    const feed = feeds[i];
    const list = d.querySelector('.feed-comment__wrp .scroll-list__wrp');
    const detail = vm.$parent.$parent.$parent;
    if (detail.currentExportId !== feed.exportId || detail.isCommentLoading || !list?.__vue__ || list.__vue__.loading) return null;
    const rows = feed.commentList;
    if (!Array.isArray(rows)) throw new Error('评论列表格式变化');
    if (!rows.length && !(list.__vue__.noMore && list.innerText.includes('暂无评论'))) return null;
    const postTitle = (feed.desc?.description || items[i].querySelector('.feed-title').innerText).trim().split('\n')[0];
    const me = d.querySelector('.user-nickname')?.innerText.trim();
    // Ownership is tri-state: no recognized flags and no page nickname is NOT false.
    const owned = c => {
      const flags = [c?.isAuthor, c?.isSelf, c?.isOwner];
      const name = c?.nickname || c?.nickName || c?.contact?.nickname;
      if (flags.some(f => f === true || f === 1) || (me && name === me)) return true;
      if (flags.some(f => f === false || f === 0) || (me && name)) return false;
      return null;
    };
    const comments = rows.slice(offset).map(c => {
      const commentId = c.commentId ?? c.id;
      const author = c.nickname || c.nickName || c.contact?.nickname;
      const text = c.content ?? c.text;
      const ms = Number(c.createTime) * 1000;
      if (!commentId || !author || typeof text !== 'string' || !ms || (typeof commentId === 'number' && !Number.isSafeInteger(commentId))) {
        throw new Error('评论 ID、作者、内容或时间无法可靠读取');
      }
      const lists = [c.replyList, c.levelTwoComment, c.replyCommentList].filter(Array.isArray);
      const owners = lists.flat().map(owned);
      const known = lists.length > 0 || [c.replied, c.hasReplyByAuthor].some(f => [true, false, 1, 0].includes(f));
      const replied = !!(c.replied || c.hasReplyByAuthor || owners.includes(true));
      const replyable = known && owned(c) === false && !owners.includes(null) && !replied &&
        !feed.commentClose && !c.isDeleted && c.canReply !== false && c.canReply !== 0;
      return { postId, postTitle, commentId: String(commentId), author, uid: c.uid ?? c.contact?.uid, text, ms, replied, replyable };
    });
    const reachedCutoff = rows.at(-1)?.createTime * 1000 < cutoff &&
      rows.every((c, i) => i === 0 || Number(c.createTime) <= Number(rows[i - 1].createTime));
    const done = list.__vue__.noMore || reachedCutoff;
    if (!done) list.scrollTop = list.scrollHeight;
    return { comments, count: rows.length, done };
  }, { postId, offset, limit, cutoff });
}
async function run() {
  const limit = Number(P.maxPosts ?? 20);
  const hours = Number(P.sinceHours ?? 72);
  if (!Number.isSafeInteger(limit) || limit < 0 || !Number.isFinite(hours) || hours < 0) throw new Error('maxPosts / sinceHours 无效');
  const cutoff = Date.now() - hours * 3600000;
  await gotoSafe(page, 'https://channels.weixin.qq.com/platform/interaction/comment');
  const deadline = Date.now() + 150000;
  const comments = new Map();
  let partial = false;
  const timedOut = e => /timeout|timed[ _-]?out|超时/i.test(`${e.code ?? ''} ${e.message}`);
  async function wait(postId, offset = 0, until = deadline) {
    while (Date.now() < until) {
      let state;
      try { state = await inspect(postId, offset, limit, cutoff); }
      catch (e) {
        if (!postId || e.reason || !timedOut(e)) throw e;
        return null;
      }
      if (state?.reason) throw Object.assign(new Error(state.reason), { reason: state.reason });
      if (state && (state.ids || state.done || state.count > offset)) return state;
      await sleep(450);
    }
    if (!postId) throw new Error('等待评论作品列表加载超时');
    return null;
  }
  const { ids } = await wait();
  for (const [i, id] of ids.entries()) {
    if (Date.now() >= deadline) { partial = true; break; }
    const until = Math.min(deadline, Date.now() + 30000);
    let offset = 0;
    while (true) {
      const state = await wait(id, offset, until);
      if (!state) { partial = true; break; }
      for (const { ms, ...row } of state.comments) {
        if (ms < cutoff) continue;
        const time = new Date(ms + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
        comments.set(`${id}:${row.commentId}`, { ...row, postUrl, time });
      }
      if (state.done) break;
      offset = state.count;
    }
    if (Date.now() < deadline) {
      try { await capture(`post-${i + 1}`); }
      catch (e) {
        if (!timedOut(e)) throw e;
        partial = true;
      }
    }
  }
  if (partial && !comments.size) throw new Error('等待评论列表加载超时，没有读到可用评论');
  if (!ids.length) await capture('empty');
  return { ok: true, partial, comments: [...comments.values()], shots };
}
let result;
try {
  result = await run();
} catch (e) {
  const reason = e.reason || (await inspect(null, 0, 0).catch(() => null))?.reason;
  result = { ok: false, status: reason ? 'needs_user' : 'failed', reason, error: e.message, shots };
  await capture(result.status).catch(err => { result.shotError = err.message; });
}
emit(result);
if (result.status === 'needs_user') await task.handOff();
else await task.finish({ keep: [] });
