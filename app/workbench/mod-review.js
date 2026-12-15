const ROOT = '/api/wb/review/';
const esc = s => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const pad = n => String(n).padStart(2, '0');
export function reviewStamp(t) {
  const ticks = Math.round(t * 10);
  return `${pad(Math.floor(ticks / 600))}:${pad(Math.floor(ticks / 10) % 60)}.${ticks % 10}`;
}
const needsSkill = notes => notes.some(n => n.kind === 'storyboard');
const taskLabel = notes => needsSkill(notes) ? '重选 Skill' : '返剪';
const opinion = n => `[${reviewStamp(n.t)}] ${n.text}${n.kind === 'storyboard' ? ' · 重选 Skill' : ''}`;
export function prefill(v) {
  const notes = v.result.notes;
  return [`${v.name} · v${v.v} · ${taskLabel(notes)}`, ...notes.map(opinion),
    '仅改标记时间点'].join('\n');
}
const icons = {
  play: 'M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z',
  pause: 'M6 4h4v16H6zM14 4h4v16h-4z',
  pin: 'M20 10c0 5-7 12-8 12S4 15 4 10a8 8 0 1 1 16 0M15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
};
const icon = name => `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="${icons[name]}"/></svg>`;
const toggle = (key, choices, selected) => `<div class="reviewToggle">${choices.map(([value, label]) => `<button type="button" data-${key}="${value}" aria-pressed="${value === selected}">${label}</button>`).join('')}</div>`;
const line = (n, remove = false) => `<div class="row"><button data-seek="${n.t}">${reviewStamp(n.t)} · ${esc(n.text)}${n.kind === 'storyboard' ? ' · 改分镜' : ''}</button>${remove ? `<button data-remove="${n.id}" aria-label="删除 ${reviewStamp(n.t)} 的意见">×</button>` : ''}</div>`;
const channelName = { app: '应用内', external: '外部渠道' };

export async function mount(el, ctx) {
  const host = document.createElement('section');
  host.className = 'review col grow';
  host.tabIndex = -1;
  el.replaceChildren(host);
  const $ = selector => host.querySelector(selector);
  const controller = new AbortController();
  const drafts = new Map();
  let projectId = el.dataset.project || ctx.projectId, state, version, video, rate = 1, busy = false;
  const toast = message => ctx.toast(message);
  const read = () => ctx.api('GET', ROOT + 'state?projectId=' + encodeURIComponent(projectId));
  const dispose = () => { controller.abort(); video?.pause(); host.remove(); };
  const latest = () => state.versions.at(-1);
  const editable = () => version && version === latest() && version.video && !version.result && !version.conflict;
  const draft = () => drafts.get(version.round) || { text: '', kind: 'edit' };
  const setDraft = changes => drafts.set(version.round, { ...draft(), ...changes });
  function post(action, body) {
    const target = action === 'version' ? { base: latest()?.round ?? null } :
      { v: version.v, hash: version.hash, round: version.round, revision: version.revision };
    return ctx.api('POST', ROOT + action, { projectId, ...target, ...body });
  }
  async function run(fn) {
    if (busy) return;
    busy = true;
    host.inert = true;
    try { await fn(); } catch (e) {
      const message = ctx.shortError?.(e.message) || '操作失败';
      if ($('dialog[open]')) $('dialog [role=alert]').textContent = message;
      else toast(message);
    } finally { busy = false; host.inert = false; }
  }

  // T3 AlertDialog / prototype showReviewConfirm. No global ids or key handlers.
  function dialog(title, fields, action, accept) {
    video?.pause();
    const d = document.createElement('dialog');
    d.className = 'dialog';
    d.setAttribute('aria-label', title);
    d.innerHTML = `<!-- T3 AlertDialog --><form class="col"><div class="dialogBody"><h2>${esc(title)}</h2>${fields}<div role="alert"></div></div>
      <footer class="dialogFoot row"><button type="button" class="outline">再看看</button><button class="primary">${action}</button></footer></form>`;
    host.append(d);
    d.onclose = () => d.remove();
    d.querySelector('.outline').onclick = () => d.close();
    d.querySelector('form').onsubmit = e => {
      e.preventDefault();
      run(async () => { await accept(new FormData(e.target)); d.close(); });
    };
    d.showModal();
    return d;
  }

  function register() {
    const previous = latest();
    if (drafts.get(previous?.round)?.text.trim()) return toast('意见未保存');
    const options = state.videos.filter(a => a.id !== previous?.assetId).map(a =>
      `<option value="${esc(a.id)}">${esc(a.name)}${a.author ? ' · ' + esc(a.author) : ''}</option>`).join('');
    const d = dialog(`登记 v${state.versions.length + 1}`, `<label>整片<select class="field" required name="assetId"><option value="">—</option>${options}</select></label>
      ${ctx.pick ? '<button type="button" class="outline" data-pick>选择文件</button>' : ''}
      ${previous ? '<label>改了哪儿<textarea required class="field" name="changes"></textarea></label>' : ''}
      <label class="row"><input name="compressed" type="checkbox">压缩预览</label>`, '登记', async form => {
      const changes = (form.get('changes') || '').split('\n').filter(s => s.trim());
      state = await post('version', { changes, assetId: form.get('assetId'), compressed: form.has('compressed') });
      show(latest(), 0);
    });
    const pick = d.querySelector('[data-pick]');
    if (pick) pick.onclick = () => run(async () => {
      const file = await ctx.pick('attachment');
      if (!file) return;
      const path = file.path || file;
      if (typeof path !== 'string' || !/\.(mp4|mov|m4v|webm)$/i.test(path)) throw Error('请选择本地视频');
      const { asset } = await ctx.api('POST', '/api/wb/assets/collect', { kind: 'file', project: projectId, path });
      const select = d.querySelector('select');
      select.add(new Option(asset.name, asset.id, true, true));
    });
  }

  function revision(v) {
    if (!v.video) return toast('视频已变更');
    if (!ctx.openSession) return toast('会话不可用');
    return ctx.openSession(projectId, prefill(v), { pickSkills: needsSkill(v.result.notes) });
  }
  function decide(channel, verdict) {
    const resolving = version.conflict;
    const notes = resolving ? version.results[channel].notes : version.notes;
    const pass = verdict === 'pass';
    const title = resolving ? `采用${channelName[channel]}？` : pass ? `确认 v${version.v} 通过？` : `v${version.v} · 本轮 ${notes.length} 条意见`;
    dialog(title, '', pass ? '通过' : '返剪', async () => {
      state = await post(resolving ? 'resolve' : 'result', { channel, verdict });
      show(latest(), video.currentTime);
      if (version.result?.verdict === 'revise') await revision(version);
    });
  }

  function inspector() {
    const v = version, writable = editable(), notes = v.result?.notes || v.notes;
    const changes = v.changes.length ? `<details class="reviewChanges" open><summary>改了哪儿</summary>${v.changes.map(n => line(n)).join('')}</details>` : '';
    let body = v.author ? `<div class="small muted">${esc(v.author)}</div>` : '';
    body += changes;
    if (v.conflict) {
      body += `<div class="reviewBanner" role="alert">结果冲突</div>`;
      for (const r of Object.values(v.results)) {
        body += `<div class="reviewChanges">${r.notes.map(n => line(n)).join('')}<button class="outline" data-choose="${r.channel}">${channelName[r.channel]} · ${r.verdict === 'pass' ? '通过' : taskLabel(r.notes)}</button></div>`;
      }
    } else {
      if (notes.length) body += `<div class="reviewChanges"><div class="small muted">${v === latest() ? '本轮' : 'v' + v.v + ' 意见'}</div>${notes.map(n => line(n, writable)).join('')}</div>`;
      if (writable) {
        body += `<button class="pin">${icon('pin')}<span></span></button>
          <textarea class="field" aria-label="整片意见 v${v.v}" maxlength="4020" placeholder="意见"></textarea>
          <div class="row reviewSubmit">${toggle('kind', [['edit','纯剪辑'],['storyboard','改分镜']], draft().kind)}
          <button class="end" data-pass>通过</button><button class="primary end" data-save></button></div>`;
      } else if (v.video && v === latest() && v.result?.verdict === 'revise') {
        body += `<button class="primary end" data-revise>${taskLabel(notes)}</button>`;
      }
    }
    $('.reviewInspector').innerHTML = body;
    if (writable) {
      const area = $('textarea');
      area.value = draft().text;
      area.onfocus = () => video.pause();
      area.oninput = () => { setDraft({ text: area.value }); submitButtons(); };
      $('.pin').onclick = pin;
      submitButtons();
    }
    draw();
    markers();
  }
  function submitButtons() {
    const typing = !!draft().text.trim(), notes = version.notes;
    $('[data-pass]').hidden = typing || !notes.length;
    $('[data-save]').textContent = typing ? '记下' : notes.length ? taskLabel(notes) : '通过';
    $('[data-save]').disabled = !video.readyState || !!video.error;
    $('[data-pass]').disabled = $('[data-save]').disabled;
  }
  function pin() {
    video.pause();
    if (!editable()) return;
    const area = $('textarea');
    const code = `[${reviewStamp(video.currentTime)}] `;
    if (!area.value.trim() || /^\[\d+:[0-5]\d\.\d\]\s*$/.test(area.value)) area.value = code;
    else if (!/^\[?\d+:[0-5]\d/.test(area.value)) area.value = code + area.value;
    area.oninput();
    area.focus();
    area.setSelectionRange(area.value.length, area.value.length);
    area.scrollIntoView({ block: 'nearest' });
  }
  function updateNote(remove) {
    video.pause();
    return run(async () => {
      const d = draft();
      state = await post('note', remove ? { remove } : { ...d, time: reviewStamp(video.currentTime) });
      version = latest();
      if (!remove) drafts.delete(version.round);
      inspector();
      if ($('[data-save]')) $('[data-save]').scrollIntoView({ block: 'nearest' });
    });
  }

  function draw() {
    const t = video.currentTime, dur = video.duration || version.duration || 0;
    const stamp = reviewStamp(t);
    $('time').textContent = `${stamp} / ${reviewStamp(dur)}`;
    $('.reviewFill').style.width = `${dur ? 100 * t / dur : 0}%`;
    const seek = $('.reviewSeek');
    seek.setAttribute('aria-valuenow', t);
    seek.setAttribute('aria-valuemax', dur);
    seek.setAttribute('aria-valuetext', stamp);
    if ($('.pin span')) $('.pin span').textContent = `记在 ${stamp} · v${version.v}`;
  }
  function markers() {
    const dur = video.duration || version.duration;
    if (!dur) return;
    const container = $('.reviewMarks');
    container.replaceChildren();
    for (const n of [...version.changes, ...(version.result?.notes || version.notes)]) {
      if (n.t > dur) continue;
      const b = document.createElement('button');
      b.title = `${reviewStamp(n.t)} · ${n.text}`;
      b.dataset.seek = n.t;
      b.dataset.kind = n.kind ? 'note' : 'change';
      b.style.left = `${100 * n.t / dur}%`;
      container.append(b);
    }
  }
  function seek(t) {
    if (video.readyState) video.currentTime = Math.max(0, Math.min(video.duration, t));
    draw();
  }
  function play() {
    if (!video.paused) return video.pause();
    host.focus({ preventScroll: true });
    video.play().catch(e => { if (e.name !== 'AbortError') toast('无法播放'); });
  }
  async function loadVideo(node, resource, t, resume = false) {
    // The host signs each stream. A later Range request may outlive its URL.
    const requested = Date.now();
    function error() {
      if (node !== video || !host.isConnected) return;
      if (Date.now() - requested > 45000) return loadVideo(node, resource, node.currentTime, !node.paused);
      $('.reviewStage [role=alert]').textContent = '无法播放';
      if (editable()) submitButtons();
    }
    node.onerror = error;
    node.onloadedmetadata = () => {
      if (node !== video) return;
      node.playbackRate = rate;
      seek(t); markers();
      if (editable()) submitButtons();
      if (resume) play();
    };
    try {
      const { url } = await ctx.api('POST', '/api/resource-url', { path: resource });
      if (node === video && !controller.signal.aborted) node.src = url;
    } catch { error(); }
  }
  function show(v, time = 0) {
    video?.pause();
    version = v;
    if (!v) {
      host.innerHTML = `<header class="docHead row">${esc(state.project.name)}<button class="end" data-register>登记整片</button></header>`;
      return;
    }
    const { versions } = state;
    const status = !v.video ? '视频已变更' : v.approved ? '已通过' : v.result ? '已返剪' : '只读';
    const banner = !editable() && !v.conflict ? `<div class="reviewBanner small">v${v.v} · ${status}</div>` : '';
    host.innerHTML = `<!-- Orca EditorPanelHeader / EditorViewToggle / ExternalFileChangeBanner；T3 ThreadHandoffBanner -->
      <header class="docHead row"><span class="muted cut">${esc(state.project.name)}</span><span class="cut" title="${esc(v.name)}">${esc(v.name)}</span>
        <span class="grow"></span>
        ${versions.length > 1 ? toggle('version', versions.map(x => [x.v, `v${x.v}`]), v.v) : ''}
        ${v === latest() && !v.conflict ? '<button data-register>登记新版</button>' : ''}</header>${banner}
      <!-- 原型 renderReviewPlayer / renderReviewInspector，Orca MediaViewer；改动在整片之前，播放只由用户触发 -->
      <div class="reviewBody grow"><aside class="reviewInspector col scroll"></aside><div class="col reviewPlayer">
        <div class="reviewStage grow"><div class="reviewFrame"><video playsinline preload="metadata"></video><span role="alert"></span></div></div>
        <footer class="reviewControls col"><div class="row"><button data-play>${icon('play')}播放</button>
        <div class="reviewSeek" role="slider" tabindex="0" aria-label="整片进度" aria-valuemin="0"><div class="reviewFill"></div><div class="reviewMarks"></div></div>
        <time></time></div>${toggle('rate', [[0.5,'0.5×'],[1,'1×']], rate)}</footer></div></div>`;
    const node = video = $('video');
    inspector();
    node.ontimeupdate = () => { if (video === node) draw(); };
    node.onplay = node.onpause = () => {
      if (video === node) $('[data-play]').innerHTML = node.paused ? icon('play') + '播放' : icon('pause') + '暂停';
    };
    const slider = $('.reviewSeek');
    const scrub = e => {
      const r = slider.getBoundingClientRect();
      seek(node.duration * (e.clientX - r.left) / r.width);
    };
    let resume;
    slider.onpointerdown = e => {
      if (e.button || e.target.closest('button') || !node.readyState) return;
      slider.setPointerCapture(e.pointerId);
      resume = !node.paused;
      node.pause(); scrub(e);
    };
    slider.onpointermove = e => { if (slider.hasPointerCapture(e.pointerId)) scrub(e); };
    slider.onlostpointercapture = () => { if (resume && node === video) play(); };
    if (v.video) loadVideo(node, v.video, time);
    else $('[data-play]').disabled = true;
  }

  host.onclick = e => {
    if (busy || e.target.closest('dialog')) return;
    const b = e.target.closest('button');
    if (!b) { if (e.target === video) play(); return; }
    const d = b.dataset;
    if ('register' in d) return register();
    if ('version' in d && +d.version !== version.v) show(state.versions[+d.version - 1], video.currentTime);
    if ('play' in d) play();
    if ('seek' in d) { video.pause(); seek(+d.seek); }
    if ('rate' in d || 'kind' in d) {
      const key = 'rate' in d ? 'rate' : 'kind';
      for (const x of b.parentElement.children) x.setAttribute('aria-pressed', x === b);
      if (key === 'rate') video.playbackRate = rate = +d.rate;
      else { setDraft({ kind: d.kind }); $('textarea').focus(); }
    }
    if ('remove' in d) updateNote(d.remove);
    if ('save' in d) {
      if (draft().text.trim()) updateNote();
      else decide('app', version.notes.length ? 'revise' : 'pass');
    }
    if ('pass' in d) decide('app', 'pass');
    if ('choose' in d) decide(d.choose, version.results[d.choose].verdict);
    if ('revise' in d) run(async () => {
      // An external decision may have arrived while this pane was open.
      const fresh = await read();
      const current = fresh.versions.at(-1);
      if (current.round !== version.round || current.conflict || !current.video) {
        state = fresh;
        return show(current, video.currentTime);
      }
      await revision(current);
    });
  };
  host.onkeydown = e => {
    if (!video || busy || e.isComposing || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey ||
        e.target.isContentEditable || e.target.closest('input,textarea,select,dialog')) return;
    if (e.key === ' ') { e.preventDefault(); if (!e.repeat) pin(); }
    if (['ArrowLeft','ArrowRight'].includes(e.key)) { e.preventDefault(); seek(video.currentTime + (e.key === 'ArrowLeft' ? -5 : 5)); }
  };
  document.addEventListener('visibilitychange', () => { if (document.hidden) video?.pause(); }, { signal: controller.signal });
  // Recheck a submitted round on return from another channel, without polling
  // or interrupting ongoing playback and unsent drafts in other panes.
  window.addEventListener('focus', async () => {
    const prev = version;
    if (!prev?.result || prev.choice || prev !== latest() || busy || !video.paused || $('dialog[open]')) return;
    try {
      const fresh = await read();
      if (controller.signal.aborted || busy || prev !== version || !video.paused || $('dialog[open]')) return;
      const current = fresh.versions.at(-1);
      if (current.round !== prev.round || current.conflict || current.video !== prev.video) {
        state = fresh;
        show(current, video.currentTime);
      }
    } catch (e) { if (!controller.signal.aborted) toast(e.message); }
  }, { signal: controller.signal });
  async function start(id) {
    projectId = id;
    state = await read();
    show(ctx.version ? state.versions.find(v => v.v === ctx.version) : latest());
  }
  await run(async () => {
    if (projectId) return start(projectId);
    const { projects } = await ctx.api('GET', ROOT + 'state');
    if (projects.length === 1) return start(projects[0].id);
    host.innerHTML = projects.length ? `<div class="reviewInspector col">${projects.map(p => `<button data-project="${esc(p.id)}">${esc(p.name)}</button>`).join('')}</div>` : '';
    for (const button of host.querySelectorAll('[data-project]')) button.onclick = () => run(() => start(button.dataset.project));
  });
  return dispose;
}
