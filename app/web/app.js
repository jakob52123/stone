import { request, mediaSource, shortError } from '/wb/auth.js';
let root = document, returnToBot;
const $ = (s) => root.querySelector(s);
let content = $('#content'), tools = $('#tools'), notice = $('#notice');
// The workbench mounts the same publish/review flow inside the Bot delivery surface.
export function mountPublish(host, onReturn, review) {
  root = host;
  content = $('#content');
  tools = $('#tools');
  notice = $('#notice');
  returnToBot = onReturn;
  return review
    ? api('view').then((v) => {
      view = v;
      return api('review', { jobId: review });
    }).then(reviewPage)
    : go('new');
}
export function leavePublish() {
  ++generation;
  releaseSelection();
  pickers.clear();
  returnToBot = null;
}
export function pickNative(kind) {
  const shell = window.webkit?.messageHandlers?.autopub;
  if (!shell) return Promise.resolve(null);
  return new Promise((resolve) => {
    const id = crypto.randomUUID();
    pickers.set(id, resolve);
    shell.postMessage({ cmd: 'pickFile', kind, id });
  });
}
const names = {
  douyin: '抖音',
  tencent: '视频号',
  kuaishou: '快手',
  xiaohongshu: '小红书',
  bilibili: '哔哩哔哩',
};
let view, page = 'publish', generation = 0, selection = null;
function releaseSelection(assets = selection) {
  if (!assets) return;
  if (assets === selection) selection = null;
  request('/api/release-selection', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(assets),
    keepalive: true,
  }).catch(() => {});
}
window.addEventListener('pagehide', () => releaseSelection());
function el(tag, text, cls) {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}
function say(text) {
  notice.hidden = !text;
  notice.textContent = text || '';
}
export function stateLabel(state) {
  return ({ 要你处理: '待核对', 预填好了: '已预填', 正在发送: '发送中', 暂停中: '已暂停', 尚未检查: '未检查' })[state] || state;
}
export function attentionTitle(a) {
  if (a.jobId) return a.title;
  if (a.title.startsWith('任务文件')) return '任务读取失败';
  return a.title.replace('需要扫码', '待扫码').replace('暂停中', '已暂停');
}
function lintStatus({ field, reason }) {
  if (/核验提示词/.test(reason)) return '含核验词';
  if (/短标题/.test(reason)) return '短标题无效';
  if (/重复标题/.test(reason)) return '首句重复';
  if (/话题重复/.test(reason)) return '话题重复';
  const label = field.startsWith('tags') ? '话题' : ({
    title: '标题', desc: '简介', 'platformExtra.shortTitle': '短标题', 'platformExtra.category': '分区',
    visibility: '可见范围', targets: '平台', platform: '平台',
  })[field] || '文案';
  return label + (/超过/.test(reason) ? '超限' : '无效');
}
function btn(text, fn, cls) {
  const n = el('button', text, cls);
  n.type = 'button';
  n.onclick = async () => {
    n.disabled = true;
    try {
      await fn();
    } catch (e) {
      say(/本机定时/.test(e.message) ? '本机定时优先' : shortError(e.message));
    } finally {
      n.disabled = page === 'review' && cls === 'primary' && view.summary.pausedAll;
    }
  };
  return n;
}
function section(title, parent = content) {
  const s = el('section');
  s.append(el('h2', title));
  parent.append(s);
  return s;
}
function bar(...children) {
  const b = el('div', null, 'bar');
  b.append(...children);
  return b;
}
function field(label, input) {
  const l = el('label', null, 'field');
  l.append(el('span', label), input);
  return l;
}
function check(label, checked, change) {
  const l = el('label'), i = el('input');
  i.type = 'checkbox';
  i.checked = checked;
  i.onchange = () => change?.(i);
  l.append(i, document.createTextNode(label));
  return [l, i];
}
const fmt = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
export function time(value, empty = '—') {
  if (!value) return empty;
  if (/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(value)) return value.slice(5);
  const ms = /^\d{10,13}$/.test(value)
    ? Number(value) * (String(value).length === 10 ? 1000 : 1)
    : Date.parse(value);
  if (!Number.isFinite(ms)) return empty;
  const p = Object.fromEntries(fmt.formatToParts(ms).map(({ type, value }) => [type, value]));
  return `${p.month}-${p.day} ${p.hour}:${p.minute}`;
}
async function api(path, data) {
  const r = await request(
    '/api/' + path,
    data === undefined
      ? {}
      : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) },
  );
  const v = await r.json();
  if (!r.ok) throw Error(v.error || '读取失败');
  return v;
}
async function task(path, data) {
  const { id } = await api(path, data);
  for (;;) {
    const t = await api('tasks/' + id);
    if (t.status === 'done') {
      say('已完成');
      return t.result;
    }
    if (t.status === 'failed') {
      if (path === 'confirm' && t.result?.targets) {
        if (returnToBot) {
          view = await api('view');
          page = 'remaining';
          heading('发布');
          tools.append(btn('返回', () => go('publish')));
          itemRows('待发布', view.upcoming.filter(x => x.jobId === t.result.jobId));
        } else await go('publish');
        say(t.result.targets.some(x => x.deferred) ? '本机定时优先' : shortError(t.error));
        return t.result;
      }
      throw Error(t.error);
    }
    say(view?.summary.pausedAll && path === 'confirm' ? '已暂停' : t.label.startsWith('预填 ') ? t.label : '处理中');
    await new Promise((r) => setTimeout(r, 650));
  }
}
function external(url) {
  if (view.demo) return;
  let u;
  try {
    u = new URL(url);
  } catch {}
  if (u?.protocol !== 'https:' || u.username || u.password) throw Error('作品链接无效');
  const shell = window.webkit?.messageHandlers?.autopub;
  if (shell) shell.postMessage({ cmd: 'openExternal', url: u.href });
  else window.open(u.href, '_blank', 'noopener,noreferrer');
}
async function action(data) {
  await task('action', data);
  await go(page);
}
function ask(message, accept, dismiss = '取消') {
  return new Promise((resolve) => {
    const dialog = el('dialog'), title = el('h2', message);
    const finish = (ok) => {
      dialog.close();
      dialog.remove();
      resolve(ok);
    };
    dialog.oncancel = (e) => {
      e.preventDefault();
      finish(false);
    };
    dialog.append(title, bar(btn(dismiss, () => finish(false)), btn(accept, () => finish(true), 'primary')));
    document.body.append(dialog);
    dialog.showModal();
  });
}
function heading(text) {
  $('h1').textContent = text;
  document.title = 'autopub · ' + text;
  tools.replaceChildren();
  content.replaceChildren();
}
async function go(next) {
  releaseSelection();
  pickers.clear();
  const g = ++generation;
  page = next;
  if (returnToBot && next === 'publish') {
    const back = returnToBot;
    leavePublish();
    return back();
  }
  say('');
  const v = await api('view');
  if (g !== generation) return;
  view = v;
  if ($('#pause')) $('#pause').checked = v.summary.pausedAll;
  if (v.summary.pausedAll) say('已暂停');
  for (const n of document.querySelectorAll('nav button')) {
    if (n.id === (['new', 'review'].includes(next) ? 'publish' : next)) {
      n.setAttribute('aria-current', 'page');
    } else n.removeAttribute('aria-current');
  }
  if (next === 'publish') publishPage();
  if (next === 'accounts') accountsPage();
  if (next === 'new') newPage();
  if (next === 'comments') {
    const rows = await api('comments');
    if (g === generation) commentsPage(rows);
  }
}
function itemRows(title, items, recent = false) {
  if (!items.length) return;
  const s = section(title);
  const groups = new Map();
  for (const t of items) {
    const key = t.jobId + '|' + (recent ? '' : t.at);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(t);
  }
  const list = el('div', null, 'list');
  s.append(list);
  for (const ts of groups.values()) {
    const t = ts[0], row = el('article', null, 'row'), main = el('div', null, 'grow stack');
    if (t.cover) {
      const img = el('img', null, 'thumb');
      img.alt = '';
      mediaSource(img, t.cover);
      img.onerror = () => img.replaceWith(el('span', '视频', 'placeholder'));
      row.append(img);
    } else row.append(el('span', '视频', 'placeholder'));
    main.append(el('h3', [...new Set(ts.map((x) => x.title))].join(' / ')));
    const tags = bar();
    for (const x of ts) {
      const label = x.name + ' · ' + stateLabel(x.state);
      const group = bar(x.url ? btn(label, () => external(x.url), 'badge') : el('span', label, 'badge'));
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', x.name);
      tags.append(group);
      if (x.planned) {
        group.append(btn('预填', () => action({ action: 'preflight', platform: x.platform, jobId: x.jobId })));
      }
      if (!x.ready && x.state === '预填好了' && !view.upcoming.some(y => y.jobId === x.jobId && y.planned)) {
        group.append(btn('拆分核对', async () => {
          if (!await ask('单独核对？', '拆分')) return;
          const { jobId } = await task('action', { action:'preflight', platform:x.platform, jobId:x.jobId });
          reviewPage(await api('review', { jobId }));
        }));
      }
      if (x.cancel) {
        group.append(btn('取消', async () => {
          if (await ask('取消发布？', '确认取消', '返回')) {
            await action({ action: 'cancel', platform: x.platform, jobId: x.jobId });
          }
        }));
      }
    }
    main.append(tags);
    row.append(main, el('time', time(t.at, '立即')));
    if (t.ready) {
      row.append(btn('核对预填', async () => reviewPage(await api('review', { jobId: t.jobId }))));
    }
    list.append(row);
  }
}
function publishPage() {
  heading('发布');
  tools.append(btn('新建发布', () => go('new'), 'primary'));
  if (view.attention.length) {
    const sec = section('待处理');
    for (const a of view.attention) {
      const card = el('article', null, 'card row'), desc = el('div', null, 'grow');
      desc.append(el('h3', attentionTitle(a)));
      if (a.jobId) desc.append(el('p', shortError(a.detail, '待核对')));
      const label = {
        external: '登录',
        work: '核对',
        retry: '重新检查',
        login: '重新检查',
        refresh: '重新检查',
        preflight: '重试',
        reconcile: '重新检查',
      }[a.action];
      card.append(
        desc,
        btn(
          label,
          () =>
            ['external', 'work'].includes(a.action)
              ? external(a.url)
              : a.action === 'refresh'
              ? go('publish')
              : action(a),
        ),
      );
      sec.append(card);
    }
  }
  itemRows('待发布', view.upcoming);
  itemRows('最近发出', view.recent, true);
}
function accountsPage() {
  heading('账号');
  const sec = section('平台');
  for (const a of view.accounts) {
    const r = el('article', null, 'row'), info = el('div', null, 'grow');
    info.append(
      el('h3', [a.name, a.nickname].filter(Boolean).join(' · ')),
      el('p', stateLabel(a.status)),
      el('small', time(a.at)),
    );
    r.append(
      info,
      btn('登录', () => external(a.url)),
      btn('重新检查', () => action({ action: 'login', platform: a.platform })),
    );
    sec.append(r);
  }
  const services = section('本机服务');
  for (const [key, label] of [['alma', '飞书机器人'], ['tick', '定时发布']]) {
    const s = view.summary[key], r = el('article', null, 'row'), info = el('div', null, 'grow');
    info.append(
      el('h3', label + ' · ' + ({ running: '在线', stopped: '离线', unknown: '未知' }[s.state])),
      el(
        'p',
        key === 'alma' ? '收信 ' + time(s.lastMessageAt) : '运行 ' + time(s.lastRunAt) +
          (s.lastOk === null ? '' : s.lastOk ? ' · 成功' : ' · 失败'),
      ),
    );
    r.append(info);
    if (s.state === 'stopped') r.append(btn('重启', () => action({ action: 'restart', service: key })));
    services.append(r);
  }
}
function commentsPage(rows) {
  heading('评论');
  tools.append(btn('拉取评论', () => action({ action: 'pull' })));
  const [toggle, input] = check('自动回复', view.commentsAutoReply, async (n) => {
    const enabled = n.checked;
    n.disabled = true;
    try {
      if (enabled && !await ask('开启自动回复？', '开启')) {
        n.checked = false;
        return;
      }
      await api('auto-reply', { enabled, confirmed: enabled });
      view.commentsAutoReply = enabled;
      say(enabled ? '已开启' : '已关闭');
    } catch (e) {
      n.checked = !enabled;
      say(shortError(e.message));
    } finally {
      n.disabled = false;
    }
  });
  input.setAttribute('role', 'switch');
  content.append(toggle);
  const pending = rows.pending.length ? section('待回复') : null;
  const append = (r, parent, done) => {
    const a = el('article', null, 'card'),
      data = { platform: r.platform, post: String(r.postId), comment: String(r.commentId) };
    a.append(
      el(
        'small',
        `${names[r.platform]} · ${r.postTitle || '未命名作品'} · ${time(r.commentAt || r.at)}`,
      ),
      el('h3', r.author || '未署名'),
      el('blockquote', r.text),
    );
    if (done) a.append(el('p', r.reply ? '已回复：' + r.reply : '已回复'));
    else {
      const edit = el('textarea');
      edit.value = r.reply || '';
      const send = btn('发送', async () => {
        if (!edit.value.trim()) throw Error('回复为空');
        await action({ ...data, action: 'reply', text: edit.value, confirmed: true });
      }, 'primary');
      send.disabled = view.summary.pausedAll ||
        !view.accounts.find((a) => a.platform === r.platform)?.available;
      a.append(
        field('回复', edit),
        bar(send, btn('不回', () => action({ ...data, action: 'skip' }))),
      );
    }
    parent.append(a);
  };
  for (const r of rows.pending) append(r, pending, false);
  const done = el('details');
  done.append(el('summary', `已回复（${rows.replied.length}）`));
  content.append(done);
  for (const r of rows.replied) append(r, done, true);
}
const pickers = new Map();
window.__autopubPicked = (id, path) => {
  const fn = pickers.get(id);
  if (fn) {
    pickers.delete(id);
    fn(path);
  }
};
// WebKit may stall on an expired Range without emitting an error. Refresh
// on seek/buffering too, but never let an old selection replace a new one.
function videoSource(video, path, current) {
  let requested, signing = false;
  const failed = () => { if (current()) say('无法播放'); };
  async function load(renew) {
    if (signing || !current()) return;
    signing = true;
    requested = Date.now();
    try {
      const { url } = await api('resource-url', { path });
      if (!current()) return;
      const time = renew ? video.currentTime : 0, resume = renew && !video.paused;
      video.onloadedmetadata = () => {
        video.onloadedmetadata = null;
        if (!current()) return;
        if (time) video.currentTime = time;
        if (resume) video.play().catch(e => { if (e.name !== 'AbortError') failed(); });
      };
      video.src = url;
    } catch {
      failed();
    } finally {
      signing = false;
    }
  }
  const expired = () => Date.now() - requested >= 45000;
  video.onseeking = video.onwaiting = video.onstalled = () => { if (expired()) load(true); };
  video.onerror = () => expired() ? load(true) : failed();
  load(false);
}
function newPage() {
  heading('新建发布');
  tools.append(btn('返回', () => go('publish')));
  const sheet = el('div', null, 'sheet');
  content.append(sheet);
  const assets = {}, choose = {}, editors = new Map();
  selection = assets;
  const files = section('素材', sheet);
  const preview = el('video');
  preview.controls = true;
  preview.hidden = true;
  preview.preload = 'metadata';
  for (
    const [kind, label] of [['video', '视频'], ['image', '封面'], ['card', '制作卡']]
  ) {
    const row = bar(el('strong', label));
    row.classList.add('file');
    const box = el('input');
    box.setAttribute('aria-label', label + '绝对路径');
    box.placeholder = kind === 'video' ? '绝对路径' : '可选';
    row.append(box);
    const shell = window.webkit?.messageHandlers?.autopub;
    const select = async (file) => {
      delete assets[kind];
      if (kind === 'video') {
        preview.removeAttribute('src');
        preview.hidden = true;
      }
      const a = await api('select', { kind, path: file || null });
      if (assets !== selection) {
        releaseSelection({ [kind]: a.id });
        return;
      }
      assets[kind] = a.id;
      box.value = file || '';
      if (kind === 'video' && a.url) {
        preview.hidden = false;
        videoSource(preview, a.url, () => selection === assets && assets.video === a.id);
      }
    };
    choose[kind] = select;
    box.oninput = () => {
      delete assets[kind];
    };
    box.onchange = () => select(box.value.trim()).catch((e) => say(shortError(e.message, '选择失败')));
    if (shell) {
      box.readOnly = true;
      row.append(btn('选择', () => {
        const id = crypto.randomUUID();
        pickers.set(id, (p) => {
          if (p !== null) select(p).catch((e) => say(shortError(e.message, '选择失败')));
        });
        shell.postMessage({ cmd: 'pickFile', kind, id });
      }));
    }
    files.append(row);
  }
  if (view.demo) {
    files.append(btn('载入示例', async () => {
      for (const [k, p] of Object.entries(view.sample)) await choose[k](p);
    }));
  }
  files.append(preview);
  const platforms = section('平台文案', sheet), checks = el('div', null, 'checks');
  platforms.append(checks);
  const visibility = el('select');
  for (const [v, l] of [['public', '公开'], ['private', '仅自己']]) {
    const o = el('option', l);
    o.value = v;
    visibility.append(o);
  }
  const copies = () =>
    [...editors.values()].filter((e) => e.check.checked).map((e) => ({
      platform: e.platform,
      title: e.title.value,
      desc: e.desc.value,
      tags: e.tags.value.trim().split(/[\s，,]+/).filter(Boolean),
      platformExtra: e.shortTitle?.value ? { shortTitle: e.shortTitle.value } : {},
      visibility: visibility.value,
    }));
  let lintTimer, version = 0;
  const hints = el('p', null, 'issue');
  function lint() {
    const seq = ++version;
    clearTimeout(lintTimer);
    lintTimer = setTimeout(async () => {
      try {
        const l = await api('lint', { targets: copies().map((t) => ({ ...t, aiDeclared: true })) });
        if (seq === version) {
          const issues = [...l.issues, ...(l.warnings || [])];
          hints.textContent = [...new Set(issues.map(i => [names[i.platform], lintStatus(i)].filter(Boolean).join(' · ')))].join('\n');
        }
      } catch (e) {
        say(shortError(e.message, '校验失败'));
      }
    }, 300);
  }
  const draft = btn('AI 起草', async () => {
    if (!assets.card) throw Error('未选制作卡');
    const d = await task('draft', { card: assets.card, platforms: copies().map((t) => t.platform) });
    for (const c of d.targets) {
      const e = editors.get(c.platform);
      if (!e) continue;
      e.title.value = c.title;
      e.desc.value = c.desc;
      e.tags.value = c.tags.join(' ');
      if (e.shortTitle) e.shortTitle.value = c.platformExtra?.shortTitle || '';
      e.count();
    }
    lint();
    say(d.lint.ok ? '已起草' : '文案待修改');
  });
  platforms.append(draft);
  for (const a of view.accounts) {
    const pane = el('article', null, 'editor'),
      title = el('input'),
      desc = el('textarea'),
      tags = el('input'),
      counter = el('small');
    function count() {
      counter.textContent = `标题 ${title.value.length} 字 · 简介 ${desc.value.length} 字 · 话题 ${
        tags.value.trim().split(/[\s，,]+/).filter(Boolean).length
      } 个`;
    }
    const [label, c] = check(a.name + ' · ' + stateLabel(a.status), a.available, (i) => {
      pane.hidden = !i.checked;
      lint();
    });
    c.disabled = !a.available;
    checks.append(label);
    if (!a.available) checks.append(btn('登录', () => external(a.url)));
    pane.hidden = !c.checked;
    for (const input of [title, desc, tags]) {
      input.oninput = () => {
        count();
        lint();
      };
    }
    count();
    pane.append(
      el('h3', a.name),
      field('标题', title),
      field('简介', desc),
      field('话题', tags),
      counter,
    );
    let shortTitle;
    if (a.platform === 'tencent') {
      shortTitle = el('input');
      shortTitle.placeholder = '可选';
      shortTitle.oninput = lint;
      pane.append(field('短标题', shortTitle));
    }
    platforms.append(pane);
    editors.set(a.platform, { platform: a.platform, title, desc, tags, shortTitle, check: c, count });
  }
  platforms.append(hints);
  const settings = section('发布设置', sheet),
    [declare, dc] = check('声明 AI 生成', true);
  dc.disabled = true;
  settings.append(declare, field('可见范围', visibility));
  visibility.onchange = lint;
  const mode = el('select');
  for (const [v, l] of [['scheduled', '定时'], ['now', '立即']]) {
    const o = el('option', l);
    o.value = v;
    mode.append(o);
  }
  const at = el('input');
  at.type = 'datetime-local';
  at.value = view.defaultAt.replace(' ', 'T');
  mode.onchange = () => at.hidden = mode.value === 'now';
  settings.append(field('北京时间', bar(mode, at)));
  sheet.append(btn('预填检查', async () => {
    const video = assets.video;
    if (!video) throw Error('未选视频');
    const targets = copies().map((t) => ({
      ...t,
      scheduleAt: mode.value === 'now' ? null : at.value.replace('T', ' '),
    }));
    if (!targets.length) throw Error('未选平台');
    if (mode.value !== 'now' && !(Date.parse(at.value + ':00+08:00') > Date.now())) {
      throw Error('定时无效');
    }
    const g = generation;
    sheet.inert = true;
    try {
      const result = await task('preflight', { video, cover: assets.image, aiDeclared: true, targets });
      if (g === generation) reviewPage(result);
    } finally {
      sheet.inert = false;
    }
  }, 'primary'));
}
function reviewPage(review) {
  releaseSelection();
  pickers.clear();
  page = 'review';
  heading('核对预填');
  tools.append(btn('返回', () => go('publish')));
  const images = [];
  for (const t of review.targets) {
    const s = section(`${names[t.platform]} · ${t.nickname || '未配置昵称'}`);
    s.append(
      el('h3', t.title),
      el('p', t.desc),
      el('p', t.tags.join(' · ')),
      el(
        'small',
        `${time(t.scheduleAt, '立即')} · ${
          t.visibility === 'public' ? '公开' : '仅自己'
        } · 已声明 AI 生成`,
      ),
    );
    const shots = el('div', null, 'shots');
    for (const url of t.shots) {
      const img = el('img');
      img.alt = names[t.platform] + '预填截图';
      images.push(img);
      mediaSource(img, url);
      shots.append(img);
    }
    s.append(shots);
  }
  const label = review.targets.some((t) => t.scheduleAt) ? '确认排期' : '确认发布';
  const confirmButton = btn(label, async () => {
    if (!images.every((i) => i.complete && i.naturalWidth)) throw Error('截图未加载');
    await task('confirm', { proof: review.proof, confirmed: true });
    if (page === 'review') await go('publish');
  }, 'primary');
  confirmButton.disabled = view.summary.pausedAll;
  content.append(confirmButton);
  say(view.summary.pausedAll ? '已暂停' : '已预填');
}
for (const n of document.querySelectorAll('nav button')) {
  n.onclick = () => go(n.id).catch((e) => say(shortError(e.message, '加载失败')));
}
if ($('#pause')) {
  $('#pause').onchange = async (e) => {
    const i = e.target, paused = i.checked;
    i.disabled = true;
    try {
      const result = await api('pause-all', { paused });
      view.summary.pausedAll = paused;
      if (!['new', 'review'].includes(page)) await go(page).catch(() => {});
      else if (page === 'review') content.querySelector('.primary').disabled = paused;
      say(paused ? result.inFlight ? '已暂停·收尾中' : '已暂停' : '已恢复');
    } catch (e) {
      i.checked = !paused;
      say(shortError(e.message));
    } finally {
      i.disabled = false;
    }
  };
}
if ($('#pause')) go('publish').catch((e) => say(shortError(e.message, '加载失败')));
