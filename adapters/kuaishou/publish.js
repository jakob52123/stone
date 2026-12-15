/* AP16K_HELPERS_START */
function composeCaption(title, desc, tags) {
  const body = [title, desc].filter(Boolean).join("\n");
  return body + tags.map(tag => " #" + tag).join("");
}
function civil(instant, timeZone) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(instant));
  const d = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${d.year}-${d.month}-${d.day} ${d.hour}:${d.minute}`;
}
function splitCaption(text, tagCount) {
  let body = String(text || "").replace(/[\u200b\ufeff]/g, "").replace(/\u00a0/g, " ").replace(/\r/g, "").trim();
  const tags = [];
  while (tags.length < tagCount && /(?:^|\s)#[^#\s]+$/.test(body)) {
    const at = body.lastIndexOf("#");
    tags.unshift(body.slice(at + 1).trim());
    body = body.slice(0, at).trimEnd();
  }
  const breakAt = body.indexOf("\n");
  const title = (breakAt < 0 ? body : body.slice(0, breakAt)).trim();
  const desc = breakAt < 0 ? "" : body.slice(breakAt + 1).trim();
  return { title, desc, tags };
}
function checkCaption(title, desc, tags, limits) {
  const maxTags = limits?.tagsMax ?? 3;
  const maxDesc = limits?.descMax ?? 500;
  if (typeof title !== "string" || !title.trim() || title !== title.trim() || /[\r\n]/.test(title)) throw new Error("标题无效");
  if (typeof desc !== "string" || desc !== desc.trim()) throw new Error("描述无效");
  if (!Array.isArray(tags) || tags.some(tag => typeof tag !== "string" || !tag || /[#＃\s]/.test(tag))) throw new Error("话题格式无效");
  const hashes = (title.match(/[#＃]/gu) || []).length + (desc.match(/[#＃]/gu) || []).length;
  if (tags.length + hashes > maxTags) throw new Error("话题超过上限");
  const caption = composeCaption(title, desc, tags);
  if (Math.max([...caption].length, caption.length) > maxDesc) throw new Error("描述超过字数上限");
  return caption;
}
function runnerLimit(killAt) { return (killAt ?? Infinity) - 60000; }
// 上传风控弹框。没出现就立刻返回；出现则截图、写 NEED_SCAN，并守着同一页直到消失或超时。
async function watchUploadScan(page, opt) {
  const shots = [];
  const stateOf = () => page.evaluate(() => {
    const roots = [];
    const add = root => {
      if (!root || roots.includes(root)) return;
      roots.push(root);
      for (const frame of root.querySelectorAll?.("iframe") || []) {
        try { add(frame.contentDocument); } catch { /* 跨域框架读不到 */ }
      }
    };
    add(document);
    const qrFrame = [...document.querySelectorAll("iframe")].find(el => {
      const rect = el.getBoundingClientRect();
      return rect.width >= 80 && rect.height >= 80 && /identity\/qrcode|passport\.kuaishou\.com/.test(el.src || "");
    });
    if (qrFrame) {
      const rect = qrFrame.getBoundingClientRect();
      return { blank: true, box: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } };
    }
    const visible = el => el?.getClientRects?.().length;
    const textOf = el => el?.innerText || "";
    const dialogs = roots.flatMap(root => [...(root.querySelectorAll?.("div") || [])]).filter(el => visible(el) && /扫码验证/.test(textOf(el)) && textOf(el).length < 500);
    dialogs.sort((a, b) => textOf(a).length - textOf(b).length);
    const dialog = dialogs[0] || null;
    if (!dialog) return null;
    const root = dialog;
    const boxEl = [...root.querySelectorAll("canvas,img,div")].find(el => {
      const rect = el.getBoundingClientRect();
      return rect.width >= 80 && rect.height >= 80 && Math.abs(rect.width - rect.height) < 48 && el.childElementCount < 4;
    });
    let rect = boxEl?.getBoundingClientRect();
    const view = boxEl?.ownerDocument?.defaultView;
    if (rect && view && view !== window && view.frameElement) {
      const frame = view.frameElement.getBoundingClientRect();
      rect = { x: rect.x + frame.x, y: rect.y + frame.y, width: rect.width, height: rect.height };
    }
    const media = boxEl?.matches?.("canvas,img") ? boxEl : boxEl?.querySelector?.("canvas,img");
    const blank = !media || (media.tagName === "IMG" && (!media.complete || media.naturalWidth === 0));
    return { blank, box: rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null };
  });
  let state = await stateOf();
  if (!state) return { appeared: false, shots };
  const limit = runnerLimit(opt.killAt);
  const timeout = () => Object.assign(new Error("快手上传扫码验证"), { needsUser: true, scan: true, shots });
  if (opt.now() >= limit) throw timeout();
  if (state.blank) {
    const blankShot = await opt.clip(page, state.box, "scan-qr-blank");
    if (blankShot) shots.push(blankShot);
    await opt.sleep(Math.max(0, Math.min(opt.blankWaitMs ?? 10000, limit - opt.now())));
    if (opt.now() >= limit) throw timeout();
    state = await stateOf();
    if (!state) return { appeared: true, cleared: true, shots };
  }
  const qr = await opt.clip(page, state.box, "scan-qr");
  if (qr) shots.push(qr);
  const full = await opt.shot(page, "scan");
  if (full) shots.push(full);
  const at = opt.now();
  if (at >= limit) throw timeout();
  if (opt.needScanFile) await opt.fs.writeFile(opt.needScanFile, `${new Date(at).toISOString()} ${qr || full || ""}\n`);
  const deadline = Math.min(limit, at + (opt.maxMs ?? 15 * 60 * 1000));
  while (opt.now() < deadline) {
    await opt.sleep(Math.min(opt.intervalMs ?? 15000, deadline - opt.now()));
    if (opt.now() >= deadline) break;
    if (!await stateOf() && opt.now() < deadline) {
      if (opt.needScanFile) await opt.fs.unlink(opt.needScanFile).catch(() => {});
      return { appeared: true, cleared: true, shots };
    }
  }
  throw timeout();
}
/* AP16K_HELPERS_END */

const task = await taskSpace(SPACE_NAME);
const page = (await task.pages())[0];
const shots = [];
const publishUrl = "https://cp.kuaishou.com/article/publish/video";
const homeUrl = "https://cp.kuaishou.com/";
const description = "#work-description-edit";
const picker = 'input[placeholder="选择日期时间"]';
const videoInput = 'input[type=file][accept^="video/"]';
const visibilityLabels = { public: "所有人可见", private: "仅自己可见", friends: "好友可见" };
const NEED_SCAN = P.needScanFile;
const cleanupLimit = runnerLimit(P.killAt);
const beijing = "Asia/Shanghai";
const humanControl = error => /user now controls|EGO_USER_CONTROL|permission prompt/i.test(String(error));
let deadline = Math.min(cleanupLimit, Date.now() + 12 * 60000);
let attempted = false, uploaded = false, draftLeft = null, filled, evidence, accountPage;
let scheduleRange = null, pickerZone = null, pickerValue = null;
const scheduled = typeof P.scheduleAt === "string" ? Date.parse(P.scheduleAt.replace(" ", "T") + ":00+08:00") : null;

async function capture(name) {
  if (!P.shotDir) return;
  shots.push(await shot(accountPage ?? page, name));
}
async function clip(target, box, name) {
  if (!P.shotDir) return null;
  await __fs.mkdir(P.shotDir, { recursive: true });
  const file = __path.join(P.shotDir, `${P.platform}-${P.action}-${name}.png`);
  if (!box || !target.cdp) return shot(target, name);
  try {
    const result = await target.cdp("Page.captureScreenshot", { format: "png", clip: { ...box, scale: 1 } });
    await __fs.writeFile(file, Buffer.from(result.data, "base64"));
    return file;
  } catch { return shot(target, name); }
}
async function installDom() {
  await page.evaluate(() => {
    const docs = () => {
      const list = [];
      const add = node => {
        if (!node || list.includes(node)) return;
        list.push(node);
        for (const frame of node.querySelectorAll?.("iframe") || []) {
          try { add(frame.contentDocument); } catch { /* 跨域 */ }
        }
      };
      add(document);
      return list;
    };
    window.__ap = {
      docs,
      all: sel => docs().flatMap(doc => [...(doc.querySelectorAll?.(sel) || [])]),
      query: sel => { for (const doc of docs()) { const el = doc.querySelector?.(sel); if (el) return el; } return null; },
      text: () => docs().map(doc => doc.body?.innerText || "").join("\n"),
    };
  });
}
function checkTime() {
  if (Date.now() >= cleanupLimit) throw Object.assign(new Error("快手发布等待期限已到，请核对页面"), { needsUser: true });
  if (Date.now() >= deadline) throw new Error("发布流程总超时");
}
async function boundedSleep(ms) {
  checkTime();
  await sleep(Math.min(ms, deadline - Date.now()));
  checkTime();
}
async function check() {
  const blocked = await (accountPage ?? page).evaluate(() => {
    const text = document.body?.innerText || "";
    if (/\/passport|\/login/.test(location.pathname)) return "login";
    if (/短信验证|安全验证|身份验证|实名核验|实名认证|拖动滑块|请先登录|登录已过期|重新登录/.test(text)) return "verify";
    return "";
  });
  if (blocked) throw Object.assign(new Error("快手要求登录或核验"), { needsUser: true });
  checkTime();
}
async function waitFor(probe, label, ms = 15000) {
  const end = Math.min(deadline, Date.now() + ms);
  do {
    await check();
    const value = await probe();
    if (value) return value;
    await boundedSleep(ms > 60000 ? 1000 : 400);
  } while (Date.now() < end);
  throw new Error(`等待超时：${label}`);
}
async function clickExact(text, label) {
  await check();
  const found = await page.evaluate(wanted => {
    const nodes = window.__ap.all("button,label,span,div,a").filter(el => {
      if (!el.getClientRects().length) return false;
      const own = [...el.childNodes].filter(node => node.nodeType === 3).map(node => node.textContent.trim()).join("");
      return (own || el.innerText.trim()) === wanted;
    });
    const leaf = nodes.filter(el => !nodes.some(other => other !== el && el.contains(other)));
    if (leaf.length !== 1) return leaf.length;
    leaf[0].scrollIntoView({ block: "center" });
    leaf[0].setAttribute("data-autopub", "click");
    return 1;
  }, text);
  if (found !== 1) throw new Error(`找不到唯一的「${text}」`);
  await page.click('[data-autopub="click"]', { label });
  await page.evaluate(() => window.__ap.query('[data-autopub="click"]')?.removeAttribute("data-autopub"));
}
async function dismissNoise() {
  await page.evaluate(() => {
    for (const dialog of window.__ap.all('[role="dialog"],.ant-modal,.el-dialog')) {
      if (!dialog.getClientRects().length) continue;
      const text = dialog.innerText || "";
      if (/扫码验证|登录|验证码|短信/.test(text)) continue;
      if (!/是否满意|我知道了|下次再说|跳过|作品信息|便携填写/.test(text)) continue;
      const close = [...dialog.querySelectorAll("button,[aria-label='Close'],[class*='close']")].find(el => el.getClientRects().length && !/发布|发送|确认/.test(el.innerText));
      close?.click();
    }
  }).catch(() => {});
}
function uploadState() {
  return page.evaluate(selector => {
    const text = window.__ap.text();
    if (/上传失败|转码失败/.test(text)) return "failed";
    if (!window.__ap.query(selector)) return "loading";
    if (/上传中/.test(text)) return "uploading";
    return "done";
  }, description);
}
async function draftState() {
  return page.evaluate(() => {
    const bar = window.__ap.all("[class*='draft-bar']").find(el => el.getClientRects().length);
    if ((bar && /继续编辑/.test(bar.innerText)) || /还有上次未发布的视频/.test(window.__ap.text())) return "resume";
    if (window.__ap.query('input[type=file][accept*="video"]')) return "empty";
    return "loading";
  });
}
async function openUpload() {
  checkTime();
  await gotoSafe(page, publishUrl, deadline);
  await installDom();
  await waitFor(() => page.evaluate(selector => window.__ap.all(selector).length === 1, videoInput), "视频上传控件", 45000);
  await boundedSleep(1800);
  await dismissNoise();
  await check();
  return draftState();
}
async function readEditor() {
  return page.evaluate(selector => window.__ap.query(selector)?.innerText || "", description);
}
async function coverSrc() {
  return page.evaluate(() => {
    const img = document.querySelector("[class*='default-cover'] img");
    const src = img?.currentSrc || img?.src || "";
    return src.startsWith("data:image/svg") ? "" : src;
  });
}
async function setCover() {
  if (!P.cover) return null;
  const before = await coverSrc();
  await page.evaluate(() => document.querySelector("[class*='default-cover']")?.scrollIntoView({ block: "center" }));
  await page.click("[class*='default-cover']", { label: "打开左侧封面设置" });
  await waitFor(() => page.evaluate(() => {
    const modal = document.querySelector(".ant-modal");
    const tab = [...(modal?.querySelectorAll("[class*='header-title-item']") || [])].find(el => el.innerText.trim() === "上传封面" && el.getClientRects().length);
    return tab ? true : null;
  }), "封面设置弹窗", 20000);
  let uploadTab = false;
  for (let attempt = 0; attempt < 3 && !uploadTab; attempt++) {
    const marked = await page.evaluate(() => {
      const modal = document.querySelector(".ant-modal");
      if (/拖拽图片到此|清空上传/.test(modal?.innerText || "")) return "open";
      const item = [...(modal?.querySelectorAll("[class*='header-title-item']") || [])].find(el => el.innerText.trim() === "上传封面" && el.getClientRects().length);
      if (!item) return "missing";
      item.scrollIntoView({ block: "center" });
      item.setAttribute("data-autopub", "cover-tab");
      return "click";
    });
    if (marked === "open") { uploadTab = true; break; }
    if (marked !== "click") throw new Error("找不到上传封面");
    await page.click('[data-autopub="cover-tab"]', { label: "切换到上传封面" });
    const end = Date.now() + 3000;
    while (Date.now() < end && !uploadTab) {
      uploadTab = await page.evaluate(() => /拖拽图片到此|清空上传/.test(document.querySelector(".ant-modal")?.innerText || ""));
      if (!uploadTab) await sleep(200);
    }
  }
  if (!uploadTab) throw new Error("上传封面页没有打开");
  await waitFor(() => page.evaluate(() => {
    const input = document.querySelector(".ant-modal input[type=file]");
    if (!input) return null;
    input.setAttribute("data-autopub", "cover-file");
    return true;
  }), "弹窗内封面文件框", 20000);
  await check();
  await page.setInputFiles('[data-autopub="cover-file"]', [P.cover]);
  await waitFor(() => page.evaluate(() => /清空上传/.test(document.querySelector(".ant-modal")?.innerText || "") || null), "封面图片已进裁剪框", 30000);
  const confirm = await page.evaluate(() => {
    const buttons = [...document.querySelectorAll(".ant-modal button")].filter(el => el.innerText.trim() === "确认" && el.getClientRects().length);
    if (buttons.length !== 1) return buttons.length;
    buttons[0].setAttribute("data-autopub", "cover-ok");
    return 1;
  });
  if (confirm !== 1) throw new Error("找不到封面确认");
  await check();
  await page.click('[data-autopub="cover-ok"]', { label: "确认自定义封面" });
  const after = await waitFor(async () => {
    const open = await page.evaluate(() => [...document.querySelectorAll(".ant-modal")].some(el => el.getClientRects().length && /上传封面|封面截取/.test(el.innerText || "")));
    if (open) return null;
    const src = await coverSrc();
    return src && src !== before ? src : null;
  }, "自定义封面回读", 30000);
  await capture("cover");
  return after;
}
async function declareAI() {
  const opened = await page.evaluate(() => {
    const label = window.__ap.all("label").find(el => el.innerText.replace(/\s/g, "").startsWith("作者声明"));
    const box = label?.parentElement?.querySelector(".ant-select");
    if (!box) return false;
    box.scrollIntoView({ block: "center" });
    box.setAttribute("data-autopub", "declare");
    return true;
  });
  if (!opened) throw new Error("找不到作者声明");
  await page.click('[data-autopub="declare"]', { label: "打开作者声明" });
  const options = await waitFor(() => page.evaluate(() => {
    const dropdown = [...document.querySelectorAll(".ant-select-dropdown")].find(el => el.getClientRects().length && !el.className.includes("hidden"));
    if (!dropdown) return null;
    const items = [...dropdown.querySelectorAll(".ant-select-item-option")].map(el => (el.getAttribute("title") || el.innerText).trim()).filter(Boolean);
    return items.length ? items : null;
  }), "作者声明选项");
  const choice = options.find(text => text.replace(/\s/g, "") === "内容为AI生成" || /AI生成/.test(text));
  if (!choice) {
    await capture("declaration-options");
    throw new Error(`作者声明没有 AI 相关项：${options.join("、")}`);
  }
  const picked = await page.evaluate(wanted => {
    const option = [...document.querySelectorAll(".ant-select-item-option")].find(el => (el.getAttribute("title") || el.innerText).trim() === wanted && el.getClientRects().length);
    if (!option) return false;
    option.setAttribute("data-autopub", "declare-option");
    return true;
  }, choice);
  if (!picked) throw new Error("找不到内容为AI生成");
  await page.click('[data-autopub="declare-option"]', { label: "选择内容为AI生成" });
  await waitFor(() => page.evaluate(() => {
    const label = window.__ap.all("label").find(el => el.innerText.replace(/\s/g, "").startsWith("作者声明"));
    return label?.parentElement?.querySelector(".ant-select-selection-item")?.getAttribute("title") === "内容为AI生成" ? true : null;
  }), "AI 声明回显");
}
async function schedule() {
  if (!P.scheduleAt) return;
  await clickExact("定时发布", "启用平台定时发布");
  const initial = await waitFor(() => page.evaluate(selector => {
    const field = window.__ap.query(selector);
    if (!field?.getClientRects().length || !field.value) return null;
    const hint = window.__ap.all("[role='tooltip'],.ant-tooltip,[class*='tooltip']").map(el => el.innerText.trim()).find(text => /北京时间|小时/.test(text))
      || window.__ap.text().split("\n").find(line => /支持北京时间未来/.test(line)) || "";
    return { value: field.value.trim(), hint, zone: Intl.DateTimeFormat().resolvedOptions().timeZone };
  }, picker), "日期和时间选择器");
  scheduleRange = initial.hint || null;
  const localNow = civil(Date.now() + 60 * 60000, initial.zone);
  const beijingNow = civil(Date.now() + 60 * 60000, beijing);
  const shown = Date.parse(initial.value.replace(" ", "T") + ":00");
  const asLocal = Date.parse(localNow.replace(" ", "T") + ":00");
  const asBeijing = Date.parse(beijingNow.replace(" ", "T") + ":00");
  // 提示写北京时间，组件用本机 dayjs。以刚展开时的默认值判断页面实际在显示哪个时区。
  pickerZone = Math.abs(shown - asBeijing) + 5 * 60000 < Math.abs(shown - asLocal) ? beijing : initial.zone;
  const localValue = civil(scheduled, pickerZone);
  if ([scheduled - 3600000, scheduled + 3600000].some(time => civil(time, pickerZone) === localValue)) {
    throw new Error("定时时间在夏令时重复时段，请改时间");
  }
  const [date, hm] = localValue.split(" ");
  const [hour, minute] = hm.split(":");
  const panelOpen = () => page.evaluate(() => [...document.querySelectorAll(".ant-picker-dropdown")].some(el => el.getClientRects().length && !el.className.includes("hidden") && /确定/.test(el.innerText || "")) || null);
  if (!await panelOpen()) await page.click(picker, { label: "打开平台日期选择器" });
  await waitFor(panelOpen, "日期面板");
  let day = "missing";
  for (let hop = 0; hop < 3 && day === "missing"; hop++) {
    day = await page.evaluate(wanted => {
      const el = document.querySelector(`.ant-picker-cell[title="${wanted}"]`);
      if (!el) return "missing";
      if (/disabled/.test(el.className)) return "disabled";
      el.setAttribute("data-autopub", "day");
      return "ok";
    }, date);
    if (day !== "missing") break;
    const next = await page.evaluate(() => {
      const button = [...document.querySelectorAll(".ant-picker-header-next-btn")].find(el => el.getClientRects().length);
      if (!button) return false;
      button.setAttribute("data-autopub", "next-month");
      return true;
    });
    if (!next) break;
    await page.click('[data-autopub="next-month"]', { label: "翻到下个月" });
  }
  if (day === "disabled") throw new Error(`定时日期不可选：${date}`);
  if (day !== "ok") throw new Error("找不到定时日期");
  await page.click('[data-autopub="day"]', { label: "选择定时日期" });
  const marked = await page.evaluate(({ hour, minute }) => {
    const dropdown = [...document.querySelectorAll(".ant-picker-dropdown")].find(el => el.getClientRects().length && /确定/.test(el.innerText || ""));
    const columns = [...(dropdown?.querySelectorAll(".ant-picker-time-panel-column") || [])];
    const cell = (column, text) => [...(column?.querySelectorAll(".ant-picker-time-panel-cell") || [])].find(el => el.innerText.trim() === text);
    const hourCell = cell(columns[0], hour);
    const minuteCell = cell(columns[1], minute);
    const ok = [...(dropdown?.querySelectorAll("button") || [])].find(el => el.innerText.trim() === "确定" && el.getClientRects().length);
    if (!hourCell || !minuteCell || !ok) return false;
    hourCell.setAttribute("data-autopub", "hour");
    minuteCell.setAttribute("data-autopub", "minute");
    ok.setAttribute("data-autopub", "time-ok");
    hourCell.scrollIntoView({ block: "center" });
    minuteCell.scrollIntoView({ block: "center" });
    return true;
  }, { hour, minute });
  if (!marked) throw new Error("定时时间面板不完整");
  await page.click('[data-autopub="hour"]', { label: "选择定时小时" });
  await page.click('[data-autopub="minute"]', { label: "选择定时分钟" });
  await page.click('[data-autopub="time-ok"]', { label: "确定定时时间" });
  pickerValue = await waitFor(() => page.evaluate(selector => {
    const value = window.__ap.query(selector)?.value?.trim();
    return value || null;
  }, picker), "定时输入框回读");
  if (pickerValue !== localValue) throw new Error(`定时回读不一致：期望 ${localValue}，实际 ${pickerValue} (${pickerZone})`);
  const mode = await page.evaluate(() => {
    const timed = [...document.querySelectorAll("label.ant-radio-wrapper")].find(el => el.innerText.trim() === "定时发布");
    const immediate = [...document.querySelectorAll("label.ant-radio-wrapper")].find(el => el.innerText.trim() === "立即发布");
    return { timed: !!timed?.querySelector("input")?.checked, immediate: !!immediate?.querySelector("input")?.checked };
  });
  if (!mode.timed || mode.immediate) throw new Error("定时发布没有保持选中");
}
async function readForm(savedCover) {
  const raw = await page.evaluate(({ description, picker, visibilityLabels, tagCount }) => {
    const item = label => window.__ap.all("label").find(el => el.innerText.replace(/\s/g, "").startsWith(label))?.parentElement;
    const selected = root => [...(root?.querySelectorAll("label,span") || [])].find(el => el.querySelector?.("input:checked,.ant-radio-checked,[aria-checked='true']") || /wrapper-checked|is-checked/.test(el.className));
    const permission = selected(item("查看权限"))?.innerText?.replace(/\s/g, "") || "";
    const visibility = Object.keys(visibilityLabels).find(key => permission.includes(visibilityLabels[key].replace(/\s/g, "")));
    const declaration = item("作者声明")?.innerText || "";
    const aiDeclared = /内容为AI生成/.test(declaration) ? true : /为作品添加补充说明/.test(declaration) ? false : null;
    const when = item("发布时间");
    const selectedWhen = selected(when)?.innerText?.replace(/\s/g, "") || "";
    const timed = selectedWhen.includes("定时发布");
    const time = timed ? (window.__ap.query(picker)?.value?.trim() || null) : null;
    const syncLabels = window.__ap.all("label,span").filter(el => el.getClientRects().length && /同步/.test(el.innerText) && el.innerText.trim().length < 24);
    const syncOn = syncLabels.some(el => {
      const box = el.querySelector("input") || el.parentElement?.querySelector("input");
      return box?.checked || /checked|is-checked/.test(el.className);
    });
    const placeRow = item("添加地点");
    const chosen = [...(placeRow?.querySelectorAll(".ant-select-selection-item") || [])].map(el => el.innerText.trim()).filter(text => text && !/请选择|请输入/.test(text));
    const placeInput = window.__ap.all("input").find(el => el.getClientRects().length && /地点|位置/.test(el.placeholder || ""));
    const same = window.__ap.all("label.ant-checkbox-wrapper").find(el => el.innerText.trim() === "作品展示在同城页");
    const sameCity = same ? !!same.querySelector("input")?.checked : null;
    return { caption: window.__ap.query(description)?.innerText || "", visibility, aiDeclared,
      timed, time, syncOn, syncCount: syncLabels.length, place: chosen.join("") || placeInput?.value?.trim() || "", sameCity };
  }, { description, picker, visibilityLabels, tagCount: P.tags.length });
  const parsed = splitCaption(raw.caption, P.tags.length);
  if (raw.syncOn) throw new Error("同步到其他 App 未能关闭");
  if (raw.sameCity !== false) throw new Error(raw.sameCity === null ? "找不到作品展示在同城页" : "同城页仍勾选");
  const sync = raw.syncCount && raw.syncOn ? "开启" : "关闭";
  const location = raw.place;
  let scheduleAt = null;
  if (P.scheduleAt) {
    if (raw.time !== civil(scheduled, pickerZone)) throw new Error(`定时回读不一致：${raw.time}`);
    const offset = Date.parse(civil(scheduled, pickerZone).replace(" ", "T") + ":00Z") - scheduled;
    scheduleAt = civil(Date.parse(raw.time.replace(" ", "T") + ":00Z") - offset, beijing);
  } else if (raw.time && raw.timed) throw new Error("未要求定时却选中了定时发布");
  const cover = P.cover ? (savedCover ? "custom" : null) : undefined;
  return { title: parsed.title, desc: parsed.desc, tags: parsed.tags, aiDeclared: raw.aiDeclared,
    visibility: raw.visibility, scheduleAt, location, sync, sameCity: false, ...(P.cover ? { cover } : {}) };
}
async function clearSameCity() {
  const state = await page.evaluate(() => {
    const boxes = window.__ap.all("label.ant-checkbox-wrapper").filter(el => el.innerText.trim() === "作品展示在同城页" && el.getClientRects().length);
    if (boxes.length !== 1) return boxes.length;
    const input = boxes[0].querySelector("input");
    if (!input?.checked) return "off";
    boxes[0].scrollIntoView({ block: "center" });
    boxes[0].setAttribute("data-autopub", "same-city");
    return "on";
  });
  if (state !== "on" && state !== "off") throw new Error("找不到作品展示在同城页");
  if (state === "on") await page.click('[data-autopub="same-city"]', { label: "取消同城页展示" });
  await waitFor(() => page.evaluate(() => {
    const box = window.__ap.all("label.ant-checkbox-wrapper").find(el => el.innerText.trim() === "作品展示在同城页");
    return box && !box.querySelector("input")?.checked ? true : null;
  }), "同城页已取消勾选");
}
async function clickFormButton(text, label) {
  const found = await page.evaluate(wanted => {
    const root = document.querySelector("[class*='edit-section-btns']");
    const target = [...(root?.querySelectorAll("div") || [])].find(el => String(el.className).includes("_button") && el.innerText.trim() === wanted && el.getClientRects().length);
    if (!target) return false;
    target.scrollIntoView({ block: "center" });
    target.setAttribute("data-autopub", "form-btn");
    return true;
  }, text);
  if (!found) throw new Error(`找不到「${text}」`);
  checkTime();
  await page.click('[data-autopub="form-btn"]', { label });
  await page.evaluate(() => document.querySelector('[data-autopub="form-btn"]')?.removeAttribute("data-autopub"));
}
async function resumeBanner() {
  return page.evaluate(() => {
    const bar = [...document.querySelectorAll("[class*='draft-bar']")].find(el => el.getClientRects().length && /继续编辑/.test(el.innerText || ""));
    return !!bar;
  });
}
async function readDraftCaption() {
  const end = Math.min(deadline, Date.now() + 8000);
  let seenAt = 0;
  while (Date.now() < end) {
    await check();
    const value = await page.evaluate(selector => {
      const el = document.querySelector(selector);
      if (!el) return null;
      return (el.innerText || "").replace(/[\u200b\ufeff]/g, "").replace(/\u00a0/g, " ").trim();
    }, description);
    if (value) return value;
    if (value === "") {
      if (!seenAt) seenAt = Date.now();
      if (Date.now() - seenAt >= 5000) return "";
    }
    await boundedSleep(300);
  }
  checkTime();
  throw new Error("等待超时：核对草稿描述");
}
async function verifyAccount() {
  accountPage = await task.newPage();
  let nickname = "";
  try {
    await gotoSafe(accountPage, homeUrl, deadline);
    nickname = await waitFor(() => accountPage.evaluate(() => {
      const names = [...document.querySelectorAll(".user-info-name")].map(el => el.innerText.trim()).filter(Boolean);
      return names.length === 1 ? names[0] : null;
    }), "首页账号昵称", 30000);
  } finally {
    try { await accountPage.close(); } catch { /* 任务结束时也会关 */ }
    accountPage = null;
  }
  const ok = !!nickname && (!P.expectedNickname || nickname === P.expectedNickname);
  filled.account = ok ? "ok" : "mismatch";
  checkNickname(nickname);
  if (!ok) throw Object.assign(new Error("首页账号无法核对或不符，未发送"), { accountMismatch: true });
}
async function discard() {
  if (!uploaded || attempted || (!isLive() && !P.title.startsWith("autopub-dryrun-"))) throw new Error("非本次未提交上传，禁止清理");
  draftLeft = true;
  checkTime();
  for (let attempt = 0; attempt < 3; attempt++) {
    const open = await page.evaluate(() => {
      const modal = [...document.querySelectorAll(".ant-modal")].find(el => el.getClientRects().length && /封面截取|上传封面/.test(el.innerText || ""));
      if (!modal) return false;
      const close = modal.querySelector(".ant-modal-close, [class*='modal-close']");
      close?.setAttribute("data-autopub", "modal-x");
      return true;
    });
    if (!open) break;
    const closable = await page.evaluate(() => !!document.querySelector('[data-autopub="modal-x"]'));
    checkTime();
    if (closable) {
      await page.click('[data-autopub="modal-x"]', { label: "关闭封面弹窗" });
    } else await page.keyboard.press("Escape");
    await boundedSleep(300);
  }
  if (!await page.evaluate(selector => !!document.querySelector(selector), description)) {
    if (!await resumeBanner()) {
      const state = await openUpload();
      if (state === "empty") {
        draftLeft = false;
        await capture("after-leave");
        return;
      }
      if (state !== "resume") throw new Error("无法确认草稿槽，未删除");
    }
    checkTime();
    await page.click("[class*='edit-btn']", { label: "核对续编草稿描述" });
  }
  const text = await readDraftCaption();
  await capture("draft-title");
  if (!text.startsWith(P.title)) throw new Error("续编描述不等于本次标题，未删除");
  await clickFormButton("取消", "取消并离开表单");
  await waitFor(async () => await resumeBanner() ? true : null, "取消后的继续编辑提示", 15000);
  let gone = false;
  for (let attempt = 0; attempt < 3 && !gone; attempt++) {
    const marked = await page.evaluate(() => {
      const button = [...document.querySelectorAll("button")].find(el => el.innerText.trim() === "放弃" && el.getClientRects().length && el.offsetWidth > 0);
      if (!button) return false;
      button.setAttribute("data-autopub", "drop");
      return true;
    });
    if (!marked) throw new Error("找不到放弃");
    checkTime();
    await page.click('[data-autopub="drop"]', { label: "放弃已核对的本次草稿" });
    const end = Math.min(deadline, Date.now() + 5000);
    while (Date.now() < end && !gone) {
      gone = !await resumeBanner();
      if (!gone) await boundedSleep(300);
    }
    checkTime();
  }
  if (!gone) throw new Error("等待超时：测试草稿提示消失");
  await capture("after-leave");
  draftLeft = false;
}
async function run() {
  assertLiveAllowed();
  requireNickname();
  if (typeof P.desc !== "string") throw new Error("发布参数无效");
  const caption = checkCaption(P.title, P.desc, P.tags, P.limits);
  if (!["dry-run", "live"].includes(P.mode) || !__path.isAbsolute(P.video) || (P.cover && !__path.isAbsolute(P.cover)) ||
      P.aiDeclared !== true || !Object.hasOwn(visibilityLabels, P.visibility)) throw new Error("发布参数无效");
  if (P.scheduleAt && (!Number.isFinite(scheduled) || civil(scheduled, beijing) !== P.scheduleAt || scheduled <= Date.now())) {
    throw new Error("定时必须为未来的北京时间 YYYY-MM-DD HH:MM");
  }
  if (!isLive() && !P.title.startsWith("autopub-dryrun-")) throw new Error("演练标题必须以 autopub-dryrun- 开头，否则无法安全清理");
  if (await openUpload() === "resume") throw Object.assign(new Error("检测到既有草稿提示，未开始上传"), { draftBlocked: true });
  const headerName = await page.evaluate(() => {
    const names = [...document.querySelectorAll(".user-info-name")].map(el => el.innerText.trim()).filter(Boolean);
    return names.length === 1 ? names[0] : "";
  });
  if (P.expectedNickname && headerName !== P.expectedNickname) {
    throw Object.assign(new Error("页面昵称无法核对或与本人账号不符，未发送"), { accountMismatch: true });
  }
  if (P.notAfter && Date.now() > P.notAfter) throw new Error("定时迟到超过 30 分钟，未点击发布");
  const uploadEnd = Math.min(deadline, Date.now() + 600000);
  await check();
  await page.setInputFiles(videoInput, [P.video]);
  uploaded = true;
  let uploadDeadline = uploadEnd;
  while (Date.now() < uploadDeadline) {
    const scan = await watchUploadScan(page, { sleep, shot, clip, fs: __fs, now: () => Date.now(), needScanFile: NEED_SCAN, killAt: P.killAt });
    shots.push(...scan.shots);
    if (scan.appeared) {
      deadline = Math.min(cleanupLimit, Date.now() + 12 * 60000);
      uploadDeadline = Math.min(deadline, Date.now() + 600000);
    }
    const state = await uploadState();
    if (state === "failed") throw new Error("视频上传失败");
    if (state === "done") break;
    await boundedSleep(800);
  }
  if (await uploadState() !== "done") throw new Error("视频上传超时");
  checkTime();
  deadline = Math.min(cleanupLimit, Date.now() + 8 * 60000);
  await dismissNoise();
  await page.click(description, { label: "聚焦作品描述" });
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await page.keyboard.insertText(caption);
  await page.keyboard.press("Escape");
  await capture("description");
  const savedCover = await setCover();
  await declareAI();
  await capture("declaration");
  await clickExact(visibilityLabels[P.visibility], "选择作品可见范围");
  await clearSameCity();
  await schedule();
  await check();
  filled = await readForm(savedCover);
  await capture("filled");
  const expected = { title: P.title, desc: P.desc?.trim() || "", tags: P.tags, visibility: P.visibility,
    aiDeclared: true, scheduleAt: P.scheduleAt || null, location: "", sync: "关闭", sameCity: false };
  for (const key of Object.keys(expected)) {
    if (JSON.stringify(expected[key]) !== JSON.stringify(filled[key])) throw new Error(`表单回读不一致：${key}`);
  }
  if (P.cover && filled.cover !== "custom") throw new Error("表单回读不一致：cover");
  await verifyAccount();
  evidence = { url: (await page.url()).split("?")[0], message: "发布前字段回读一致" };
  if (!isLive()) {
    await discard();
    evidence.message += draftLeft ? "，草稿未清掉" : "，离开后上传页无继续编辑提示";
    return { ok: true, status: "dry_run_filled" };
  }
  await check();
  const current = await readForm(savedCover);
  if (current.location !== "" || current.sync !== "关闭" || current.sameCity !== false) throw new Error("位置、同步或同城设置变化，拒绝发布");
  assertLiveAllowed();
  if (P.notAfter && Date.now() > P.notAfter) throw new Error("定时迟到超过 30 分钟，未点击发布");
  const publishButtons = await page.evaluate(() => {
    const root = document.querySelector("[class*='edit-section-btns']");
    const buttons = [...(root?.querySelectorAll("div") || [])].filter(el => String(el.className).includes("_button") && el.innerText.trim() === "发布" && el.getClientRects().length);
    if (buttons.length === 1) buttons[0].setAttribute("data-autopub", "publish");
    return buttons.length;
  });
  if (publishButtons !== 1) throw new Error("发布按钮不唯一，未点击");
  attempted = true;
  await page.click('[data-autopub="publish"]', { label: "提交一次作品发布" });
  evidence = await waitFor(() => page.evaluate(() => {
    const manage = location.pathname.includes("/article/manage/video");
    const success = /发布成功|定时发布设置成功|已提交/.test(window.__ap.text());
    return manage || success ? { url: location.origin + location.pathname, message: manage ? "已跳转作品管理" : "发布成功" } : null;
  }), "发布成功证据", 45000);
  await capture("submitted");
  return { ok: true, status: "submitted" };
}

let result, handed = false;
try {
  result = await run();
} catch (error) {
  if (error.scan) shots.push(...error.shots);
  handed = humanControl(error);
  let needsUser = error.needsUser || handed;
  if (!needsUser) {
    try { await check(); } catch (err) {
      handed = humanControl(err);
      needsUser = err.needsUser || handed;
      if (needsUser) error = err;
    }
  }
  result = needsUser
    ? { ok: false, status: "needs_user", attempted, reason: error.scan ? "快手上传扫码验证" : error.message }
    : { ok: false, status: attempted ? "unknown" : "failed", error: error.message, accountMismatch: error.accountMismatch };
  if (error.draftBlocked) result.draftBlocked = true;
  if (!handed) {
    try { await capture(result.status); } catch (err) {
      handed = humanControl(err);
      if (handed) result = { ok: false, status: "needs_user", attempted, reason: err.message };
      else result.shotError = err.message;
    }
  }
  if (uploaded && !attempted && (handed || result.status === "needs_user" || error.accountMismatch)) draftLeft = true;
  if (!handed && !needsUser && uploaded && !attempted && draftLeft === null && !error.draftBlocked) {
    deadline = Math.min(cleanupLimit, Math.max(deadline, Date.now() + 90000));
    try { await discard(); } catch (err) {
      handed = humanControl(err);
      if (err.needsUser || handed) result = { ok: false, status: "needs_user", attempted, reason: err.message };
      result.cleanupError = err.message;
      if (draftLeft !== false) draftLeft = true;
    }
  }
}
emit({ ...result, attempted, filled, draftLeft, evidence, scheduleRange, pickerZone, pickerValue, shots });
if (!handed) {
  if (result.status === "needs_user") await task.handOff();
  else await task.finish({ keep: [] });
}
