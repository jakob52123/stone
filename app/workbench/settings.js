import { $, $$, ic, readError, say, skeleton } from './ui.js';
import { mount as acp } from './mod-acp.js';

// Orca v1.4.304 sidebar/chrome/SidebarToolbar.tsx and SidebarSettingsHelpMenu.tsx.
export function help({ native, send, openExternal }) {
  const popup = document.createElement('dialog');
  popup.className = 'wbHelp';
  popup.setAttribute('aria-label', '帮助');
  popup.innerHTML = `<button class="option" value="docs">${ic('book', 14)}使用说明${ic('externalLink', 12)}</button>
    ${native ? `<button class="option" value="log">${ic('file', 14)}日志</button>` : ''}`;
  popup.onclick = e => {
    const item = e.target.closest('button');
    if (!item && e.target !== popup) return;
    popup.close();
    if (item?.value === 'log') send('revealLog');
    if (item?.value === 'docs') openExternal('https://github.com/jakob52123/stone#readme');
  };
  popup.onclose = () => popup.remove();
  document.body.append(popup);
  popup.showModal();
}

// T3 settingsLayout.tsx: SettingsSection / SettingsRow. The shell owns native switch values.
export function mount(host, ctx) {
  const { native, send, nativeState, api } = ctx;
  host.innerHTML = `<div class="pageTitle row">设置</div><div class="scroll grow"><div class="settingsLayout">
    ${native ? `<section class="settingsRow row">外观<div class="end appearance row">${
      [['system', '跟随系统'], ['light', '浅'], ['dark', '深']].map(([key, name]) =>
        `<button data-theme-choice="${key}">${name}</button>`).join('')
    }</div></section>` : ''}
    <button class="settingsRow row" data-do="memory" data-testid="settings-memory">记忆<span class="end">${ic('right', 14)}</span></button>
    <div class="agents"></div>
    ${native ? '<label class="settingsRow row">开机启动<input class="end" role="switch" type="checkbox" disabled></label>' : ''}
    <section class="pauseSetting"></section>
  </div></div>`;
  const sync = () => {
    if (!native) return;
    for (const b of $$('[data-theme-choice]', host)) {
      b.setAttribute('aria-pressed', String(b.dataset.themeChoice === nativeState.appearance));
      b.onclick = () => send('appearance', { value: b.dataset.themeChoice });
    }
    const login = $('input', host);
    login.disabled = typeof nativeState.loginItem !== 'boolean';
    login.checked = !!nativeState.loginItem;
    login.onchange = () => {
      const on = login.checked;
      login.checked = !!nativeState.loginItem;
      send('loginItem', { on });
    };
  };
  sync();
  window.addEventListener('wb-native', sync);
  void acp($('.agents', host), ctx);
  const pause = $('.pauseSetting', host);
  async function load() {
    pause.innerHTML = skeleton(1);
    try {
      const { pausedAll } = await api('GET', '/api/summary');
      pause.innerHTML = '<label class="settingsRow row">暂停发布<input class="end" role="switch" type="checkbox"></label>';
      const input = $('input', pause);
      input.checked = pausedAll;
      input.onchange = async () => {
        const paused = input.checked;
        if (!paused && !confirm('恢复发布？')) { input.checked = true; return; }
        input.disabled = true;
        try {
          const result = await api('POST', '/api/pause-all', { paused });
          input.checked = result.pausedAll;
          if (result.inFlight) say('任务进行中', 'warning');
          ctx.refreshPatrol();
        } catch (error) {
          say(ctx.shortError(error.message), 'error');
          await load(); // Read back; never resubmit an ambiguous switch change.
        } finally { input.disabled = false; }
      };
    } catch (error) { readError(pause, '加载失败', error, load); }
  }
  void load();
  return () => window.removeEventListener('wb-native', sync);
}
