const task = await taskSpace(SPACE_NAME);
const page = (await task.pages())[0];
const shots = [];
let deadline = Date.now() + 120000;
let nearbyCursor = '0', estimatedMs = 0, scannedPage = 0, typed = false;
const diagnostics = { titleSeen:false, rows:0, authorHits:0, bodyHits:0, scrolls:0 };
const contents = () => page.evaluate(selector => document.querySelector(selector)?.innerText.trim() ?? null, editor);
const editor = '[class^="reply-content-"] [contenteditable="true"][placeholder^="回复 "]';
let attempted = false;
const humanControl = e => /user now controls|EGO_USER_CONTROL|permission prompt/i.test(String(e));

async function capture(name) {
  if (!P.shotDir) return;
  shots.push(await shot(page, name));
}

async function check() {
  const blocked = await page.evaluate(() => /login|passport|captcha/.test(location.pathname) ||
    /扫码登录|扫码验证|扫码确认|验证码|登录抖音|请先登录|重新登录|短信验证|安全验证|身份验证|实名核验|实名认证|拖动滑块|^登录$/m.test(document.body?.innerText || '') ||
    [...document.querySelectorAll('iframe[src*="captcha"],input[placeholder*="验证码"]')].some(e => e.getClientRects().length));
  if (blocked) throw Object.assign(new Error('抖音要求登录或核验'), { needsUser: true });
  if (Date.now() >= deadline) throw new Error('回复操作超时');
}

async function waitFor(probe, label, ms = 15000) {
  const end = Math.min(deadline, Date.now() + ms);
  do {
    await check();
    const value = await probe();
    if (value) return value;
    await sleep(400);
  } while (Date.now() < end);
  throw new Error(`等待超时：${label}`);
}

// 从作品、评论列表按原始字符串 ID 重新定位；不把 DOM 的第 N 行当作身份。
async function findRow(works, fullScan = false, fallback = false) {
  const seen = new Set(), comments = new Map(), cursors = [];
  const started = Date.now(), scanUntil = started + 60000;
  const cutoff = started - 72 * 3600000;
  const nearby = !works && !fullScan && !fallback;
  let cursor = nearby ? nearbyCursor : '0', targetPage;
  while (!seen.has(cursor)) {
    if (nearby && seen.size >= 10) break;
    if (fullScan && (seen.size >= 150 || Date.now() >= scanUntil)) throw new Error('评论过多，未发送');
    seen.add(cursor);
    cursors.push(cursor);
    await check();
    const data = await page.evaluate(async ({ postId, works, cursor }) => {
      const path = works ? '/janus/douyin/creator/pc/work_list?' : '/web/api/third_party/aweme/api/comment/read/aweme/v1/web/comment/list/select/?';
      const query = new URLSearchParams(works ? { status: '0', count: '12', max_cursor: cursor } :
        { aweme_id: postId, cursor, count: '10', aid: '2906', device_platform: 'webapp' });
      const r = await fetch(path + query, { credentials: 'include', signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw new Error(`评论查询 HTTP ${r.status}`);
      const j = await r.json();
      if (j.status_code !== 0) throw new Error(`评论查询失败 ${j.status_code}`);
      const rows = works ? j.aweme_list : j.comments;
      if (!works && (!Array.isArray(rows) || ![true, false, 0, 1].includes(j.has_more))) throw new Error('评论分页不完整，无法安全区分');
      return { more: j.has_more, cursor: String(works ? j.max_cursor : j.cursor), rows: (rows || []).map(a => works ?
        { id: a.aweme_id, title: a.desc, owner: a.author?.uid } : {
          id: a.cid, created: a.create_time, postId: a.aweme_id, author: a.user?.nickname, uid: a.user?.uid, body: a.text,
          blocked: a.status !== 1 || a.can_reply === false || a.is_blocked || a.is_author,
          incomplete: a.reply_comment_total > (a.reply_comment || []).length,
          replies: (a.reply_comment || []).map(x => ({ uid: x.user?.uid, text: x.text }))
        }) };
    }, { postId: P.postId, works, cursor });
    if (works) {
      const hit = data.rows.find(a => a.id === P.postId);
      if (hit) {
        if (data.rows.filter(a => a.title === hit.title).length !== 1) throw new Error('同名作品，无法安全区分');
        return hit;
      }
    } else {
      if (fullScan && Date.now() >= scanUntil) throw new Error('评论过多，未发送');
      for (const row of data.rows) {
        if (!fullScan && row.id !== P.commentId) continue;
        if (!row.id || row.postId !== P.postId) throw new Error('评论身份不完整');
        if ((fullScan || fallback) && row.id === P.commentId && !targetPage) {
          targetPage = cursors.length;
          nearbyCursor = cursors[Math.max(0, targetPage - 4)];
        }
        comments.set(row.id, row);
      }
      if (!fullScan && comments.has(P.commentId)) break;
    }
    if (!data.more) break;
    if (!data.rows.length || seen.has(data.cursor) || !/^\d+$/.test(data.cursor)) throw new Error('分页不完整，无法安全区分');
    cursor = data.cursor;
  }
  if (works) throw new Error('找不到目标作品');
  const hit = comments.get(P.commentId);
  if (!hit && nearby) return findRow(false, false, true);
  if (!hit || (fullScan && hit.created * 1000 < cutoff)) throw new Error('找不到目标评论');
  if (!fullScan) return hit;
  scannedPage = targetPage;
  const compact = s => s?.replace(/[\s\p{Default_Ignorable_Code_Point}]/gu, '');
  estimatedMs = (Date.now() - started) / cursors.length * targetPage;
  for (const c of comments.values()) {
    if (c !== hit && c.author?.trim() === hit.author?.trim() && compact(c.body) === compact(hit.body)) {
      throw new Error('同名同文评论，无法安全区分');
    }
  }
  return hit;
}

async function lookup(fullScan = false) {
  const { title, owner } = await findRow(true);
  if (!title || !owner) throw new Error('缺少作品描述或作者');
  const c = await findRow(false, fullScan);
  if (c.postId !== P.postId || !c.uid || c.uid === owner || c.blocked || !c.author || !c.body) throw new Error('目标评论不可回复');
  return { title, owner, author: c.author, body: c.body, incomplete: c.incomplete,
    own: c.replies.filter(x => x.uid === owner).map(x => x.text) };
}

async function run() {
  assertLiveAllowed();
  requireNickname();
  if (!['live', 'dry-run'].includes(P.mode) || !P.text?.trim() || ![P.postId, P.commentId].every(id => typeof id === 'string' && /^\d+$/.test(id))) throw new Error('回复参数不完整');
  await gotoSafe(page, 'https://creator.douyin.com/creator-micro/interactive/comment');
  await waitFor(() => page.evaluate(() => document.body.innerText.includes('选择作品')), '评论管理', 45000);
  const target = await lookup(true);
  if (isLive() && estimatedMs > 15000) throw new Error('目标评论太靠后，未发送');
  if (target.own.length || target.incomplete) throw new Error('已有作者回复或二级评论不完整');
  await check();
  await page.click('loc=role:button[name="选择作品"]', { label: '打开作品选择器' });
  await waitFor(() => page.evaluate(title => {
    const compact = s => s.replace(/[\s\p{Default_Ignorable_Code_Point}]/gu, '');
    const items = [...document.querySelectorAll('button[aria-label],[role="button"][aria-label]')]
      .filter(e => compact(e.getAttribute('aria-label')) === '选择作品' + compact(title) && e.getClientRects().length);
    if (items.length > 1) throw new Error('多个同名作品');
    if (!items.length) return false;
    items[0].click();
    return true;
  }, target.title), '选择目标作品');
  function locateRow({ title, author, body, commentId, open }) {
    const compact = s => s.replace(/[\s\p{Default_Ignorable_Code_Point}]/gu, '');
    const titleSeen = !!compact(title) && compact(document.body.innerText).includes(compact(title));
    const rows = [...document.querySelectorAll('[class^="comment-content-text-"]')];
    const stats = { titleSeen, rows:rows.length, authorHits:0, bodyHits:0, scrolled:false };
    const matches = rows.filter(e => {
      const copy = e.cloneNode(true);
      for (const img of copy.querySelectorAll('img')) img.replaceWith(img.alt);
      const sameAuthor = e.parentElement.querySelector('[class^="username-"]')?.innerText.trim() === author.trim();
      const sameBody = compact(copy.textContent) === compact(body);
      if (sameAuthor) stats.authorHits++;
      if (sameBody) stats.bodyHits++;
      return sameAuthor && sameBody;
    });
    if (matches.length > 1) throw new Error('页面评论不唯一');
    if (!titleSeen || !matches.length) {
      if (open && titleSeen && !document.body.innerText.includes('没有更多评论')) {
        let list = rows[0]?.parentElement ?? document.querySelector('[class*="comment-list-"]');
        while (list && list !== document.body && !(list.scrollHeight > list.clientHeight && /auto|scroll/.test(getComputedStyle(list).overflowY))) list = list.parentElement;
        if (!list || list === document.body) list = document.scrollingElement;
        if (list) {
          const before = list.scrollTop;
          list.scrollTop = list.scrollHeight;
          stats.scrolled = list.scrollTop !== before;
        }
      } else if (open && titleSeen) throw new Error('没有更多评论，未找到目标评论');
      return stats;
    }
    // Inspect only the matched row and its React ancestors, never another row's props.
    let bound = false;
    function checkId(props) {
      // Top-level comment component: both fields are string copies of API cid.
      if (props?.levelOneCid == null) return;
      if (props.levelOneCid !== commentId || props.id !== commentId) throw new Error('页面评论 cid 不一致');
      bound = true;
    }
    for (let el = matches[0], n = 0; el && n < 4; el = el.parentElement, n++) {
      for (const key of Object.keys(el)) {
        if (key.startsWith('__reactProps$')) checkId(el[key]);
        if (!key.startsWith('__reactFiber$')) continue;
        for (let f = el[key], i = 0; f && i < 8; f = f.return, i++) {
          checkId(f.memoizedProps);
          checkId(f.pendingProps);
        }
      }
    }
    if (!bound) throw new Error('页面评论 cid 不一致或缺失，无法安全区分');
    stats.found = true;
    if (!open) return stats;
    const buttons = [...matches[0].parentElement.querySelectorAll('[class^="operations-"] [class^="item-"]')].filter(e => e.innerText.trim() === '回复');
    if (buttons.length !== 1) throw new Error('未找到唯一的行内回复按钮');
    buttons[0].click();
    return stats;
  }
  async function locate(open) {
    const result = await page.evaluate(locateRow, { ...target, commentId: P.commentId, open });
    for (const key of ['titleSeen','rows','authorHits','bodyHits']) diagnostics[key] = result[key];
    if (result.scrolled) diagnostics.scrolls++;
    return result.found;
  }
  try { await waitFor(() => locate(true), '目标评论', 15000 + 2000 * scannedPage); }
  catch (error) {
    if (/超时/.test(error.message)) error.message = `目标评论在页面上太靠后，未发送 · ${JSON.stringify(diagnostics)}`;
    throw error;
  }
  await waitFor(() => page.evaluate(({ editor, author }) => {
    const els = document.querySelectorAll(editor);
    return els.length === 1 && els[0].getAttribute('placeholder')?.match(/^回复\s+(.+)：$/u)?.[1].trim() === author.trim() && !els[0].innerText.trim();
  }, { editor, author: target.author }), '空白行内回复框');
  await page.click(editor, { label: '聚焦行内回复框' });
  typed = true;
  await page.keyboard.insertText(P.text);
  await waitFor(async () => await contents() === P.text.trim(), '回复文字回读');
  await capture('filled');
  if (!isLive()) {
    await check();
    await page.fill(editor, '');
    await waitFor(async () => await contents() === '', '清空输入框');
    typed = false;
    await page.click('text="取消"', { label: '关闭空白回复框' });
    await waitFor(async () => await contents() === null, '关闭回复框');
    await capture('cleared');
    return { ok: true, status: 'dry_run_filled', cidField: 'React memoizedProps.levelOneCid + id' };
  }
  const recheckAt = Date.now();
  const current = await lookup();
  if (Date.now() - recheckAt > 12000) throw new Error('目标评论位置变化，未发送');
  if (JSON.stringify(current) !== JSON.stringify(target) || await contents() !== P.text.trim()) throw new Error('发送前作品、评论或输入内容变化');
  await check();
  await checkDouyinNickname(page);
  if (!await locate(false)) throw new Error('发送前目标评论变化');
  assertLiveAllowed();
  attempted = true;
  // 页面上另有作品级「发送」，只允许与当前行内框、取消按钮同组的唯一发送控件。
  const receipt = await page.evaluate(({ editor, author, text }) => {
    if (/login|passport|captcha/.test(location.pathname) ||
        /扫码登录|扫码验证|扫码确认|验证码|登录抖音|请先登录|重新登录|短信验证|安全验证|身份验证|实名核验|实名认证|拖动滑块|^登录$/m.test(document.body?.innerText || '') ||
        [...document.querySelectorAll('iframe[src*="captcha"],input[placeholder*="验证码"]')].some(e => e.getClientRects().length)) return { blocked:true };
    const field = document.querySelector(editor);
    if (!field || field.innerText.trim() !== text.trim() || field.getAttribute('placeholder')?.match(/^回复\s+(.+)：$/u)?.[1].trim() !== author.trim()) throw new Error('回复框变化');
    let group = field.parentElement;
    while (group && ![...group.querySelectorAll('*')].some(e => e.innerText?.trim() === '取消')) group = group.parentElement;
    if (!group || group.querySelectorAll('[contenteditable="true"]').length !== 1) throw new Error('回复操作组不唯一');
    const buttons = [...group.querySelectorAll('*')].filter(e => e.innerText?.trim() === '发送' &&
      ![...e.children].some(child => child.innerText?.trim() === '发送') && e.getClientRects().length);
    if (buttons.length !== 1 || buttons[0].closest(':disabled,[aria-disabled="true"]')) throw new Error('无法确定行内发送控件');
    buttons[0].click();
  }, { editor, author: target.author, text: P.text });
  if (receipt?.blocked) {
    attempted = false;
    throw Object.assign(new Error('抖音要求登录或核验'), {needsUser:true});
  }
  deadline = Date.now() + 25000;
  await waitFor(async () => {
    await sleep(1500);
    try {
      const after = await lookup();
      return after.owner === target.owner && after.own.includes(P.text);
    } catch (error) {
      if (error.needsUser || humanControl(error) || /评论身份不完整|目标评论不可回复|回复操作超时/.test(error.message)) throw error;
      return false;
    }
  }, '作者回复回读', 25000);
  await capture('replied');
  return { ok: true, status: 'replied' };
}

let result, handed = false;
try {
  result = await run();
} catch (e) {
  handed = humanControl(e);
  let needsUser = e.needsUser || handed;
  if (!needsUser) {
    try { await check(); } catch (err) {
      handed = humanControl(err);
      needsUser = err.needsUser || handed;
      if (needsUser) e = err;
    }
  }
  result = needsUser ? { ok: false, status: 'needs_user', reason: e.message } :
    { ok: false, status: attempted ? 'unknown' : 'failed', error: e.message, accountMismatch: e.accountMismatch };
  if (needsUser && !attempted && typed && !handed) {
    try {
      const value = await contents();
      if (value !== '' && value !== P.text.trim()) throw new Error('回复框变化');
      if (value) await page.fill(editor, '');
      if (await contents() !== '') throw new Error('清空失败');
      typed = false;
      await page.evaluate(selector => {
        const field = document.querySelector(selector);
        for (let group = field?.parentElement; group && group !== document.body; group = group.parentElement) {
          if (group.querySelectorAll('[contenteditable="true"]').length !== 1) return;
          const buttons = [...group.querySelectorAll('*')].filter(e => e.innerText?.trim() === '取消' && !e.children.length);
          if (buttons.length === 1) { buttons[0].click(); return; }
        }
      }, editor);
    } catch (err) { handed = humanControl(err); }
  }
  if (!handed) {
    try { await capture(result.status); } catch (err) {
      handed = humanControl(err);
      if (handed) result = { ok: false, status: 'needs_user', reason: err.message };
      else result.shotError = err.message;
    }
  }
}
if (result.status === 'needs_user' && typed && !attempted) result.reason += '；回复框留有未发送文字，请删除，勿点发送';
if (result.status === 'needs_user' && attempted) result.reason = `已点击发送一次，请先到评论管理核对是否已回复，勿再点发送；${result.reason}`;
emit({ ...result, attempted, diagnostics, shots });
if (!handed) {
  if (result.status === 'needs_user') await task.handOff();
  else await task.finish({ keep: [] });
}
