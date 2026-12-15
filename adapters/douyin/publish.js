const task = await taskSpace(SPACE_NAME);
const page = (await task.pages())[0];
const shots = [];
const upload = 'https://creator.douyin.com/creator-micro/content/upload';
const titleField = 'input[placeholder*="填写作品标题"]';
const description = 'div.zone-container[contenteditable="true"]';
const picker = 'input.semi-input[placeholder="日期和时间"]';
const visibilityLabels = { public: '公开', private: '仅自己可见', friends: '好友可见' };
const cleanupLimit = (P.killAt ?? Infinity) - 60000;
const deadline = Math.min(Date.now() + 13 * 60000, cleanupLimit);
let attempted = false, uploaded = false, draftLeft = null, filled, evidence, accountPage, cleanupUntil;
let scheduleRange = null, pickerZone = null, pickerValue = null;
const videoInput = 'input[type=file][accept*="video"]';
const draftHint = '[class^="form-hint-"]';
const humanControl = e => /user now controls|EGO_USER_CONTROL|permission prompt/i.test(String(e));

async function capture(name) {
  if (!P.shotDir) return;
  shots.push(await shot(accountPage ?? page, name));
}

async function check() {
  const copy = uploaded && !accountPage ? [P.title, P.desc?.trim(), ...(P.tags ?? []).map(t => '#' + t)].filter(Boolean) : [];
  const blocked = await (accountPage ?? page).evaluate(parts => {
    const normalize = s => s.replace(/[\u200b\ufeff]/g, '').replace(/\u00a0/g, ' ').trim();
    let text = normalize(document.body?.innerText || '');
    for (const part of parts.map(normalize).filter(Boolean).sort((a, b) => b.length - a.length)) text = text.replaceAll(part, '');
    return /login|passport|captcha/.test(location.pathname) ||
      /扫码登录|扫码验证|扫码确认|验证码|登录抖音|请先登录|重新登录|短信验证|安全验证|身份验证|实名核验|实名认证|拖动滑块|^登录$/m.test(text) ||
      [...document.querySelectorAll('iframe[src*="captcha"],input[placeholder*="验证码"],input[placeholder*="短信"],input[type="tel"]')].some(e => e.getClientRects().length);
  }, copy);
  if (blocked) throw Object.assign(new Error('抖音要求登录或核验'), { needsUser: true });
  if (Date.now() >= (cleanupUntil ?? deadline)) throw new Error('发布流程总超时');
}

async function waitFor(probe, label, ms = 15000) {
  const end = Math.min(cleanupUntil ?? deadline, Date.now() + ms);
  do {
    await check();
    const value = await probe();
    if (value) return value;
    await sleep(ms > 60000 ? 1200 : 400);
  } while (Date.now() < end);
  throw new Error(`等待超时：${label}`);
}

async function click(selector, label) {
  await check();
  await page.click(selector, { label });
}

// Resolve the image next to the vertical label, not the horizontal card or AI suggestions.
function verticalImage(inEditor) {
  const root = inEditor ? document.querySelector('.dy-creator-content-modal') : document;
  if (!root) return '';
  const label = inEditor ? /^竖封面预览(?:\(3:4\)|3:4)?$/ : /^竖封面3:4$/;
  let node = [...root.querySelectorAll('span,div,p,label')].find(e =>
    e.offsetWidth && label.test(e.innerText.normalize('NFKC').replace(/\s/g, '')));
  for (; node && node !== root && node !== document.body; node = node.parentElement) {
    if (!inEditor && /横封面/.test(node.innerText)) break;
    const images = [...node.querySelectorAll('img,[style*="background"]')].filter(el => el.offsetWidth >= 40 && el.offsetHeight >= 48);
    const urls = images.map(el => el.currentSrc || el.src || el.style.backgroundImage?.match(/url\(["']?([^"')]+)/)?.[1]).filter(Boolean);
    // The profile grid contains eight static example backgrounds, not the canvas preview.
    if (urls.length) return new Set(urls).size === 1 ? urls[0] : '';
  }
  return '';
}
// Only the cover dialog is inspected. Strip URL parameters and opaque image IDs in
// the page itself; neither signed URLs nor data/blob payloads belong in diagnostics.
function inspectCover({ modal, src, changed }) {
  const root = document.querySelector(modal);
  if (!root) return { modal: false };
  const state = root.__autopubCover;
  const all = selector => [...root.querySelectorAll(selector)];
  const visible = el => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const clean = text => text.replace(/[\w-]{16,}|\d{7,}/g, '…').slice(0, 60);
  const classes = el => (el.getAttribute('class') || '').replace(/[\w-]{40,}/g, '…').slice(0, 150);
  function prefix(url) {
    if (!url) return '';
    if (/^(data|blob):/i.test(url)) return url.split(':', 1)[0] + ':';
    try {
      const u = new URL(url);
      if (/^https?:$/.test(u.protocol)) return (u.origin + u.pathname.split('/').map(part =>
        /^[a-z_-]{1,15}$/i.test(part) ? part : part ? '…' : '').join('/')).slice(0, 60);
    } catch { /* no raw fallback */ }
    return 'other:';
  }
  const control = el => ({ tag: el.tagName, class: classes(el), text: clean((el.innerText || el.getAttribute('aria-label') || '').trim()),
    disabled: !!el.disabled, ariaDisabled: el.getAttribute('aria-disabled') });
  const buttons = all('button,[role=button],input[type=button]').filter(visible).map(control);
  const actions = all('div,span,a').filter(el => visible(el) && /^(完成|确定|保存封面|保存)$/.test(el.innerText?.trim())).map(control);
  const images = all('img').map(el => ({ class: classes(el), naturalWidth: el.naturalWidth, complete: el.complete,
    visible: visible(el), src: prefix(el.currentSrc || el.src), preview: !!src && (el.currentSrc || el.src) === src }));
  const backgrounds = all('[style*="background"]').filter(visible).map(el => ({ class: classes(el),
    preview: !!src && el.style.backgroundImage.includes(src), width: el.offsetWidth, height: el.offsetHeight }));
  const loading = all('[class]').filter(el => /loading|spin|progress/i.test(classes(el))).map(el => ({ class: classes(el), visible: visible(el) }));
  const text = root.innerText.split('\n').filter(line => /上传中|处理中|检测中|完成|确定|保存|设置/.test(line)).map(clean);
  const crop = state?.crop?.();
  return { modal: true, preview: crop ? 'crop-pair' : prefix(src), changed: crop?.changed ?? changed,
    uploadSelected: crop?.selected, decoded: state?.decoded, busy: state?.busy(),
    previewLoaded: crop?.complete, done: all('button:not(:disabled):not(.semi-button-disabled)').some(b => b.innerText.trim() === '完成'),
    buttons, actions, text, images, backgrounds, loading };
}

// Runs inside the page. A tab in the underlying editor also says 设置横封面.
// Only a heading and a button owned by the same visible dialog can authorize a skip.
function horizontalGuide(skip) {
  const dialogs = 'dialog[open],[role="dialog"],[role="alertdialog"],[aria-modal="true"],.semi-modal-content,.dy-creator-content-modal';
  const visible = el => el.offsetWidth && el.offsetHeight && el.checkVisibility({ visibilityProperty: true });
  const text = el => el.innerText?.replace(/\s/g, '') || '';
  const matches = [];
  for (const dialog of document.querySelectorAll(dialogs)) {
    if (!visible(dialog)) continue;
    const inside = selector => [...dialog.querySelectorAll(selector)].filter(el => visible(el) && el.closest(dialogs) === dialog);
    const heading = inside('h1,h2,h3,h4,[role="heading"],[class*="title" i],div,span').find(el => {
      if (el.closest('button,[role="button"],[role="tab"]')) return false;
      const label = text(el);
      return label === '设置横封面获得更多流量' ||
        (el.matches('h1,h2,h3,h4,[role="heading"],[class*="title" i]') && label.includes('设置横封面') && !label.includes('暂不设置'));
    });
    if (!heading) continue;
    const buttons = inside('button,[role="button"]').filter(b => text(b) === '暂不设置');
    if (buttons.length) matches.push(buttons);
  }
  const button = matches.length === 1 && matches[0].length === 1 && matches[0][0];
  const ready = !!button && !button.matches(':disabled,[aria-disabled="true"],.semi-button-disabled');
  if (skip && ready) button.click();
  return { appeared: matches.length > 0, dialogs: matches.length, skipButtons: matches.flat().length,
    ready, handled: skip && ready };
}

let originalCover, savedCover;
async function setCover() {
  if (!P.cover) return;
  originalCover = await waitFor(() => page.evaluate(verticalImage, false), '竖封面缩略图');
  const modal = 'div.dy-creator-content-modal';
  const input = `${modal} .semi-upload:has(.semi-upload-drag-area-main-text) input.semi-upload-hidden-input`;
  // 本页横封面在前、竖封面在后；避开 AI「生成参考图」的另一个 file input。
  await click('text="选择封面" >> nth=1', '打开竖封面编辑');
  await waitFor(() => page.evaluate(s => document.querySelectorAll(s).length === 1 &&
    document.querySelector(s).closest('.dy-creator-content-modal').innerText.includes('竖封面预览'), input), '上传封面槽位');
  // Only the paired canvas cropper has a verified completion signal.
  const { paired } = await waitFor(() => page.evaluate(s => {
    const root = document.querySelector(s);
    if (!root) return null;
    const busy = () => /上传中|处理中|检测中|加载中/.test(root.innerText) ||
      [...root.querySelectorAll('[aria-busy=true],.semi-spin-spinning,.semi-upload-file-status-uploading,.semi-button-loading,.semi-icon-loading,[role=progressbar],[class^="loading-"]')]
        .some(e => e.offsetWidth && getComputedStyle(e).visibility !== 'hidden');
    const state = { busy };
    // Two full-size, local source images feed the cropper. Exclude the 160px video
    // strip, AI suggestions and the static profileCover grid. Never export these URLs.
    const sources = () => [...root.querySelectorAll('img')].filter(img =>
      img.naturalWidth > 160 && /^(data:image\/|blob:)/i.test(img.src));
    const initialImages = sources();
    const initial = initialImages.map(img => img.src);
    // The file picker can mount before the initial video frame is decoded.
    if (root.querySelectorAll('[class^="profileCover-"]').length &&
        (initial.length !== 2 || !initialImages.every(img => img.complete))) return null;
    if (initial.length === 2) {
      const visible = selector => [...root.querySelectorAll(selector)].some(el => el.offsetWidth && el.offsetHeight);
      state.crop = () => {
        const images = sources();
        return { images,
          changed: images.length === 2 && images.every(img => !initial.includes(img.src)),
          complete: images.length === 2 && images.every(img => img.complete && img.naturalHeight > 0),
          selected: visible('[class^="bg-"][style*="background"]') && !visible('[class^="slider-preview-"]') };
      };
    }
    root.__autopubCover = state;
    return { paired: !!state.crop };
  }, modal), '封面裁剪初始图');
  if (!paired) throw new Error('未识别的封面编辑器，未点完成');
  const diagnostics = [];
  async function diagnose(phase, src, guide) {
    if (P.mode !== 'dry-run' || !P.shotDir || (phase === 'poll' && diagnostics.length >= 26)) return;
    const snapshot = guide ? { horizontalGuide: guide } : await page.evaluate(inspectCover, { modal, src, changed: false });
    const name = `cover-diag-${diagnostics.length + 1}`;
    diagnostics.push({ phase, at: Date.now(), name, ...snapshot });
    await __fs.writeFile(__path.join(P.shotDir, 'douyin-cover-diag.json'), JSON.stringify(diagnostics, null, 2), { mode: 0o600 });
    await capture(name);
  }
  await diagnose('before', '');
  await check();
  await page.setInputFiles(input, [P.cover]);
  await waitFor(async () => {
    await diagnose('poll', '');
    return page.evaluate(async s => {
      const root = document.querySelector(s);
      const state = root?.__autopubCover;
      if (!state) return false;
      if (/上传失败/.test(root.innerText)) throw new Error('封面上传失败');
      if (state.busy()) return false;
      if (state.crop) {
        const crop = state.crop();
        if (!crop.selected || !crop.changed || !crop.complete) { state.decoded = false; return false; }
        const urls = crop.images.map(img => img.src);
        // No visible spinner on this form. Await the actual image decodes, then
        // recheck the same pair on the next poll before accepting the edit.
        if (!state.decoded || urls.some((url, i) => state.decodedUrls[i] !== url)) {
          state.decoded = false;
          try { await Promise.all(crop.images.map(img => img.decode())); } catch { return false; }
          state.decodedUrls = urls;
          state.decoded = true;
          return false;
        }
      } else throw new Error('未识别的封面编辑器，未点完成');
      const done = [...root.querySelectorAll('button:not(:disabled):not(.semi-button-disabled)')]
        .filter(b => b.offsetWidth && b.getAttribute('aria-disabled') !== 'true' && b.innerText.trim() === '完成');
      if (done.length !== 1) return false;
      delete root.__autopubCover;
      return true;
    }, modal);
  }, '封面处理', 45000).catch(async err => {
    if (err.message === '等待超时：封面处理') {
      await check();
      await diagnose('timeout', '');
    }
    throw err;
  });
  await click('loc=role:button[name="完成"]', '确认自定义封面');
  const until = Math.min(deadline, Date.now() + 8000);
  let seen = false, guide;
  do {
    await check();
    guide = await page.evaluate(horizontalGuide, false);
    if (guide.appeared && !seen) {
      seen = true;
      await diagnose('horizontal-guide-seen', '', guide);
    }
    if (guide.ready) {
      // Revalidate in the same page callback as the click, even after a screenshot.
      await check();
      guide = await page.evaluate(horizontalGuide, true);
      if (guide.handled) break;
    }
    await sleep(300);
  } while (Date.now() < until);
  await diagnose('horizontal-guide-result', '', guide);
  if (seen && !guide.handled) throw new Error('横封面引导未确认唯一可用的「暂不设置」，未继续');
  await waitFor(async () => await page.evaluate(s => !document.querySelector(s), modal) &&
    !(await page.evaluate(horizontalGuide, false)).appeared, '封面弹窗关闭');
  await diagnose('cover-editor-closed', '', { ...guide, closed: true });
  let previous;
  savedCover = await waitFor(async () => {
    const src = await page.evaluate(verticalImage, false);
    const stable = src && src !== originalCover && src === previous;
    previous = src;
    return stable && src;
  }, '自定义竖封面回读');
  await capture('cover');
}

async function declareAI() {
  if (!P.aiDeclared) return;
  await click('text="请选择自主声明"', '打开自主声明');
  const modal = '.semi-modal-content';
  const label = await waitFor(() => page.evaluate(s => {
    const root = [...document.querySelectorAll(s)].find(e => e.innerText.includes('请选择声明类型'));
    return root?.innerText.split('\n').find(t => t.replace(/\s/g, '') === '内容由AI生成')?.trim();
  }, modal), 'AI 声明选项');
  await click(`text="${label}"`, '选择内容由 AI 生成');
  await click('loc=role:button[name="确定"]', '确认自主声明');
  await waitFor(() => page.evaluate(() => !document.querySelector('.semi-modal-content') &&
    /自主声明\s*内容由\s*AI\s*生成/.test(document.body.innerText)), 'AI 声明回显');
}

// 不依赖 runner 所在机器的时区。选择器若明确标示北京时间，优先采用页面提示。
function civil(instant, timeZone) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(instant);
  const d = Object.fromEntries(parts.map(p => [p.type, p.value]));
  return `${d.year}-${d.month}-${d.day} ${d.hour}:${d.minute}`;
}
const beijing = 'Asia/Shanghai';
const scheduled = typeof P.scheduleAt === 'string' ? Date.parse(P.scheduleAt.replace(' ', 'T') + ':00+08:00') : null;

async function schedule() {
  if (!P.scheduleAt) return;
  await click('text="定时发布"', '启用平台定时发布');
  const initial = await waitFor(() => page.evaluate(s => {
    const field = document.querySelector(s);
    if (!field?.getClientRects().length) return null;
    // 仅信任定时控件的说明；标题、简介也可能包含「北京时间」。
    const hint = document.querySelector('[class^="time-desc-"]')?.innerText.trim() ||
      document.body.innerText.split('\n').find(l => /^支持\d+小时.*天.*定时发布/.test(l)) || '';
    return { zone: Intl.DateTimeFormat().resolvedOptions().timeZone, hint };
  }, picker), '日期和时间选择器');
  scheduleRange = initial.hint || null;
  pickerZone = /北京时间/.test(initial.hint) ? beijing : initial.zone;
  const localValue = civil(scheduled, pickerZone);
  // 夏令时回拨时两个瞬间共用同一个本地时间，不能仅靠输入框消歧。
  if ([scheduled - 3600000, scheduled + 3600000].some(t => civil(t, pickerZone) === localValue)) throw new Error('定时时间在夏令时重复时段，请改时间或在定时前不足 2 小时 20 分钟时再预填');
  await click(picker, '打开平台日期选择器');
  await page.fill(picker, localValue);
  await page.press(picker, 'Enter');
  await click('text="发布时间"', '失焦核对定时时间');
  // 失焦后平台可能把超范围的值夹到边界；重新展开，读取组件选中值而非刚键入的文本。
  await waitFor(() => page.evaluate(() => !document.querySelector('.semi-datepicker-switch')?.getClientRects().length), '定时面板收起');
  await click(picker, '复核平台选中时间');
  pickerValue = await waitFor(() => page.evaluate(() => document.querySelector('.semi-datepicker-switch')?.innerText.trim().replace(/\s+/g, ' ')), '定时组件回读');
  await click('text="发布时间"', '收起日期选择器');
  if (pickerValue !== localValue) throw new Error(`定时回读不一致：期望 ${localValue}，实际 ${pickerValue} (${pickerZone})`);
}

async function readForm() {
  const raw = await page.evaluate(({ titleField, description, picker, visibilityLabels, tagCount }) => {
    const text = document.body.innerText;
    const selected = [...document.querySelectorAll('input[class^="radio-native-"]:checked')].map(e => {
      const label = e.closest('label') || e.parentElement;
      return label.innerText.trim();
    });
    const body = document.querySelector(description).innerText.replace(/[\u200b\ufeff]/g, '').replace(/\u00a0/g, ' ').trim();
    const tags = [];
    let desc = body;
    while (tags.length < tagCount && /(?:^|\s)#[^#\s]+$/.test(desc)) {
      const i = desc.lastIndexOf('#');
      tags.unshift(desc.slice(i + 1));
      desc = desc.slice(0, i).trimEnd();
    }
    const visibility = Object.keys(visibilityLabels).find(k => selected.includes(visibilityLabels[k]));
    const aiDeclared = /自主声明\s*内容由\s*AI\s*生成/.test(text) ? true : /自主声明\s*请选择自主声明/.test(text) ? false : null;
    const time = selected.includes('定时发布') ? document.querySelector(picker)?.value : selected.includes('立即发布') ? null : 'unknown';
    // The location picker can be an input or an empty selector with a rendered placeholder.
    const inputs = [...document.querySelectorAll('input[placeholder*="地理位置"]')].filter(e => e.getClientRects().length);
    const emptyPicker = /添加标签\s*位置\s*输入地理位置(?:\s|$)/u.test(text);
    const location = inputs.length === 1 && /添加标签\s*位置/u.test(text) ? inputs[0].value.trim()
      : !inputs.length && emptyPicker ? '' : null;
    const sync = selected.filter(s => ['不同时发布', '同时发布到'].includes(s)).join('');
    return { title: document.querySelector(titleField).value, desc, tags, aiDeclared, visibility, time, location, sync };
  }, { titleField, description, picker, visibilityLabels, tagCount: P.tags.length });
  const { time, ...fields } = raw;
  if (time !== (P.scheduleAt ? civil(scheduled, pickerZone) : null)) throw new Error(`定时回读不一致：${time}`);
  // 用目标瞬间的时区偏差将已核对的页面值换回北京时间（包含夏令时）。
  const offset = time ? Date.parse(civil(scheduled, pickerZone).replace(' ', 'T') + ':00Z') - scheduled : 0;
  const scheduleAt = time ? civil(Date.parse(time.replace(' ', 'T') + ':00Z') - offset, beijing) : null;
  if (P.cover) {
    if (!savedCover || await page.evaluate(verticalImage, false) !== savedCover) throw new Error('自定义竖封面回读不一致');
    fields.cover = 'custom';
  }
  return { ...fields, scheduleAt };
}

async function openUpload() {
  await gotoSafe(page, upload, cleanupUntil ?? deadline);
  await waitFor(() => page.evaluate(s => document.querySelectorAll(s).length === 1, videoInput), '视频上传控件', 45000);
  // 续编提示异步加载，不能在刚出现 file input 时判空。
  await sleep(1800);
  await check();
  return page.evaluate(({ draftHint, title }) => {
    const text = document.body.innerText;
    const hints = document.querySelectorAll(draftHint);
    if (hints.length === 1 && hints[0].innerText.includes('你还有上次未发布的视频，是否继续编辑？')) return 'resume';
    return text.includes(title) || /继续编辑|恢复草稿|未发布的作品|未发布的视频|继续创作|继续上次/.test(text) ? 'other' : 'empty';
  }, { draftHint, title: P.title });
}

async function leaveEditor() {
  await click('text="内容管理"', '离开编辑回到内容管理');
  await waitFor(() => page.evaluate(() => location.pathname.endsWith('/content/manage')), '离开编辑页');
  return openUpload();
}

async function discard() {
  if (!uploaded || attempted || (!isLive() && !P.title.startsWith('autopub-dryrun-'))) throw new Error('非本次未提交上传，禁止清理');
  draftLeft = true;
  let state = await leaveEditor();
  if (state === 'empty') state = await openUpload();
  if (state === 'resume') {
    // 提示本身没有标题。只读打开唯一续编槽，完全匹配后才能放弃；不点「暂存离开」。
    await click('text="继续编辑"', '核对续编草稿标题');
    const title = await waitFor(() => page.evaluate(s => document.querySelector(s)?.value, titleField), '核对草稿标题', 30000);
    await capture('draft-title');
    if (title !== P.title) throw new Error('续编标题不等于本次标题，未删除');
    if (await leaveEditor() !== 'resume') throw new Error('续编提示变化，未删除');
    await click(`${draftHint} [class*="give-up-"]`, '放弃已核对的本次草稿');
    await waitFor(() => page.evaluate(s => !document.querySelector(s), draftHint), '测试草稿提示消失');
    state = await openUpload();
  }
  await capture('after-leave');
  if (state !== 'empty') throw new Error('仍有续编提示，未确认草稿清理');
  draftLeft = false;
}

async function verifyFreshAccount() {
  const home = 'https://creator.douyin.com/creator-micro/home';
  accountPage = await task.newPage();
  let nickname;
  try {
    await gotoSafe(accountPage, home, deadline);
    const selector = 'button[class*="account-trigger-"] span[class^="name-"]';
    nickname = await waitFor(() => accountPage.evaluate(({ selector, home }) => {
      const names = document.querySelectorAll(selector);
      return location.origin + location.pathname === home && names.length === 1 ? names[0].innerText.trim() : null;
    }, { selector, home }), '创作者首页账号昵称', 30000);
  } catch (e) {
    if (e.needsUser) await capture('account-needs-user').catch(() => {});
    if (e.message !== '等待超时：创作者首页账号昵称') throw e;
  } finally {
    try { await accountPage.close(); } catch { /* task cleanup also closes agent pages */ }
    accountPage = null;
  }
  const ok = nickname && (!P.expectedNickname || nickname === P.expectedNickname);
  filled.account = ok ? 'ok' : 'mismatch';
  checkNickname(nickname);
  if (!ok) throw Object.assign(new Error('首页账号无法核对或不符，未发送'), { accountMismatch: true });
}

async function run() {
  assertLiveAllowed();
  requireNickname();
  if (!['dry-run', 'live'].includes(P.mode) || !P.title?.trim() || P.title.length > P.limits.titleMax ||
      !__path.isAbsolute(P.video) || (P.cover && !__path.isAbsolute(P.cover)) || P.aiDeclared !== true ||
      !Object.hasOwn(visibilityLabels, P.visibility) || !Array.isArray(P.tags) || P.tags.length > P.limits.tagsMax ||
      P.tags.some(t => !t || /[#\s]/.test(t))) throw new Error('发布参数无效');
  if (P.scheduleAt && (!Number.isFinite(scheduled) || civil(scheduled, beijing) !== P.scheduleAt || scheduled <= Date.now())) throw new Error('定时必须为未来的北京时间 YYYY-MM-DD HH:MM');
  if (!isLive() && !P.title.startsWith('autopub-dryrun-')) throw new Error('演练标题必须以 autopub-dryrun- 开头，否则无法安全清理');
  if (await openUpload() !== 'empty') throw Object.assign(new Error('检测到既有草稿提示，未开始上传'), { draftBlocked: true });
  await checkDouyinNickname(page);
  if (P.notAfter && Date.now() > P.notAfter) throw new Error('定时迟到超过 30 分钟，未点击发布');
  const uploadEnd = Date.now() + 600000;
  await page.setInputFiles(videoInput, [P.video]);
  uploaded = true;
  await waitFor(() => page.evaluate(s => {
    const text = document.body.innerText;
    if (/上传失败|上传出错|转码失败/.test(text)) throw new Error('视频上传失败');
    return !!document.querySelector(s) && /重新上传/.test(text);
  }, titleField), '视频上传完成', uploadEnd - Date.now());
  await page.fill(titleField, P.title);
  await click(description, '填写作品描述与话题');
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Backspace');
  if (P.desc?.trim()) await page.keyboard.insertText(P.desc.trim());
  for (const tag of P.tags) {
    await page.keyboard.insertText(' #' + tag);
    await page.keyboard.press('Space');
  }
  await page.keyboard.press('Escape');
  await click(titleField, '收起话题建议');
  await capture('description');
  await setCover();
  await declareAI();
  await capture('declaration');
  await click(`text="${visibilityLabels[P.visibility]}"`, '选择作品可见范围');
  await click('text="不同时发布"', '关闭同时发布');
  await schedule();
  await check();
  filled = await readForm();
  await capture('filled');
  const expected = { title: P.title, desc: P.desc?.trim() || '', tags: P.tags, visibility: P.visibility,
    aiDeclared: P.aiDeclared, scheduleAt: P.scheduleAt || null, location: '', sync: '不同时发布' };
  for (const key of Object.keys(expected)) {
    if (JSON.stringify(expected[key]) !== JSON.stringify(filled[key])) throw new Error(`表单回读不一致：${key}`);
  }
  await verifyFreshAccount();
  evidence = { url: (await page.url()).split('?')[0], message: '发布前字段回读一致' };
  if (!isLive()) {
    await discard();
    evidence.message += '，离开后上传页无续编提示';
    return { ok: true, status: 'dry_run_filled' };
  }
  await check();
  const current = await readForm();
  if (current.location !== '' || current.sync !== expected.sync) throw new Error('位置或同时发布设置变化，拒绝发布');
  assertLiveAllowed();
  if (P.notAfter && Date.now() > P.notAfter) throw new Error('定时迟到超过 30 分钟，未点击发布');
  attempted = true;
  await page.click('loc=role:button[name="发布"]', { label: '提交一次作品发布' });
  evidence = await waitFor(() => page.evaluate(() => {
    const manage = location.pathname.endsWith('/content/manage');
    const success = [...document.querySelectorAll('[role="alert"],[role="status"],.semi-toast-content,.semi-notification-notice')]
      .filter(e => e.getClientRects().length).map(e => e.innerText).join('\n').match(/发布成功|已成功提交审核|定时发布设置成功/);
    return manage || success ? { url: location.origin + location.pathname, message: manage ? '已跳转内容管理' : success[0] } : null;
  }), '发布成功证据', 45000);
  await capture('submitted');
  return { ok: true, status: 'submitted' };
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
  result = needsUser ? { ok: false, status: 'needs_user', attempted, reason: e.message } :
    { ok: false, status: attempted ? 'unknown' : 'failed', error: e.message, accountMismatch: e.accountMismatch };
  if (e.draftBlocked) result.draftBlocked = true;
  if (!handed) {
    try { await capture(result.status); } catch (err) {
      handed = humanControl(err);
      if (handed) result = { ok: false, status: 'needs_user', attempted, reason: err.message };
      else result.shotError = err.message;
    }
    // A new home page on another account cannot prove ownership of the resume slot.
    if (uploaded && !attempted && e.accountMismatch) draftLeft = true;
    if (!handed && !needsUser && uploaded && !attempted && draftLeft === null) {
      draftLeft = true;
      cleanupUntil = Math.min(cleanupLimit, Math.max(deadline, Date.now() + 90000));
      try {
        if (await page.evaluate(() => document.querySelector('.dy-creator-content-modal')?.innerText.includes('竖封面预览'))) {
          await check();
          await page.keyboard.press('Escape');
          await waitFor(() => page.evaluate(() => !document.querySelector('.dy-creator-content-modal')), '退出竖封面编辑');
        }
        if (await page.evaluate(s => !!document.querySelector(s), titleField)) await discard();
      } catch (err) {
        result.cleanupError = err.message;
        handed = humanControl(err);
        if (err.needsUser || handed) {
          result = { ok: false, status: 'needs_user', attempted, reason: err.message };
          if (!handed) try { await capture('needs_user'); } catch (shotErr) { result.shotError = shotErr.message; }
        }
      }
    }
  }
  if (uploaded && !attempted && (handed || result.status === 'needs_user')) draftLeft = true;
}
emit({ ...result, attempted, filled, draftLeft, evidence, scheduleRange, pickerZone, pickerValue, shots });
if (!handed) {
  if (result.status === 'needs_user') await task.handOff();
  else await task.finish({ keep: [] });
}
