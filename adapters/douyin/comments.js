const task = await taskSpace(SPACE_NAME);
const page = (await task.pages())[0];
const shots = [];
const deadline = Date.now() + 120000;
const commentPage = 'https://creator.douyin.com/creator-micro/interactive/comment';

async function check() {
  const state = await page.evaluate(() => {
    const text = document.body?.innerText || '';
    if (/login|passport|captcha/.test(location.pathname) || /扫码登录|扫码验证|扫码确认|验证码|登录抖音|请先登录|重新登录|短信验证|安全验证|身份验证|实名核验|实名认证|拖动滑块|^登录$/m.test(text) ||
        [...document.querySelectorAll('iframe[src*="captcha"],input[placeholder*="验证码"]')].some(e => e.getClientRects().length)) return 'blocked';
    return /选择作品|暂无作品|还没有作品/.test(text) ? 'ready' : 'loading';
  });
  if (state === 'blocked') throw Object.assign(new Error('抖音要求登录或核验'), { needsUser: true });
  if (Date.now() >= deadline) throw new Error('评论读取超时');
  return state === 'ready';
}

// 只带业务参数。使用 item_id_plain 而非不透明的 item_id，ID 全程保留字符串。
async function list(kind, cursor = '', postId = '') {
  await check();
  const data = await page.evaluate(async ({ kind, cursor, postId }) => {
    const works = kind === 'works';
    const path = works ? '/aweme/v1/creator/item/list' : '/web/api/third_party/aweme/api/comment/read/aweme/v1/web/comment/list/select/';
    const query = new URLSearchParams(works ? { cursor, count: '12' } :
      { aweme_id: postId, cursor, count: '10', aid: '2906', device_platform: 'webapp' });
    const r = await fetch(path + '?' + query, { credentials: 'include', signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error(`${kind} HTTP ${r.status}`);
    const j = await r.json();
    if (j.status_code !== 0) throw new Error(`${kind} 返回 ${j.status_code}`);
    const rows = works ? j.item_info_list : j.comments;
    if (!Array.isArray(rows) && (j.has_more || j.total_count || j.total)) throw new Error(`${kind} 缺少列表`);
    return { cursor: String(j.cursor), more: j.has_more, rows: (rows || []).map(a => works ?
      { id: a.item_id_plain, title: a.title, count: a.comment_count } : {
        id: a.cid, postId: a.aweme_id, text: a.text, author: a.user?.nickname, uid: a.user?.uid,
        created: a.create_time, status: a.status, replies: (a.reply_comment || []).map(c => c.user?.uid),
        replyCount: a.reply_comment_total, blocked: a.is_author || a.is_blocked || a.can_reply === false
      }) };
  }, { kind, cursor, postId });
  if (data.more && (!data.rows.length || data.cursor === cursor)) throw new Error(`${kind} 分页无进展`);
  return data;
}

async function collect() {
  const max = P.maxPosts ?? 20;
  const hours = P.sinceHours ?? 72;
  if (!Number.isInteger(max) || max < 1 || !Number.isFinite(hours) || hours <= 0) throw new Error('maxPosts / sinceHours 无效');
  const cutoff = Date.now() - hours * 3600000;
  await gotoSafe(page, commentPage);
  while (!await check()) await sleep(500);
  const posts = [];
  let cursor = '';
  while (posts.length < max) {
    const data = await list('works', cursor);
    posts.push(...data.rows.slice(0, max - posts.length));
    if (!data.more) break;
    cursor = data.cursor;
  }
  if (!posts.length) return [];
  const owner = await page.evaluate(async () => {
    const r = await fetch('/janus/douyin/creator/pc/work_list?status=0&count=1&max_cursor=0', { credentials: 'include', signal: AbortSignal.timeout(10000) });
    return (await r.json()).aweme_list?.[0]?.author?.uid;
  });
  if (!owner) throw new Error('无法确认作品作者，拒绝判断可回复性');
  const comments = new Map();
  for (const post of posts) {
    if (post.count === 0) continue;
    if (!/^\d+$/.test(post.id)) throw new Error('作品缺少明文 ID');
    cursor = '0';
    for (;;) {
      const data = await list('comments', cursor, post.id);
      for (const c of data.rows) {
        if (!c.id || c.postId !== post.id) throw new Error('评论与作品 ID 不匹配');
        if (c.created * 1000 < cutoff) continue;
        const replied = c.replies.includes(owner);
        // 站点不一定内联全部二级回复，无法排除作者已回复时不自动回。
        const complete = (c.replyCount ?? 0) <= c.replies.length;
        comments.set(c.id, { postId: post.id, postTitle: post.title, postUrl: `https://www.douyin.com/video/${post.id}`,
          commentId: c.id, author: c.author, uid: c.uid, text: c.text, time: new Date(c.created * 1000).toISOString(), replied,
          replyable: Boolean(complete && !replied && c.uid && c.uid !== owner && !c.blocked && c.status === 1) });
      }
      if (!data.more || data.rows.every(c => c.created * 1000 < cutoff)) break;
      cursor = data.cursor;
    }
  }
  await check();
  return [...comments.values()].sort((a, b) => b.time.localeCompare(a.time));
}

let result, handed = false;
try {
  result = { ok: true, comments: await collect() };
} catch (e) {
  handed = /user now controls|EGO_USER_CONTROL|permission prompt/i.test(String(e));
  result = e.needsUser || handed ? { ok: false, status: 'needs_user', reason: e.message } : { ok: false, status: 'failed', error: e.message };
}
if (!handed && P.shotDir) {
  try {
    shots.push(await shot(page, result.status || 'list'));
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
