const task = await taskSpace(SPACE_NAME);
const page = (await task.pages())[0];
const base = 'https://channels.weixin.qq.com/platform';
const listUrl = `${base}/post/list`;
const shots = [];
const deadline = Date.now() + 13 * 60000;
let attempted = false;
let uploaded = false;
let filled;
let draftLeft = null;
let baseline;
const beijing = ms => new Date(ms + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
let schedule, tags, desc, shortTitle, accountPage;

async function capture(name) {
  // Ego 2.2 returns the path rather than the bytes expected by prelude.shot.
  if (P.shotDir) shots.push(await (accountPage ?? page).screenshot({ path: __path.join(P.shotDir, `tencent-publish-${name}.png`) }));
}
async function guard() {
  const reason = await (accountPage ?? page).evaluate(() => {
    const d = document.querySelector('wujie-app')?.shadowRoot;
    if (/login|qrconnect/i.test(location.pathname) || document.querySelector('iframe[src*="qrconnect"]') || /扫码登录|登录已过期/.test(document.body.innerText)) return '视频号需要登录';
    if ([document, d].some(root => root?.querySelector('iframe[src*="captcha" i],iframe[src*="verify" i]')?.offsetWidth)) return '需要人工验证';
    const prompts = [document, d].flatMap(root => [...(root?.querySelectorAll('.weui-desktop-dialog__wrp,[role=dialog],.login,.login-wrap,.weui-desktop-toast,.verify-wrap,.captcha') || [])])
      .filter(e => e.offsetWidth).map(e => e.innerText).join('\n');
    return prompts.match(/扫码登录|重新登录|登录失效|实名(?:核验|验证|认证)|验证码|短信验证|安全验证|身份验证|滑块|扫码验证|人机验证|微信扫码/)?.[0];
  });
  if (reason) throw Object.assign(new Error(reason), { reason });
}
async function wait(label, fn, timeout = 20000, interval = 350) {
  const until = Math.min(deadline, Date.now() + timeout);
  while (Date.now() < until) {
    await guard();
    const value = await fn();
    if (value) return value;
    await sleep(Math.min(interval, Math.max(0, until - Date.now())));
  }
  throw new Error(`等待超时: ${label}`);
}
async function navigate(url) {
  await guard();
  await gotoSafe(page, url);
  await guard();
}
async function drafts() {
  return wait('草稿箱加载', () => page.evaluate(title => {
    const d = document.querySelector('wujie-app')?.shadowRoot;
    const list = d?.querySelector('.draft-list-wrapper');
    const count = d?.querySelector('body')?.innerText.match(/草稿箱\s*\((\d+)\)/)?.[1];
    if (!list || !count) return null;
    const rows = [...list.querySelectorAll('.post-feed-item')];
    if (+count && !rows.length) return null;
    const matches = rows.filter(row => row.querySelector('.post-title')?.textContent.trim().split('\n')[0] === title);
    return { count: +count, matches: matches.length, loaded: rows.length };
  }, P.title));
}
async function abandon() {
  await guard();
  await page.evaluate(() => {
    const menu = [...document.querySelectorAll('a.finder-ui-desktop-menu__link')].find(a => a.textContent.trim() === '草稿箱');
    if (!menu) throw new Error('未找到草稿箱入口');
    menu.click();
  });
  let discarded = false;
  await wait('退出编辑器', async () => {
    const action = await page.evaluate(canDiscard => {
      const d = document.querySelector('wujie-app')?.shadowRoot;
      if (d?.querySelector('.draft-list-wrapper')) return 'left';
      if (canDiscard) {
        const buttons = [document, d].flatMap(root => [...(root?.querySelectorAll('.weui-desktop-dialog__ft button') || [])])
          .filter(e => e.offsetWidth && e.innerText.trim() === '不保存');
        if (buttons.length === 1) { buttons[0].click(); return 'discard'; }
      }
    }, !discarded);
    if (action === 'discard') discarded = true;
    return action === 'left';
  });
  let after = await drafts();
  // Delete only a unique, newly appeared test entry. Never delete on an incomplete baseline.
  if (filled?.title === P.title && after.matches === 1 && after.count === baseline.count + 1 && !baseline.matches && baseline.loaded === baseline.count && /^autopub-dryrun-\d+$/.test(P.title)) {
    draftLeft = true;
    await guard();
    await page.evaluate(title => {
      const d = document.querySelector('wujie-app').shadowRoot;
      const rows = [...d.querySelectorAll('.draft-list-wrapper .post-feed-item')].filter(row => row.querySelector('.post-title')?.textContent.trim().split('\n')[0] === title);
      const remove = rows.length === 1 && [...rows[0].querySelectorAll('.opr .tag-inner')].find(e => e.offsetWidth && e.innerText.trim() === '删除');
      if (!remove) throw new Error('无法唯一确认本次草稿的删除入口');
      remove.click();
    }, P.title);
    await wait('确认删除本次草稿', () => page.evaluate(() => {
      const d = document.querySelector('wujie-app').shadowRoot;
      const dialogs = [...d.querySelectorAll('.weui-desktop-dialog')].filter(e => e.offsetWidth && /删除.*草稿/.test(e.innerText));
      const btn = dialogs.length === 1 && [...dialogs[0].querySelectorAll('.weui-desktop-dialog__ft button')].find(e => e.innerText.trim() === '删除');
      if (btn) { btn.click(); return true; }
    }));
    after = await wait('草稿删除回读', async () => { const state = await drafts(); return !state.matches && state; });
  }
  await capture('drafts-after');
  if (after.matches || after.count !== baseline.count) throw new Error('草稿箱发生变化，不能确认已放弃本次草稿');
  draftLeft = false;
}
async function verifyAccount(home) {
  if (!isLive()) return;
  const nickname = await wait('首页账号昵称', () => home.evaluate(() =>
    document.querySelector('wujie-app')?.shadowRoot?.querySelector('.user-nickname')?.innerText.trim()));
  checkNickname(nickname);
}
async function openEditor() {
  await navigate(base);
  await verifyAccount(page);
  await wait('首页发表视频入口', () => page.evaluate(() => {
    const d = document.querySelector('wujie-app')?.shadowRoot;
    const entry = [...(d?.querySelectorAll('button.weui-desktop-btn') || [])].find(b => b.offsetWidth && b.innerText.trim() === '发表视频');
    if (entry && d.querySelector('.user-nickname')?.innerText.trim()) { entry.click(); return true; }
  }), 30000);
  await wait('视频上传控件', () => page.evaluate(() => {
    const d = document.querySelector('wujie-app')?.shadowRoot;
    return location.pathname === '/platform/post/create' && !!d?.querySelector('input[type=file][accept*="video"]') && !!d.querySelector('.input-editor');
  }), 30000);
}
async function upload() {
  const end = Date.now() + 600000;
  uploaded = true;
  await page.setInputFiles('input[type=file][accept*="video"]', [P.video]);
  await wait('视频上传完成（最长 10 分钟）', () => page.evaluate(() => {
    const d = document.querySelector('wujie-app')?.shadowRoot;
    const error = d?.querySelector('.status-msg.error');
    if (error?.offsetWidth) throw new Error(`上传失败: ${error.innerText}`);
    const btn = [...(d?.querySelectorAll('button') || [])].find(b => b.offsetWidth && b.innerText.trim() === '发表');
    if (btn && !btn.closest('.form-btns')) throw new Error('发表表单结构已变更');
    return !!btn && !btn.disabled && !/disabled/.test(btn.className);
  }), end - Date.now(), 1200);
}
async function fillEditor() {
  await guard();
  await page.evaluate(() => {
    const d = document.querySelector('wujie-app').shadowRoot;
    const editor = d.querySelector('.input-editor');
    if (editor.innerText.trim()) throw new Error('编辑器已有内容，拒绝覆盖');
    editor.scrollIntoView({ block: 'center' });
    editor.focus();
    if (d.activeElement !== editor) throw new Error('无法确认视频描述输入焦点');
  });
  await page.keyboard.insertText(P.title);
  if (desc) { await page.keyboard.press('Enter'); await page.keyboard.insertText(desc); }
  if (tags.length) await page.keyboard.press('Enter');
  for (const tag of tags) {
    await page.keyboard.insertText(`#${tag}`);
    await page.keyboard.press('Space');
  }
  await guard();
  await page.evaluate(() => {
    const d = document.querySelector('wujie-app').shadowRoot;
    const input = d.querySelector('input[placeholder*="短标题"]');
    if (!input || input.value) throw new Error('短标题字段不可用或非空');
    input.focus();
    if (d.activeElement !== input) throw new Error('无法确认短标题输入焦点');
  });
  await page.keyboard.insertText(shortTitle);
  await page.evaluate(() => document.querySelector('wujie-app').shadowRoot.querySelector('input[placeholder*="短标题"]').blur());
}
function verticalImage(editing) {
  const d = document.querySelector('wujie-app').shadowRoot;
  const wrap = d.querySelector(editing ? '.single-cover-uploader-wrap .finish-wrap' : '.vertical-cover-wrap .vertical-img-wrap');
  if (!wrap) return '';
  const img = wrap.querySelector('img') || wrap;
  if (img.currentSrc || img.src) return img.currentSrc || img.src;
  const bg = wrap.querySelector('[style*="background"]') || wrap;
  return bg.style.backgroundImage?.match(/url\(["']?([^"')]+)/)?.[1] || '';
}
let savedCover;
async function cover() {
  if (!P.cover) return;
  const original = await wait('竖封面缩略图', () => page.evaluate(verticalImage, false));
  await guard();
  await page.evaluate(() => {
    const e = document.querySelector('wujie-app').shadowRoot.querySelector('.vertical-cover-wrap');
    if (!e || !/3:4|个人主页卡片/.test(e.innerText)) throw new Error('未找到 3:4 竖版封面入口');
    e.click();
  });
  const selector = '.single-cover-uploader-wrap input[type=file]';
  await wait('封面编辑器', () => page.evaluate(sel => !!document.querySelector('wujie-app').shadowRoot.querySelector(sel), selector));
  const before = await page.evaluate(verticalImage, true);
  await page.setInputFiles(selector, [P.cover]);
  let cropped = false, previous, readySince;
  await wait('封面上传和裁剪', async () => {
    const src = await page.evaluate(verticalImage, true);
    // The uploader thumbnail can change before the cropper has even mounted.
    // Require a stable, idle preview after upload/crop before saving the outer dialog.
    if (src !== previous) readySince = undefined;
    previous = src;
    const stable = readySince != null && Date.now() - readySince >= 2000;
    const stage = await page.evaluate(({ cropped, changed, stable }) => {
      const d = document.querySelector('wujie-app').shadowRoot;
      const dialogs = [...d.querySelectorAll('.weui-desktop-dialog')].filter(e => e.offsetWidth);
      const crop = dialogs.find(e => /裁剪封面/.test(e.innerText));
      const dialog = crop || dialogs.find(e => /编辑个人主页卡片|编辑封面/.test(e.innerText));
      if (!dialog || (crop && cropped) || /上传中|处理中/.test(dialog.innerText)) return;
      if (/上传失败/.test(dialog.innerText)) throw new Error('封面上传失败');
      if (!crop && (dialogs.length !== 1 || (!cropped && !changed) || dialog.querySelector('.uploading-wrap')?.offsetWidth)) return;
      const buttons = [...dialog.querySelectorAll('.weui-desktop-dialog__ft button')].filter(b => b.offsetWidth &&
        b.closest('.weui-desktop-dialog') === dialog && /^(确认|确定)$/.test(b.innerText.trim()) && !b.disabled && !/disabled/.test(b.className));
      if (buttons.length !== 1) return;
      if (!crop && !stable) return 'ready';
      buttons[0].click();
      return crop ? 'crop' : 'saved';
    }, { cropped, changed: !!src && src !== before, stable });
    if (stage === 'ready') readySince ??= Date.now();
    else readySince = undefined;
    if (stage === 'crop') cropped = true;
    return stage === 'saved';
  }, 30000);
  await wait('关闭封面弹窗', () => page.evaluate(() => ![...document.querySelector('wujie-app').shadowRoot.querySelectorAll('.weui-desktop-dialog')].some(e => e.offsetWidth)));
  savedCover = await wait('自定义竖封面回读', async () => {
    const src = await page.evaluate(verticalImage, false);
    return src !== original && src;
  });
  await capture('cover');
}
async function declaration() {
  if (!P.aiDeclared) return;
  await guard();
  const available = await page.evaluate(() => {
    const d = document.querySelector('wujie-app').shadowRoot;
    const select = d.querySelector('.mark-tag-select .select-display');
    if (!select) return false;
    if (!select.innerText.includes('含AI生成内容')) select.click();
    return true;
  });
  if (!available) return;
  await wait('视频标注', () => page.evaluate(() => {
    const d = document.querySelector('wujie-app').shadowRoot;
    const select = d.querySelector('.mark-tag-select .select-display');
    if (select.innerText.includes('含AI生成内容')) return true;
    const options = [...d.querySelectorAll('.mark-tag-option .option-main')].filter(e => e.offsetWidth);
    if (!options.length) return false;
    const option = options.find(e => e.innerText.trim() === '含AI生成内容');
    (option || select).click();
    return true;
  }));
}
async function visibility() {
  await guard();
  const choice = { private: '仅自己可见', public: '公开', friends: '朋友可见' }[P.visibility || 'public'];
  if (!choice) throw new Error('不支持的可见范围');
  await page.evaluate(choice => {
    const d = document.querySelector('wujie-app').shadowRoot;
    const group = [...d.querySelectorAll('.form-item')].find(e => e.offsetWidth && /可见范围|谁可以看|可见权限/.test(e.querySelector('.label')?.innerText));
    if (!group) return; // The current creator form has no privacy control; see readForm.
    const label = [...group.querySelectorAll('label')].find(e => e.innerText.trim() === choice);
    if (!label) throw new Error('未找到指定可见范围');
    label.click();
  }, choice);
}

// Browser context: read the position and, only on the gated submit path, click in the same turn.
function positionState(mode) {
  const d = document.querySelector('wujie-app').shadowRoot;
  const display = d.querySelector('.post-position-wrap .position-display');
  if (!display?.offsetWidth) return null;
  const wrap = display.querySelector('.position-display-wrap');
  const text = display.innerText.trim();
  if (mode === 'wait') return wrap && text;
  const placeholder = !wrap && display.querySelector('.placeholder')?.innerText.trim() === '暂无可用位置' &&
    /^暂无可用位置(?:\s*重新定位)?$/.test(text);
  if (mode === 'fallback') return placeholder;
  const value = placeholder ? '' : text;
  if (mode === 'read') return value;
  if (mode !== 'submit' || !['', '不显示位置'].includes(value)) return null;
  const matches = [...d.querySelectorAll('.form-btns button')].filter(e => e.offsetWidth && e.innerText.trim() === '发表' && !e.disabled && !/disabled/.test(e.className));
  if (matches.length !== 1) return null;
  matches[0].click();
  return true;
}

async function setLocation() {
  // The empty form initially says 暂无可用位置, then silently fills a city by IP.
  let value;
  try {
    value = await wait('位置控件加载', () => page.evaluate(positionState, 'wait'), 8000);
  } catch (e) {
    if (e.message !== '等待超时: 位置控件加载') throw e;
    await guard();
    if (await page.evaluate(positionState, 'fallback')) return;
    throw e;
  }
  if (value === '不显示位置') return;
  await page.evaluate(() => document.querySelector('wujie-app').shadowRoot.querySelector('.post-position-wrap .position-display-wrap').click());
  await wait('不显示位置选项', () => page.evaluate(() => {
    const root = document.querySelector('wujie-app').shadowRoot;
    const choices = [...root.querySelectorAll('.post-position-wrap .location-filter-wrap .option-item')]
      .filter(n => n.offsetWidth && n.innerText.trim() === '不显示位置');
    if (choices.length !== 1) return false;
    choices[0].click();
    return true;
  }));
  await wait('位置选择生效', () => page.evaluate(() => {
    const root = document.querySelector('wujie-app').shadowRoot;
    const display = root.querySelector('.post-position-wrap .position-display');
    return display?.offsetWidth && ['', '不显示位置'].includes(display.innerText.trim());
  }));
}

// This function must execute in the picker's timezone, not that of the CLI process.
function checkPickerTime(epoch) {
  const t = new Date(epoch);
  const wall = d => [d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()];
  if (new Date(...wall(t)).getTime() !== epoch || [-3600000, 3600000].some(delta =>
    wall(new Date(epoch + delta)).join() === wall(t).join())) {
    throw new Error('该北京时间落在浏览器时区夏令时回拨的重复小时，请改时间或在定时前不足 2 小时 20 分钟时再预填');
  }
}
async function setSchedule() {
  if (schedule === null) return;
  await guard();
  await page.evaluate(() => {
    const d = document.querySelector('wujie-app').shadowRoot;
    const radio = [...d.querySelectorAll('.post-time-wrap label')].find(e => e.innerText.trim() === '定时');
    if (!radio) throw new Error('未找到定时开关');
    radio.click();
  });
  // The picker uses the browser zone (not necessarily Beijing). Its selected prop is epoch ms.
  const target = await wait('日期选择器', () => page.evaluate(epoch => {
    const d = document.querySelector('wujie-app').shadowRoot;
    const picker = d.querySelector('.weui-desktop-picker__date-time')?.__vue__?.$props;
    const input = d.querySelector('input[placeholder="请选择发表时间"]');
    if (!picker || !input) return null;
    if (epoch < picker.minTime || epoch > picker.maxTime) throw new Error(`定时超出页面范围: ${picker.minTime}..${picker.maxTime}`);
    const t = new Date(epoch);
    const pad = n => String(n).padStart(2, '0');
    input.scrollIntoView({ block: 'center' });
    input.focus();
    return { month: t.getFullYear() * 12 + t.getMonth() + 1, day: t.getDate(), hour: pad(t.getHours()), minute: pad(t.getMinutes()) };
  }, schedule));
  let previous;
  for (let moves = 0; moves < 13; moves++) {
    const month = await wait('日历翻页', () => page.evaluate(({ target, previous }) => {
      const d = document.querySelector('wujie-app').shadowRoot.querySelector('.post-time-wrap');
      const labels = [...d.querySelectorAll('.weui-desktop-picker__panel__label')].filter(e => e.offsetWidth).map(e => e.innerText.trim());
      const year = parseInt(labels.find(s => s.endsWith('年')), 10);
      const month = year * 12 + parseInt(labels.find(s => s.endsWith('月')), 10);
      if (!month || previous === month) return null;
      if (month !== target.month) {
        const next = d.querySelector(`.weui-desktop-btn__icon__${month < target.month ? 'right' : 'left'}`);
        if (!next?.offsetWidth || next.disabled) throw new Error('所选月份不可达');
        next.click();
      } else {
        const date = [...d.querySelectorAll('table.weui-desktop-picker__table a')].find(e =>
          e.offsetWidth && !/disabled|faded/.test(e.className) && Number(e.innerText) === target.day);
        if (!date) throw new Error('所选日期不可用');
        date.click();
      }
      return month;
    }, { target, previous }), 4000);
    if (month === target.month) break;
    previous = month;
    if (moves === 12) throw new Error('翻页超限');
  }
  await page.evaluate(() => {
    const i = document.querySelector('wujie-app').shadowRoot.querySelector('input[placeholder="请选择时间"]');
    i.focus();
    i.click();
  });
  for (const unit of ['hour', 'minute']) {
    await wait(`选择 ${unit}`, () => page.evaluate(({ unit, value }) => {
      const d = document.querySelector('wujie-app').shadowRoot;
      const li = [...d.querySelectorAll(`.weui-desktop-picker__time__${unit} li`)].find(e => e.offsetWidth && e.innerText.trim() === value);
      if (!li) return false;
      if (/disabled/.test(li.className)) throw new Error(`时间不可选: ${unit} ${value}`);
      li.click();
      return true;
    }, { unit, value: target[unit] }), 4000);
  }
  // Blur alone leaves the previous selected epoch in Vue. Commit via a verified, non-actionable label.
  const point = await page.evaluate(() => {
    const d = document.querySelector('wujie-app').shadowRoot;
    const e = d.querySelector('.post-time-wrap .label');
    e.scrollIntoView({ block: 'center' });
    const r = e.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (d.elementFromPoint(x, y)?.innerText.trim() !== '定时发表') throw new Error('无法安全收起时间选择器');
    return { x, y };
  });
  await page.mouse.click(point.x, point.y, { label: '收起定时选择器' });
  await wait('提交定时到分钟', () => page.evaluate(() => {
    const d = document.querySelector('wujie-app').shadowRoot;
    return !d.querySelector('input[placeholder="请选择时间"]')?.offsetWidth;
  }), 4000);
}
async function readForm() {
  await guard();
  const actual = await page.evaluate(() => {
    const d = document.querySelector('wujie-app').shadowRoot;
    const editor = d.querySelector('.input-editor');
    const lines = editor.innerText.trim().split('\n');
    const title = lines.shift();
    const topics = [...editor.querySelectorAll('.topic')].map(t => t.innerText.trim());
    if (topics.length && lines.at(-1)?.trim() === topics.join(' ')) lines.pop();
    const time = d.querySelector('.post-time-wrap input[type=radio]:checked')?.closest('label').innerText.trim();
    if (!['定时', '不定时'].includes(time)) throw new Error('无法读取定时状态');
    let epoch = null;
    if (time === '定时') {
      epoch = d.querySelector('.weui-desktop-picker__date-time').__vue__.$props.selected;
      const shown = d.querySelector('input[placeholder="请选择发表时间"]').value;
      const t = new Date(epoch);
      const pad = n => String(n).padStart(2, '0');
      const local = `${t.getFullYear()}-${pad(t.getMonth()+1)}-${pad(t.getDate())} ${pad(t.getHours())}:${pad(t.getMinutes())}`;
      if (local !== shown) throw new Error(`定时未生效: 页面 ${shown}, 选择器 ${local}`);
    }
    const group = [...d.querySelectorAll('.form-item')].find(e => e.offsetWidth && /可见范围|谁可以看|可见权限/.test(e.querySelector('.label')?.innerText));
    const selected = group?.querySelector('input:checked')?.closest('label')?.innerText.trim();
    const visibility = group ? { '仅自己可见': 'private', '公开': 'public', '朋友可见': 'friends' }[selected] : 'public';
    if (!visibility) throw new Error('无法读取可见范围');
    const error = [...d.querySelectorAll('.weui-desktop-form__tips_error,.status-msg.error,.error-msg')].find(e => e.offsetWidth && e.innerText.trim());
    if (error) throw new Error(error.innerText.trim());
    return { title, desc: lines.join('\n').trim(), tags: topics.map(t => t.slice(1)), epoch, visibility,
      aiDeclared: d.querySelector('.mark-tag-select .select-display')?.innerText.trim() === '含AI生成内容',
      shortTitle: d.querySelector('input[placeholder*="短标题"]').value };
  });
  const { epoch, ...fields } = actual;
  filled = { ...fields, location: await page.evaluate(positionState, 'read'), scheduleAt: epoch === null ? null : beijing(epoch) };
  if (P.cover) {
    if (!savedCover || await page.evaluate(verticalImage, false) !== savedCover) throw new Error('自定义竖封面回读不一致');
    filled.cover = 'custom';
  }
  if (!['', '不显示位置'].includes(filled.location)) throw new Error('位置未清空，禁止发表');
  if (filled.scheduleAt !== (P.scheduleAt ?? null)) throw new Error(`定时不一致: ${filled.scheduleAt} != ${P.scheduleAt}`);
  if (filled.title !== P.title || filled.desc !== desc || JSON.stringify(filled.tags) !== JSON.stringify(tags) || filled.shortTitle !== shortTitle) throw new Error('标题、简介、话题或短标题回读不一致');
  if (isLive() && P.aiDeclared && !filled.aiDeclared) throw new Error('未能确认 AI 声明，禁止发表');
  if (isLive() && filled.visibility !== (P.visibility || 'public')) throw new Error('平台不支持所选可见范围，禁止自动公开');
}
async function postList() {
  return wait('视频管理页回读', () => page.evaluate(title => {
    const d = document.querySelector('wujie-app')?.shadowRoot;
    const total = d?.querySelector('.post-list-header')?.innerText.match(/视频\s*\((\d+)\)/)?.[1];
    const rows = [...(d?.querySelectorAll('.post-feed-item') || [])];
    if (!total || (+total && !rows.length)) return null;
    return rows.map(row => {
      const p = row.__vue__?.$props.post;
      if (!p?.objectId || !p.createTime) throw new Error('作品身份无法验证');
      return { id: p.objectId, matches: p.desc?.description?.trim().split('\n')[0] === title,
        created: p.createTime * 1000, publish: p.effectiveTime * 1000,
        status: row.querySelector('.effective-time,.post-time,.unposted-info')?.innerText.trim() };
    });
  }, P.title));
}
async function submit(before) {
  await guard();
  assertLiveAllowed();
  if (!isLive()) throw new Error('拒绝非 live 发表');
  // The editor has only an avatar. Reopen the home view in this task, never a user's tab.
  accountPage = await task.newPage();
  try {
    await gotoSafe(accountPage, base);
    await verifyAccount(accountPage);
  } finally {
    try { await accountPage.close(); } catch { /* task.finish also closes owned pages */ }
    accountPage = null;
  }
  await readForm();
  assertLiveAllowed();
  const clickedAt = Date.now();
  if (P.notAfter && clickedAt > P.notAfter) throw new Error('定时迟到超过 30 分钟，未点击发布');
  attempted = true;
  if (await page.evaluate(positionState, 'submit') !== true) {
    attempted = false;
    throw new Error('位置未清空或发表按钮不唯一，未点击发表');
  }
  await wait('发表后跳转或成功提示', () => page.evaluate(() => {
    const d = document.querySelector('wujie-app')?.shadowRoot;
    return ['/platform/post/list', '/platform'].includes(location.pathname) || /发表成功|已提交审核/.test(d?.querySelector('.weui-desktop-toast')?.innerText || '');
  }), 30000);
  for (let i = 0; i < 3; i++) {
    if (i || new URL(await page.url()).pathname !== '/platform/post/list') await navigate(listUrl);
    const matches = (await postList()).filter(p => p.matches && p.status && !before.some(old => old.id === p.id)
      && p.created >= clickedAt - 120000 && (!schedule || beijing(p.publish) === P.scheduleAt));
    if (matches.length === 1) {
      await capture('submitted');
      return { ok: true, status: 'submitted', filled, draftLeft: false, evidence: { url: listUrl, message: matches[0].status, id: matches[0].id }, shots };
    }
    await sleep(1500);
  }
  throw new Error('内容管理未确认唯一新作品，不重发');
}
async function run() {
  assertLiveAllowed();
  requireNickname();
  if (P.aiDeclared !== true) throw new Error('必须声明 AI 生成');
  schedule = P.scheduleAt == null ? null : Date.parse(P.scheduleAt.replace(' ', 'T') + ':00+08:00');
  tags = (P.tags || []).map(t => t.replace(/^#/, '').trim());
  desc = (P.desc || '').trim();
  shortTitle = P.platformExtra?.shortTitle; // derived and length-checked by the runner
  if (!P.title?.trim() || P.title.trim() !== P.title || /[\r\n]/.test(P.title) || tags.some(t => !t || /[\s#]/.test(t))) throw new Error('标题或话题无效');
  if (schedule !== null && (!Number.isFinite(schedule) || beijing(schedule) !== P.scheduleAt || schedule <= Date.now())) throw new Error('需填写未来的北京时间 YYYY-MM-DD HH:MM');
  if (!isLive() && !/^autopub-dryrun-\d+$/.test(P.title)) throw new Error('仅允许时间戳测试标题');
  if (!shortTitle?.trim()) throw new Error('缺少 platformExtra.shortTitle');
  for (const file of [P.video, ...(P.cover ? [P.cover] : [])]) {
    if (!__path.isAbsolute(file) || !(await __fs.stat(file)).isFile()) throw new Error('视频或封面路径无效');
  }
  if (isLive()) {
    await navigate(listUrl);
    baseline = await postList();
  } else {
    await navigate(`${base}/post/draftListManager`);
    baseline = await drafts();
    if (baseline.matches) throw new Error('草稿箱已有同名内容');
    await capture('drafts-before');
  }
  await openEditor();
  if (schedule !== null) await page.evaluate(checkPickerTime, schedule);
  if (P.notAfter && Date.now() > P.notAfter) throw new Error('定时迟到超过 30 分钟，未点击发布');
  await upload();
  await fillEditor();
  await cover();
  await declaration();
  await visibility();
  await setLocation();
  await setSchedule();
  await readForm();
  await capture('settings');
  await page.evaluate(() => document.querySelector('wujie-app').shadowRoot.querySelector('.input-editor').scrollIntoView({ block: 'center' }));
  await capture('editor');
  await readForm();
  if (isLive()) return submit(baseline);
  await abandon();
  return { ok: true, status: 'dry_run_filled', filled, draftLeft, shots,
    evidence: { url: `${base}/post/create`, message: `已回读表单并放弃，草稿箱前后均 ${baseline.count} 条` } };
}
let result;
const userControl = err => /user now controls|EGO_USER_CONTROL/i.test(String(err));
try {
  result = await run();
} catch (e) {
  let reason = userControl(e) ? e.message : e.reason;
  if (!reason) await guard().catch(err => { reason = userControl(err) ? err.message : err.reason; });
  const error = e.message;
  let cleanupError, shotError;
  if (!userControl(reason)) await capture(reason ? 'needs-user' : 'error').catch(err => {
    if (userControl(err)) reason = err.message;
    else shotError = err.message;
  });
  if (!reason && !isLive() && uploaded && draftLeft === null) {
    try {
      if (new URL(await page.url()).pathname === '/platform/post/create') await abandon();
    } catch (err) {
      reason = err.reason;
      cleanupError = err.message;
      if (reason) await capture('needs-user').catch(err => { shotError = err.message; });
    }
  }
  result = { ok: false, status: reason ? 'needs_user' : attempted ? 'unknown' : 'failed', attempted,
    reason, error, filled, draftLeft, shots, cleanupError, shotError, accountMismatch: e.accountMismatch };
}
emit({ ...result, attempted });
if (result.status === 'needs_user') {
  if (!userControl(result.reason)) await task.handOff();
} else await task.finish({ keep: [] });
