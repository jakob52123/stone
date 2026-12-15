const task = await taskSpace(SPACE_NAME);
const page = (await task.pages())[0];
const shots = [];
const manage = 'https://creator.douyin.com/creator-micro/content/manage';
const deadline = Date.now() + 90000;

async function check() {
  const state = await page.evaluate(() => {
    const text = document.body?.innerText || '';
    if (/login|passport|captcha/.test(location.pathname) || /扫码登录|扫码验证|扫码确认|验证码|登录抖音|请先登录|重新登录|短信验证|安全验证|身份验证|实名核验|实名认证|拖动滑块|^登录$/m.test(text) ||
        [...document.querySelectorAll('iframe[src*="captcha"],input[placeholder*="验证码"]')].some(e => e.getClientRects().length)) return 'blocked';
    return /作品\s*\(\d+\)|暂无作品/.test(text) ? 'ready' : 'loading';
  });
  if (state === 'blocked') throw Object.assign(new Error('抖音要求登录或核验'), { needsUser: true });
  if (Date.now() >= deadline) throw new Error('读取内容管理超时');
  return state === 'ready';
}

function timestamp(value) {
  if (!(value > 0)) return null;
  return new Date(Number(value) * (value < 1e12 ? 1000 : 1)).toISOString();
}

function workStatus(row, scheduledAt) {
  const flags = row.flags || {};
  // work_list 主要靠结构化标志。12-15 列表实见「仅自己可见」；「处理中」「审核中」
  // 及 status_text/status_desc 字段尚未实站核实。只匹配状态字段，不扫描标题或描述。
  const labels = [row.label, row.state, flags.status_text, flags.status_desc]
    .filter(s => typeof s === 'string').map(s => s.trim());
  if (flags.is_prohibited || labels.some(s => ['审核未通过', '审核不通过', '已驳回'].includes(s))) return 'rejected';
  if (flags.in_reviewing || labels.some(s => ['处理中', '审核中'].includes(s))) return 'reviewing';
  if (Date.parse(scheduledAt) > Date.now()) return 'scheduled';
  if (flags.is_private || flags.self_see || labels.includes('仅自己可见')) return 'private';
  return row.state === 102 ? 'published' : 'unknown';
}

async function readPosts() {
  const hours = P.sinceHours ?? 72;
  if (!Number.isFinite(hours) || hours <= 0) throw new Error('sinceHours 必须为正数');
  const cutoff = Date.now() - hours * 3600000;
  const title = (P.title || '').trim();
  const posts = new Map();
  await gotoSafe(page, manage);
  while (!await check()) await sleep(500);
  let cursor = '0';
  for (;;) {
    await check();
    const data = await page.evaluate(async cursor => {
      const query = new URLSearchParams({ status: '0', count: '12', max_cursor: cursor });
      const r = await fetch('/janus/douyin/creator/pc/work_list?' + query, { credentials: 'include', signal: AbortSignal.timeout(10000) });
      if (!r.ok) throw new Error(`work_list HTTP ${r.status}`);
      const j = await r.json();
      if (j.status_code === 0 && j.aweme_list == null && !j.has_more && /暂无作品|作品\s*\(0\)/.test(document.body.innerText)) return { more: false, rows: [] };
      if (j.status_code !== 0 || !Array.isArray(j.aweme_list)) throw new Error(`work_list 异常 ${j.status_code}`);
      return { more: j.has_more, cursor: String(j.max_cursor), rows: j.aweme_list.map(a => ({
        id: a.aweme_id, title: a.item_title || a.desc || '', desc: a.desc,
        created: a.create_time, timer: a.timer?.timer_time ?? a.timer?.publish_time ?? a.timer?.time ?? a.timer,
        flags: a.status, state: a.status_value, label: a.status_text || a.status_desc
      })) };
    }, cursor);
    for (const row of data.rows) {
      const { id, flags = {} } = row;
      const createdAt = timestamp(row.created);
      if (!id || flags.is_delete || !createdAt || Date.parse(createdAt) < cutoff) continue;
      if (title && row.title.trim() !== title && row.desc?.trim() !== title) continue;
      const scheduledAt = timestamp(row.timer);
      const status = workStatus(row, scheduledAt);
      posts.set(id, { id, url: `https://www.douyin.com/video/${id}`, title: row.title, status,
        transient: status === 'reviewing' || status === 'private',
        publishAt: scheduledAt || (['published', 'private'].includes(status) ? createdAt : null), createdAt });
    }
    if (!data.more || data.rows.every(a => a.created * 1000 < cutoff)) break;
    if (cursor === data.cursor || !/^\d+$/.test(data.cursor)) throw new Error('作品分页游标异常');
    cursor = data.cursor;
  }
  await check();
  return [...posts.values()];
}

let result, handed = false;
try {
  result = { ok: true, posts: await readPosts() };
} catch (e) {
  handed = /user now controls|EGO_USER_CONTROL|permission prompt/i.test(String(e));
  result = e.needsUser || handed ? { ok: false, status: 'needs_user', reason: e.message } : { ok: false, status: 'failed', error: e.message };
}
if (!handed && P.shotDir) {
  try {
    shots.push(await shot(page, result.status || 'manage'));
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
