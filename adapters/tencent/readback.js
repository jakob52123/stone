const task = await taskSpace(SPACE_NAME);
const page = (await task.pages())[0];
const url = 'https://channels.weixin.qq.com/platform/post/list';
const shots = [];
async function capture(name) {
  if (P.shotDir) shots.push(await page.screenshot({ path: __path.join(P.shotDir, `tencent-readback-${name}.png`) }));
}
async function inspect() {
  return page.evaluate(() => {
    const d = document.querySelector('wujie-app')?.shadowRoot;
    if ([document, d].some(root => root?.querySelector('iframe[src*="captcha" i],iframe[src*="verify" i]')?.offsetWidth)) return { reason: '需要人工验证' };
    const prompts = [document, d].flatMap(root => [...(root?.querySelectorAll('.weui-desktop-dialog__wrp,[role=dialog],.login,.login-wrap,.weui-desktop-toast,.verify-wrap,.captcha') || [])])
      .filter(e => e.offsetWidth).map(e => e.innerText).join('\n');
    const reason = /login|qrconnect/i.test(location.pathname) || document.querySelector('iframe[src*="qrconnect"]') || /扫码登录|登录已过期/.test(document.body.innerText)
      ? '视频号需要登录' : prompts.match(/扫码登录|重新登录|登录失效|实名(?:核验|验证|认证)|验证码|短信验证|安全验证|身份验证|滑块|扫码验证|人机验证|微信扫码/)?.[0];
    if (reason) return { reason };
    const list = d?.querySelector('.post-list');
    const total = list?.querySelector('.post-list-header')?.innerText.match(/视频\s*\((\d+)\)/)?.[1];
    if (!list || !total) return {};
    const rows = [...list.querySelectorAll('.post-feed-item')];
    if (!rows.length && total !== '0' && !/暂无视频|无搜索结果|未搜索到/.test(list.innerText)) return {};
    // The page formats timestamps in the browser zone. Read the list's epoch values instead.
    const posts = rows.map(row => {
      const post = row.__vue__?.$props.post;
      const title = (post?.desc?.description || row.querySelector('.post-title')?.textContent || '').trim().split('\n')[0];
      const info = row.querySelector('.posted-info,.unposted-info')?.innerText || '';
      const status = /审核不通过|未通过|违规|已驳回/.test(info) ? 'rejected'
        : /审核中|待审核|处理中/.test(info) ? 'reviewing'
        : /将于.*发表|定时发表/.test(info) ? 'scheduled'
        : /仅自己可见|私密/.test(info) ? 'private'
        : row.querySelector('.posted-info .post-time') ? 'published' : 'unknown';
      const created = Number(post?.createTime) * 1000;
      const effective = Number(post?.effectiveTime) * 1000;
      if (!post?.objectId || !created) throw new Error('视频管理列表缺少作品 ID 或创建时间');
      return { id: post.objectId, title, status, created, effective };
    });
    const next = [...list.querySelectorAll('a,button')].find(e => e.offsetWidth && !e.disabled && !/disabled/.test(e.className)
      && (e.innerText.trim() === '下一页' || e.classList.contains('weui-desktop-btn__next')));
    return { posts, next: !!next };
  });
}
const beijing = ms => new Date(ms + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
async function run() {
  const hours = Number(P.sinceHours ?? 72);
  if (!Number.isFinite(hours) || hours < 0) throw new Error('sinceHours 无效');
  const cutoff = Date.now() - hours * 3600000;
  const wanted = (P.title || '').trim();
  await gotoSafe(page, url);
  const deadline = Date.now() + 60000;
  const found = new Map();
  let previous;
  while (Date.now() < deadline) {
    const state = await inspect();
    if (state.reason) return { ok: false, status: 'needs_user', reason: state.reason, shots };
    const rows = state.posts;
    if (!rows || (rows.length && previous === rows[0].id)) { await sleep(400); continue; }
    for (const row of rows) {
      if (row.created < cutoff || (wanted && wanted !== row.title && row.id !== P.evidenceId)) continue;
      const published = ['published', 'private'].includes(row.status);
      const publishTime = row.effective || (published ? row.created : null);
      found.set(row.id, { id: row.id, url, title: row.title, status: row.status,
        publishAt: publishTime ? beijing(publishTime) : null, createdAt: beijing(row.created) });
    }
    if (!state.next || rows.every(r => r.created < cutoff)) return { ok: true, posts: [...found.values()], shots };
    previous = rows[0].id;
    await page.evaluate(() => {
      const list = document.querySelector('wujie-app').shadowRoot.querySelector('.post-list');
      const next = [...list.querySelectorAll('a,button')].find(e => e.offsetWidth && !e.disabled && !/disabled/.test(e.className)
        && (e.innerText.trim() === '下一页' || e.classList.contains('weui-desktop-btn__next')));
      if (next) next.click();
    });
  }
  throw new Error('视频管理加载或翻页超时');
}
let result;
try {
  result = await run();
  await capture(result.status || 'list');
} catch (e) {
  const reason = result?.reason || (await inspect().catch(() => ({}))).reason;
  result = { ok: false, status: reason ? 'needs_user' : 'failed', reason, error: e.message, shots };
  await capture(result.status).catch(err => { result.shotError = err.message; });
}
emit(result);
if (result.status === 'needs_user') await task.handOff();
else await task.finish({ keep: [] });
