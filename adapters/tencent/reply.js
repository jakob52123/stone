const task = await taskSpace(SPACE_NAME);
const page = (await task.pages())[0];
const shots = [];
let attempted = false, typed = false, account;
async function capture(name) {
  if (P.shotDir) shots.push(await page.screenshot({ path: __path.join(P.shotDir, `tencent-reply-${name}.png`) }));
}
async function inspect(step, clearingForHandoff = false) {
  if (step === 'send') {
    assertLiveAllowed();
    if (!isLive() || attempted) throw new Error('拒绝非 live 或重复发送');
    attempted = true;
  }
  return page.evaluate(({ step, postId, commentId, text, account, clearingForHandoff }) => {
    function inspectRow() {
    const d = document.querySelector('wujie-app')?.shadowRoot;
    const cleanup = clearingForHandoff && ['clear','empty','cancel'].includes(step);
    if (!cleanup && [document, d].some(root => root?.querySelector('iframe[src*="captcha" i],iframe[src*="verify" i]')?.offsetWidth)) return { reason: '需要人工验证' };
    const prompts = [document, d].flatMap(root => [...(root?.querySelectorAll('.weui-desktop-dialog__wrp,[role=dialog],.login,.login-wrap,.weui-desktop-toast,.verify-wrap,.captcha') || [])])
      .filter(e => e.offsetWidth).map(e => e.innerText).join('\n');
    const reason = /login|qrconnect/i.test(location.pathname) || document.querySelector('iframe[src*="qrconnect"]') || /扫码登录|登录已过期/.test(document.body.innerText)
      ? '视频号需要登录' : prompts.match(/扫码登录|重新登录|登录失效|实名(?:核验|验证|认证)|验证码|短信验证|安全验证|身份验证|滑块|扫码验证|人机验证|微信扫码/)?.[0];
    if (reason && !cleanup) return { reason };
    if (step === 'guard') return {};
    if (step === 'account') return d?.querySelector('.user-nickname')?.innerText.trim();
    const container = d?.querySelector('.feeds-container');
    const vm = container?.__vue__;
    const feeds = vm?.$parent.commentFeeds;
    if (!Array.isArray(feeds) || vm.loading) return null;
    const i = feeds.findIndex(f => f.objectId === postId);
    if (i < 0) {
      if (vm.noMore) throw new Error('未找到指定作品');
      container.scrollTop = container.scrollHeight;
      return null;
    }
    const item = container.querySelectorAll('.comment-feed-wrap')[i];
    if (!item?.classList.contains('active-feed')) {
      if (step !== 'open') throw new Error('当前作品发生变化');
      item?.click();
      return null;
    }
    const feed = feeds[i];
    const list = d.querySelector('.feed-comment__wrp .scroll-list__wrp');
    const detail = vm.$parent.$parent.$parent;
    if (detail.currentExportId !== feed.exportId || detail.isCommentLoading || !list?.__vue__ || list.__vue__.loading) return null;
    const same = c => c && String(c.commentId ?? c.id) === commentId;
    const matches = feed.commentList.filter(same);
    if (!matches.length && step === 'open' && !list.__vue__.noMore) {
      list.scrollTop = list.scrollHeight;
      return null;
    }
    if (matches.length !== 1) throw new Error('目标评论不存在或不唯一');
    const c = matches[0];
    const me = d.querySelector('.user-nickname')?.innerText.trim() || account;
    if (account && me !== account) throw new Error('视频号昵称发生变化');
    const owned = c => {
      const flags = [c?.isAuthor, c?.isSelf, c?.isOwner];
      const name = c?.nickname || c?.nickName || c?.contact?.nickname;
      if (flags.some(f => f === true || f === 1) || (me && name === me)) return true;
      if (flags.some(f => f === false || f === 0) || (me && name)) return false;
      return null;
    };
    const lists = [c.replyList, c.levelTwoComment, c.replyCommentList].filter(Array.isArray);
    const replies = lists.flat();
    const known = lists.length > 0 || [c.replied, c.hasReplyByAuthor].some(f => [true, false, 1, 0].includes(f));
    if (step === 'confirm') return replies.some(r => owned(r) === true && (r.content ?? r.text) === text);
    if (!known || owned(c) !== false || c.isDeleted || feed.commentClose || c.canReply === false || c.canReply === 0 ||
        c.replied || c.hasReplyByAuthor || replies.some(r => owned(r) !== false)) {
      throw new Error('评论归属不明、已回复或不可回复');
    }
    // Never select by author/text or global button order. Require a unique row bound to this ID.
    const rows = [...list.querySelectorAll('.scroll-list *')].filter(el => {
      const props = el.__vue__?.$props;
      return el.offsetWidth && (same(props?.comment) || same(props?.commentInfo) || same(props?.item) || el.getAttribute('data-comment-id') === commentId);
    });
    const outer = rows.filter(el => !rows.some(other => other !== el && other.contains(el)));
    if (outer.length !== 1) throw new Error('无法唯一定位评论行，已停止');
    const row = outer[0];
    const action = names => {
      const buttons = [...row.querySelectorAll('button,a,[role=button],.tag-inner,span,div')].filter(e =>
        e.offsetWidth && !e.disabled && !/disabled/.test(e.className) && names.includes(e.innerText.trim()));
      const unique = buttons.filter(e => !buttons.some(b => b !== e && e.contains(b)));
      if (unique.length !== 1) throw new Error('评论行操作不唯一或不可用');
      return unique[0];
    };
    const fields = [...row.querySelectorAll('textarea,[contenteditable="true"],[contenteditable=""],input[type=text]')].filter(e => e.offsetWidth);
    if (step === 'open') {
      if (fields.length) throw new Error('已有回复编辑框，拒绝覆盖');
      row.scrollIntoView({ block: 'center' });
      action(['回复']).click();
      return true;
    }
    if (step === 'empty' && !fields.length) return true;
    if (fields.length !== 1) return null;
    const field = fields[0];
    const value = (field.value ?? field.innerText).trim();
    if (step === 'empty') return !value;
    if (step === 'cancel' && !value) { action(['取消']).click(); return true; }
    if (step === 'focus') {
      if (value) throw new Error('回复框非空，拒绝覆盖');
      field.focus();
      return d.activeElement === field;
    }
    if (value !== text) return null;
    if (step === 'clear') {
      field.focus();
      if (field.isContentEditable) {
        const range = document.createRange();
        range.selectNodeContents(field);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      } else field.select();
      return d.activeElement === field;
    }
    if (step === 'send') return action(['发送', '发表回复']);
    return true;
    }
    if (step !== 'send') return inspectRow();
    let button;
    try {
      button = inspectRow();
      if (!button) return { preClick:'评论列表、回复框或内容变化' };
      if (button.reason) return button;
    } catch (e) { return { preClick:e.message, accountMismatch:e.message === '视频号昵称发生变化' }; }
    button.click(); // Errors after this boundary (including a lost receipt) remain unknown.
    return true;
  }, { step, clearingForHandoff, postId: P.postId, commentId: String(P.commentId), text: P.text, account });
}
async function wait(step, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await inspect(step);
    if (value?.reason) throw Object.assign(new Error(value.reason), { reason: value.reason });
    if (value) return value;
    await sleep(400);
  }
  throw new Error(`等待回复步骤超时: ${step}`);
}
async function run() {
  assertLiveAllowed();
  requireNickname();
  if (!P.postId || !P.commentId || !P.text?.trim() || P.text.trim() !== P.text) throw new Error('需指定作品、评论和无首尾空白的回复内容');
  if (isLive()) {
    await gotoSafe(page, 'https://channels.weixin.qq.com/platform');
    account = await wait('account');
    checkNickname(account);
  }
  await gotoSafe(page, 'https://channels.weixin.qq.com/platform/interaction/comment');
  await wait('open', 60000);
  await wait('focus');
  typed = true;
  await page.keyboard.insertText(P.text);
  await wait('filled');
  await capture('filled');
  if (!isLive()) {
    await wait('clear');
    await page.keyboard.press('Backspace');
    await wait('empty');
    typed = false;
    return { ok: true, status: 'dry_run_filled', shots };
  }
  const sent = await inspect('send'); // Once only, including when Ego loses the receipt.
  if (sent?.preClick) {
    attempted = false;
    throw Object.assign(new Error(sent.preClick), {accountMismatch:sent.accountMismatch});
  }
  if (sent?.reason) {
    // A returned guard result is proof the in-page callback exited before the click.
    attempted = false;
    throw Object.assign(new Error(sent.reason), { reason: sent.reason });
  }
  if (sent !== true) throw new Error('无法确认发送');
  await wait('confirm', 25000);
  await capture('replied');
  return { ok: true, status: 'replied', shots };
}
let result;
try {
  result = await run();
} catch (e) {
  const reason = e.reason || (await inspect('guard').catch(() => ({}))).reason;
  result = { ok: false, status: reason ? 'needs_user' : attempted ? 'unknown' : 'failed', attempted, reason, error: e.message, shots, accountMismatch: e.accountMismatch };
  if (reason && typed && !attempted) {
    try {
      if (await inspect('clear', true) === true) await page.keyboard.press('Backspace');
      if (await inspect('empty', true) !== true) throw new Error('清空失败');
      typed = false;
      await inspect('cancel', true).catch(() => {}); // Not all versions offer a cancel button.
    } catch { result.reason += '；回复框留有未发送文字，请删除，勿点发送'; }
  }
  await capture(result.status).catch(err => { result.shotError = err.message; });
}
emit(result);
if (result.status === 'needs_user') await task.handOff();
else await task.finish({ keep: [] });
