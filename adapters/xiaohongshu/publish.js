const task = await taskSpace(SPACE_NAME);
const page = (await task.pages())[0];
const entry = 'https://creator.xiaohongshu.com/publish/publish?from=homepage&target=video';
const titleInput = 'input[placeholder*="填写标题"]';
const editor = '.tiptap.ProseMirror[contenteditable=true]';
const timeInput = '.d-datepicker-input-filter input.d-text';
const visibleTo = { public: '公开可见', private: '仅自己可见', friends: '仅互关好友可见' };
const aiLabel = '笔记含AI合成内容';
const shots = [];
let result, before, filled, clock, attempted = false, uploaded = false, draftLeft = null;
const evidence = { url: entry.split('?')[0] };
const human = e => /needs_user|permission|prompt|delegat|user.control|user now controls|hand.?off|inactive|unassigned/i.test(String(e));
async function capture(name) {
  const file = await shot(page, name);
  if (file) shots.push(file);
}
async function guard(current = page) {
  const blocked = await current.evaluate(() => /login|captcha|verify/.test(location.pathname) ||
    [...document.querySelectorAll('[class*=login-box],.login-container,iframe[src*=captcha],#captcha')].some(n => n.offsetWidth) ||
    /扫码登录|请先登录|短信验证|安全验证|拖动滑块|验证码|实名核验|实名认证后|请完成验证/.test(document.body.innerText));
  if (blocked) throw Error('needs_user: 小红书需要登录或安全验证');
}
async function wait(label, predicate, arg = null, ms = 12000, current = page) {
  const deadline = Date.now() + ms;
  do {
    await guard(current);
    const value = await current.evaluate(predicate, arg);
    if (value) return value;
    await sleep(ms > 60000 ? 1000 : 300);
  } while (Date.now() < deadline);
  throw Error(`${label}超时`);
}
async function openUpload() {
  await gotoSafe(page, entry);
  await wait('视频上传页', () => document.querySelector('.user-info .name-box')?.innerText &&
    document.querySelector('input.upload-input') && !!document.querySelector('.header-draft .draft-title'));
}
// 只记标题和数量，不打开草稿。页面提示超过 100 篇会自动淘汰旧视频草稿。
function listDrafts() {
  const drawer = document.querySelector('.draft-drawer');
  const total = drawer?.innerText.match(/视频笔记\s*\((\d+)\)/)?.[1];
  const names = [...document.querySelectorAll('.draft-drawer .draft-item .draft-title-text')].map(n => n.innerText.trim());
  return drawer?.offsetWidth && total != null && names.length === Number(total) ? { names } : null;
}
async function drafts() {
  await openUpload();
  await page.click('.header-draft .draft-title');
  await wait('草稿箱', listDrafts);
  await sleep(650);
  return (await wait('草稿列表', listDrafts)).names;
}
async function discard() {
  const names = await drafts();
  const matches = names.filter(t => t === P.title);
  const same = items => JSON.stringify([...items].sort()) === JSON.stringify([...before].sort());
  if (matches.length) {
    draftLeft = true;
    if (matches.length !== 1 || before.includes(P.title) || !/^autopub-dryrun-\d+$/.test(P.title) ||
        !same(names.filter(t => t !== P.title))) throw Error('草稿无法唯一归属本次上传，未删除');
    await guard();
    await page.evaluate(title => {
      const rows = [...document.querySelectorAll('.draft-drawer .draft-item')].filter(row =>
        row.querySelector('.draft-title-text')?.innerText.trim() === title);
      if (rows.length !== 1) throw Error('草稿已变化');
      const buttons = [...rows[0].querySelectorAll('.draft-actions .btn')].filter(n => n.innerText.trim() === '删除');
      if (buttons.length !== 1) throw Error('删除入口不唯一');
      buttons[0].click();
    }, P.title);
    await wait('确认本次草稿', title => document.body.innerText.includes('草稿删除后不可找回') &&
      document.querySelector('button.draft-delete-popconfirm-btn-footer-confirm')?.innerText.trim() === '删除' &&
      [...document.querySelectorAll('.draft-item .draft-title-text')].filter(n => n.innerText.trim() === title).length === 1, P.title);
    await page.click('button.draft-delete-popconfirm-btn-footer-confirm');
    await wait('草稿消失', title => ![...document.querySelectorAll('.draft-item .draft-title-text')].some(n => n.innerText.trim() === title), P.title);
  }
  const after = (await wait('复核草稿', listDrafts)).names;
  await capture('drafts-after');
  if (!same(after)) throw Error('草稿列表与上传前不一致；未清理无标题或其他草稿');
  draftLeft = false;
  evidence.drafts = { before: before.length, after: after.length, removed: matches.length };
}
async function writeBody(desc, tags) {
  await page.click(editor);
  if (desc) {
    await page.keyboard.insertText(desc);
    if (tags.length) await page.keyboard.press('Enter');
  }
  for (const tag of tags) {
    await guard();
    await page.keyboard.insertText('#' + tag);
    await wait(`话题 #${tag}`, name => [...document.querySelectorAll('#creator-editor-topic-container .item .name')]
      .some(n => n.offsetWidth && n.innerText.trim() === '#' + name), tag);
    await page.evaluate(name => {
      const option = [...document.querySelectorAll('#creator-editor-topic-container .item .name')]
        .find(n => n.offsetWidth && n.innerText.trim() === '#' + name);
      option.closest('.item').click();
    }, tag);
    await wait('话题成词', name => [...document.querySelectorAll('.tiptap .tiptap-topic')]
      .some(a => JSON.parse(a.dataset.topic).name === name), tag);
  }
}
async function setCover() {
  await guard();
  if (await page.evaluate(() => !!document.querySelector('.upload-cover')?.offsetWidth)) {
    await page.click('.cover-plugin-preview .upload-cover');
  } else {
    await page.hover('.cover-plugin-preview .cover > .default');
    await page.click('.cover-edit-entry-text');
  }
  const input = '.d-modal .upload-btn input[type=file][accept*=image]';
  await wait('封面编辑器', s => !!document.querySelector(s), input);
  await page.setInputFiles(input, [P.cover]);
  await sleep(1800);
  await wait('封面图片载入', s => {
    const modal = document.querySelector('.d-modal');
    if (/上传失败|格式不支持|尺寸不符合/.test(modal?.innerText)) throw Error('封面上传失败');
    return document.querySelector(s)?.files?.length === 1 && !/上传中|加载中/.test(modal.innerText) &&
      [...modal.querySelectorAll('button')].some(b => b.innerText.trim() === '完成' && !b.disabled);
  }, input, 30000);
  await page.click('loc=role:button[name="完成"]');
  await wait('封面编辑完成', () => !document.querySelector('.d-modal')?.offsetWidth && !!document.querySelector('.cover-plugin-preview .cover-edit-entry'), null, 30000);
}
// 后缀写着北京时间，但此版本默认值及超界回调以浏览器本地时间格式化。
// 用开关初值 (+1h，向上取整到分钟) 校验控件时区，避免站点改版后双重换算。
async function schedule(target) {
  await guard();
  await page.click('xpath=//div[contains(@class,"custom-switch-card")][.//*[normalize-space(text())="定时发布"]]//*[contains(concat(" ",normalize-space(@class)," ")," d-switch ")]');
  await wait('定时控件', s => !!document.querySelector(s)?.value, timeInput);
  const info = await page.evaluate(({ s, target }) => {
    const initial = document.querySelector(s).value;
    const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const expected = Date.now() + 3600000;
    const near = value => Math.abs(Date.parse(initial.replace(' ', 'T') + value) - expected) < 120000;
    const zone = near('') ? local : near('+08:00') ? 'Asia/Shanghai' : null;
    if (!zone) throw Error('无法由定时默认值判定页面时区');
    const display = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(target);
    return { zone, initial, display };
  }, { s: timeInput, target });
  evidence.clock = info;
  await page.click(timeInput);
  await page.fill(timeInput, info.display);
  await page.keyboard.press('Tab');
  await wait('日期选择器收起', () => !document.querySelector('.post-time-date-picker-popover-class')?.offsetWidth);
  await sleep(650);
  return info;
}
async function readForm() {
  return page.evaluate(({ titleInput, editor, timeInput, visibleTo, aiLabel, zone }) => {
    const root = document.querySelector(editor);
    const tags = [...root.querySelectorAll('.tiptap-topic')].map(n => JSON.parse(n.dataset.topic).name);
    const body = root.cloneNode(true);
    body.querySelectorAll('.tiptap-topic,.ProseMirror-trailingBreak').forEach(n => n.remove());
    body.querySelectorAll('br').forEach(n => n.replaceWith('\n'));
    const desc = [...body.children].map(n => n.textContent).join('\n').replace(/\u00a0/g, ' ').trimEnd();
    const values = [...document.querySelectorAll('.d-select-content')].filter(n => n.offsetWidth).map(n => n.innerText.trim());
    const visibility = Object.keys(visibleTo).find(k => values.includes(visibleTo[k]));
    const input = document.querySelector(timeInput);
    let scheduleAt = null;
    if (input?.offsetWidth) {
      const value = input.value;
      if (document.querySelector('.d-datepicker-input-filter-shadow')?.innerText.trim() !== value) throw Error('定时显示和输入值不一致');
      const actual = Date.parse(value.replace(' ', 'T') + (zone === 'Asia/Shanghai' ? '+08:00' : ''));
      scheduleAt = new Date(actual + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
    }
    return { title: document.querySelector(titleInput).value, desc, tags, scheduleAt, aiDeclared: values.includes(aiLabel), visibility };
  }, { titleInput, editor, timeInput, visibleTo, aiLabel, zone: clock?.zone });
}
async function verifyAccount() {
  const readName = () => document.querySelector('.user-info .name-box')?.innerText.trim();
  if (!filled) return checkNickname(await page.evaluate(readName));
  const fresh = await task.newPage();
  try {
    await gotoSafe(fresh, entry);
    const nickname = await wait('账号昵称', readName, null, 12000, fresh).catch(e => {
      if (e.message === '账号昵称超时') return null;
      throw e;
    });
    filled.account = nickname && (!P.expectedNickname || nickname === P.expectedNickname) ? 'ok' : 'mismatch';
    checkNickname(nickname);
    if (filled.account !== 'ok') throw Object.assign(Error('新页账号无法核对或不符，未发送'), { accountMismatch: true });
  } finally {
    try { await fresh.close(); } catch { /* task cleanup also closes agent pages */ }
  }
}
async function run() {
  assertLiveAllowed();
  requireNickname();
  const tags = (P.tags || []).map(t => t.trim().replace(/^#/, ''));
  const desc = (P.desc ?? '').replace(/\r\n/g, '\n').trimEnd();
  if (!P.title?.trim() || !__path.isAbsolute(P.video) || !Object.hasOwn(visibleTo, P.visibility) ||
      !['dry-run', 'live'].includes(P.mode) || P.aiDeclared !== true) throw Error('发布参数无效');
  if (!isLive() && !/^autopub-dryrun-\d+$/.test(P.title)) throw Error('dry-run 标题必须为 autopub-dryrun-<时间戳>');
  if (tags.length > P.limits.tagsMax || new Set(tags).size !== tags.length || tags.some(t => !t || /[\s#]/.test(t))) throw Error('话题无效、重复或超限');
  if (P.title.length > P.limits.titleMax) throw Error('标题超限');
  const target = P.scheduleAt == null ? null : Date.parse(P.scheduleAt.replace(' ', 'T') + ':00+08:00');
  if (target !== null && (!Number.isFinite(target) || new Date(target + 28800000).toISOString().slice(0, 16).replace('T', ' ') !== P.scheduleAt ||
      target < Date.now() + 3600000 || target > Date.now() + 14 * 86400000)) throw Error('北京时间需在未来 1 小时至 14 天内');
  before = await drafts();
  if (before.length >= 100 || (!isLive() && before.includes(P.title))) throw Error('草稿箱已满或测试标题已存在');
  await openUpload();
  await verifyAccount();
  uploaded = true;
  const uploadDeadline = Date.now() + 600000;
  if (P.notAfter && Date.now() > P.notAfter) throw new Error('定时迟到超过 30 分钟，未点击发布');
  await page.setInputFiles('input.upload-input', [P.video]);
  await wait('标题框', s => !!document.querySelector(s)?.offsetWidth, titleInput, Math.min(30000, uploadDeadline - Date.now()));
  await page.fill(titleInput, P.title);
  await wait('视频上传', () => {
    const stage = document.querySelector('.preview-new')?.innerText || '';
    if (/上传失败|转码失败|文件不支持/.test(stage)) throw Error('视频上传失败');
    return /分辨率|上传成功|已上传|100%/.test(stage) || (!!document.querySelector('.cover-edit-entry') && !/上传中|\d+%/.test(stage));
  }, null, uploadDeadline - Date.now());
  await writeBody(desc, tags);
  if (P.cover) await setCover();
  await guard();
  if (P.aiDeclared) {
    await page.click('text="添加内容类型声明"');
    await page.click('.d-option-name span:text-is("笔记含AI合成内容")');
    await wait('AI 声明', label => [...document.querySelectorAll('.d-select-content')].some(n => n.innerText.trim() === label), aiLabel);
  }
  if (P.visibility !== 'public') {
    await page.click('.d-select-description:text-is("公开可见")');
    await page.click(`.custom-option .name:text-is("${visibleTo[P.visibility]}")`);
  }
  if (target !== null) clock = await schedule(target);
  await guard();
  filled = await readForm();
  const expected = { title: P.title, desc, tags, scheduleAt: P.scheduleAt ?? null, aiDeclared: P.aiDeclared, visibility: P.visibility };
  for (const [k, v] of Object.entries(expected)) {
    if (JSON.stringify(filled[k]) !== JSON.stringify(v)) throw Error(`${k} 页面回读不一致`);
  }
  await capture('settings');
  await verifyAccount();
  if (!isLive()) {
    await page.hover(titleInput);
    await capture('content');
    evidence.message = '已回读表单，未点发布';
    return { ok: true, status: 'dry_run_filled' };
  }
  await guard();
  if (P.cover && filled.cover !== 'custom') throw Error('无法确认自定义封面，拒绝发布');
  assertLiveAllowed();
  if (P.notAfter && Date.now() > P.notAfter) throw new Error('定时迟到超过 30 分钟，未点击发布');
  attempted = true;
  await page.click(`loc=role:button[name="${clock ? '定时发布' : '发布'}"]`);
  const success = await wait('发布成功证据', () => {
    const message = [...document.querySelectorAll('[role=alert],.d-message,.d-toast')].find(n => /发布成功|提交成功/.test(n.innerText))?.innerText;
    if (message || /^\/(publish\/success|new\/note-manager)\/?$/.test(location.pathname))
      return { url: location.origin + location.pathname, message: message || '发布后跳转' };
  }, null, 45000);
  Object.assign(evidence, success);
  await capture('submitted');
  return { ok: true, status: 'submitted' };
}
try { result = await run(); }
catch (e) {
  if (!human(e)) { try { await guard(); } catch (g) { if (human(g)) e = g; } }
  result = human(e) ? { ok: false, status: 'needs_user', attempted, reason: String(e) }
    : { ok: false, status: attempted ? 'unknown' : 'failed', error: String(e), accountMismatch: e.accountMismatch };
  if (!/user.control|user now controls/i.test(String(e))) try { await capture(result.status); } catch (err) {
    if (human(err)) result = { ok: false, status: 'needs_user', attempted, reason: String(err) };
    else result.shotError = String(err);
  }
}
if (uploaded && !isLive() && result.accountMismatch) draftLeft = true;
if (uploaded && !isLive() && !result.accountMismatch && result.status !== 'needs_user') {
  try { await guard(); await discard(); }
  catch (e) {
    const error = [result.error, String(e)].filter(Boolean).join('; ');
    result = human(e) ? { ok: false, status: 'needs_user', attempted, reason: error } : { ok: false, status: 'failed', error };
    try { await capture('cleanup-stop'); } catch (err) { result.shotError = String(err); }
  }
}
emit({ ...result, attempted, filled, draftLeft, evidence, shots });
if (result.status === 'needs_user') {
  if (!/user.control|user now controls/i.test(result.reason)) await task.handOff();
} else await task.finish({ keep: [] });
