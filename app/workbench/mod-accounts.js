import { $, $$, esc, readError, skeleton } from './ui.js';
import { shortError } from './auth.js';
import { time } from '/app.js';

const base = '/api/wb/accounts/';
export const needsLogin = account => account.status !== '正常';

function platformRow(account, error = '') {
  const { name, nickname, platform, status } = account;
  const action = needsLogin(account) ? `<small class="accountStatus">${esc(status === '尚未检查' ? '未检查' : status)}</small>
    <button class="outline" data-login="${esc(platform)}" data-testid="account-login">登录</button>` : '';
  return `<div class="row"><span class="platformName">${esc(name)}</span>
    <span class="grow cut" title="${esc(nickname)}">${esc(nickname)}</span>${action}</div>
    ${error ? `<small role="alert">${esc(error)}</small>` : ''}`;
}

function works(title, items, relative) {
  if (!items.length) return '';
  return `<h3>${title}</h3>${items.map(item => {
    const { jobId, cover, name, title, at, state, reportId } = item;
    const stamp = time(at, state ? '—' : '立即');
    const detail = reportId ? `role="link" tabindex="0" data-report="${esc(reportId)}"` : '';
    return `<div class="memoRow row accountWork" data-job="${esc(jobId)}" ${detail}>
      ${cover ? `<img data-resource="${esc(cover)}" alt="">` : ''}
      <span class="grow cut" title="${esc(title)}">${esc(title)}<small>${esc(name)}</small></span>
      <time title="${stamp}" ${at ? `datetime="${esc(at)}"` : ''}>${state && at ? relative(Date.parse(at)) : stamp}</time>
      ${state ? `<small data-result="${esc(state)}">${esc(state)}</small>` : ''}</div>`;
  }).join('')}`;
}

function failure(message) {
  const text = String(message || '').replace(/^[a-z]+\s+/, '');
  if (/昵称不(?:符|一致)/.test(text)) return '昵称不符';
  if (/昵称/.test(text)) return '昵称未核实';
  if (/扫码/.test(text)) return '需要扫码';
  if (/验证|核验/.test(text)) return '需要验证';
  if (/草稿|续编/.test(text)) return '草稿待核对';
  if (/^[\u4e00-\u9fff]{2,7}$/.test(text)) return text;
  return shortError(text, '核对失败');
}

export function mount(el, ctx) {
  const read = () => ctx.api('GET', base + 'view');
  let disposed = false;
  async function load() {
    el.innerHTML = skeleton();
    try {
      const { identity, platforms, upcoming, recent } = await read();
      if (disposed) return;
      ctx.accountIndicator(platforms);
      el.innerHTML = `<section class="memo accounts" data-testid="accounts-view"><div class="col grow">
        <div class="pageTitle row"><span class="cut">${esc(identity || '账号')}</span></div>
        <div class="memoList grow scroll">
          ${platforms.length ? '<h3>平台号</h3>' : ''}
          ${platforms.map(a => `<div class="memoRow accountPlatform" tabindex="-1" data-platform="${esc(a.platform)}">${platformRow(a)}</div>`).join('')}
          ${works('排期', upcoming, ctx.relative)}${works('已发', recent, ctx.relative)}
        </div></div></section>`;
      for (const row of $$('[data-report]', el)) {
        row.onclick = () => ctx.openReport(row.dataset.report);
        row.onkeydown = event => { if (event.key === 'Enter') row.click(); };
      }
      for (const account of platforms) {
        const row = $(`[data-platform="${account.platform}"]`, el);
        row.onclick = event => {
          const button = event.target.closest('[data-login]');
          if (button && !button.disabled) void login(row, button, account);
        };
        if (account.platform === ctx.platform) {
          row.scrollIntoView({ block: 'nearest' });
          row.focus({ preventScroll: true });
        }
      }
    } catch (err) { if (!disposed) readError(el, '加载失败', err, load); }
  }
  async function login(row, button, account) {
    button.disabled = true;
    button.textContent = '登录中';
    $('[role=alert]', row)?.remove();
    const { platform } = account;
    let error;
    try {
      const { id } = await ctx.api('POST', base + 'login', { platform });
      const deadline = Date.now() + 180000;
      while (!disposed) {
        await new Promise(resolve => setTimeout(resolve, 500));
        if (disposed) return;
        const task = await ctx.api('GET', '/api/tasks/' + id);
        if (task.status === 'done') break;
        if (task.status === 'failed') throw Error(task.error);
        if (Date.now() >= deadline) throw Error('超时');
      }
    } catch (err) { error = err.message; }
    if (disposed) return;
    try {
      const { platforms } = await read();
      if (disposed) return;
      ctx.accountIndicator(platforms);
      const updated = platforms.find(a => a.platform === platform);
      if (!updated) row.remove();
      else {
        Object.assign(account, updated);
        const reason = error || updated.reason;
        row.innerHTML = platformRow(updated, needsLogin(updated) && reason ? failure(reason) : '');
      }
    } catch (err) {
      if (!disposed) row.innerHTML = platformRow(account, failure(error || err.message));
    }
    if (!disposed) ctx.refreshPatrol();
  }
  void load();
  return () => { disposed = true; };
}
