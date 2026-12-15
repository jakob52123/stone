const root = '/api/wb/copy/';
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
const base = path => path?.split('/').at(-1) || '';
const credit = info => info?.authors?.length ? ` · ${esc(info.authors.join('、'))}` : '';
const svg = (d, n = 12) => `<svg aria-hidden="true" width="${n}" height="${n}" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
const pen = svg('M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7M18.375 2.625a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4Z',16);
const shield = svg('M12 2L3 6v5q0 7 9 11 9-4 9-11V6zM10 9a2 2 0 1 1 3 2l-1 1v1M12 16h.01');
const labels = {public:'公开', friends:'好友可见', private:'仅自己可见'};
const button = (action, text, cls = 'outline', reason = '') => `<button type="button" class="${cls}" data-action="${action}" data-testid="platform-${action}" ${reason ? `disabled title="${esc(reason)}"` : ''}>${text}</button>`;
const field = (key, label, content) => `<dt>${label}</dt><dd data-testid="platform-field" data-field="${key}">${content}</dd>`;
const input = (name, label, value, placeholder = '') => field(name, label, `<input class="field" name="${name}" aria-label="${label}" value="${esc(value)}" placeholder="${esc(placeholder)}">`);
const select = (key, label, value, options) => field(key, label, `<select class="field" name="${key}" aria-label="${label}">${Object.entries(options).map(([v, text]) => `<option value="${esc(v)}" ${value === v ? 'selected' : ''}>${esc(text)}</option>`).join('')}</select>`);
const tagsText = (platform, tags) => tags.map(t => platform === 'bilibili' ? t : '#' + t).join(platform === 'bilibili' ? '、' : ' ');

function editor(p, categories, cover) {
  const { category, tid, shortTitle } = p.platformExtra;
  const options = { '':'—', ...Object.fromEntries(categories.map(c => [c,c])) };
  if (tid) options[tid] = `tid ${tid}`;
  return `<dl class="publishFields">
    ${input('title','标题',p.title)}
    ${field('desc','正文',`<textarea class="field" name="desc" aria-label="正文">${esc(p.desc)}</textarea>`)}
    ${input('tags','话题',p.tags.join(' '))}
    ${p.platform === 'bilibili' ? select('category','分区',category ?? String(tid ?? ''),options) : ''}
    ${p.platform === 'tencent' ? input('shortTitle','短标题',shortTitle) : ''}
    ${field('cover','封面',`<div class="platformActions row"><span title="${esc(cover)}">${esc(base(cover))}</span>${button('cover','选择封面')}${cover ? button('clear','移除') : ''}</div>`)}
    ${select('visibility','可见性',p.visibility,labels)}
    ${input('scheduleAt','北京时间',p.scheduleAt,'YYYY-MM-DD HH:MM')}
  </dl><div class="platformActions row">${button('cancel','取消')}${button('save','保存','primary')}</div>`;
}

function issue(text) {
  if (/首句重复/.test(text)) return '首句重复';
  if (/话题重复/.test(text)) return '话题重复';
  if (/定时已过/.test(text)) return '定时已过';
  if (/回读/.test(text)) return '回读不符';
  if (/敏感/.test(text)) return '敏感题材';
  if (/禁词|绝对化/.test(text)) return '用语：' + text.split('：').at(-1).slice(0, 5);
  if (/分区/.test(text)) return '未选分区';
  const field = ['短标题','标题','正文','话题','封面','描述'].find(s => text.includes(s)) || '文案';
  if (/超过|超出/.test(text)) return field + '超限';
  if (/至少|不足/.test(text)) return field + '不足';
  if (/非空/.test(text)) return field + '缺失';
  return field + '无效';
}
function detail(p, state, handoff, privateMedia) {
  const { platform, coverInfo, readback } = p;
  const checks = p.checks.map(issue);
  const { category, tid } = p.platformExtra;
  const thumb = coverInfo.thumbnail ? `<img ${privateMedia ? 'data-resource' : 'src'}="${esc(coverInfo.thumbnail)}" alt="封面">` : '';
  const tags = `${p.tags.length} 个（${p.tagsMin ? p.tagsMin + '～' : '上限 '}${p.tagsMax}）· ${tagsText(platform, p.tags)}`;
  const reason = [...checks, ...(!state.videoHash ? ['未选成片'] : [])].join('\n');
  const shown = readback ? [['标题',readback.title],['正文',readback.desc],['话题',tagsText(platform,readback.tags)],
    ...(platform === 'tencent' ? [['短标题',readback.shortTitle]] : [])] : p.preview;
  return `<dl class="publishFields">
    ${p.account ? field('account','账号',esc(p.account)) : ''}
    ${field('title','标题',esc(p.title))}${field('desc','正文',esc(p.desc))}${field('tags','话题',esc(tags))}
    ${platform === 'bilibili' ? field('category','分区',esc(category || (tid ? 'tid ' + tid : '待选'))) : ''}
    ${platform === 'tencent' ? field('shortTitle','短标题',esc(p.platformExtra.shortTitle ?? p.shortTitle)) : ''}
    ${field('cover','封面',p.cover ? `<div class="row">${thumb}<span title="${esc(p.cover)}">${esc(base(p.cover))}${credit(coverInfo)}</span></div>` : '平台默认')}
    ${field('ai','AI 标识','已勾选')}${field('visibility','可见性',labels[p.visibility])}
    ${field('scheduleAt','定时',p.scheduleAt ? esc(p.scheduleAt) + ' 北京时间' : '不定时')}
    ${shown.length ? field('shown',readback ? '平台回读' : '本地预估',`<span data-testid="platform-truncated">${shown.map(([k,v]) => `${k}：「${esc(v)}」`).join('\n')}</span>`) : ''}
  </dl>
  ${checks.map(text => `<p class="problem" data-testid="platform-problem" role="alert">${esc(text)}</p>`).join('')}
  ${p.warnings.map(text => `<p class="warnText">${esc(issue(text))}</p>`).join('')}
  <div class="row platformActions">
    ${p.state === 'draft' ? `<span class="row warnText">${shield}待核准</span>` : ''}
    ${button('edit','编辑')}${p.state !== 'returned' ? button('return','退回') : ''}
    ${p.state === 'draft' ? button('approve','核准','primary',reason) : ''}
    ${p.state === 'approved' ? p.enabled ? button('spec','导出 spec','primary',reason) : button('spec','导出 spec','primary','未启用') : ''}
  </div>
  ${handoff ? `<dl class="publishFields" role="status">${field('path','文件',esc(handoff.path))}</dl>` : ''}`;
}

export async function mount(el, ctx) {
  const projectId = el.dataset.projectId || ctx.projectId;
  if (!projectId) throw Error('请先选择项目');
  const lane = document.createElement('div');
  lane.className = 'wbCopy lane';
  el.replaceChildren(lane);
  let state, editing, cover, busy = false, disposed = false, handoff;
  const expanded = new Map();
  const load = () => ctx.api('GET',root + 'state?projectId=' + encodeURIComponent(projectId));
  function row(p) {
    const id = p.platform, n = p.checks.length;
    const open = expanded.get(id) ?? (n > 0 && !!(p.title || p.desc || p.tags.length) || !state.revision && id === 'douyin');
    expanded.set(id, open);
    const status = {draft:p.readback ? '已回读' : '本地草稿', returned:'已退回', approved:'已核准 ' + p.approvedAt?.slice(-5)}[p.state];
    return `<!-- T3 TimelinePendingApprovalRow / WorkLog；原型 platformRow、FeedbackRequestCard、ComposerPendingApprovalActions -->
    <section class="platform" role="group" data-testid="platform-row" data-platform="${id}" data-state="${p.state}" data-version="${p.version}">
      <button class="row platformHead" data-action="toggle" data-testid="platform-toggle" aria-expanded="${open}"><span>${pen}</span><span class="grow cut">${p.name} · ${esc(p.title || '待填写')}</span>${n ? `<span class="problem" data-testid="platform-check">${n} 处要改</span>` : ''}<span>v${p.version}</span><span>${status}</span>${svg('m9 18 6-6-6-6')}</button>
      <div class="platformBody col" ${open ? '' : 'hidden'}>${editing === id ? editor(p,state.categories,cover) : detail(p,state,handoff?.platform === id && handoff,ctx.privateMedia)}</div>
    </section>`;
  }
  function render() {
    if (disposed) return;
    const video = state.video ? `<span title="${esc(state.video)}">${esc(base(state.video))}${credit(state.videoInfo)}${state.videoHash ? '' : '（不可用）'}</span>` : '';
    lane.innerHTML = `<!-- Orca native-chat / T3 TimelineAssistantRows -->
      <div class="answer row platformActions">${video}${button('video',state.video ? '换成片' : '选择成片')}</div>` + Object.values(state.drafts).map(row).join('');
  }
  async function click(event) {
    const btn = event.target.closest('[data-action]');
    if (!btn || busy || disposed) return;
    const section = btn.closest('.platform'), id = section?.dataset.platform, action = btn.dataset.action;
    if (action === 'toggle') {
      const open = !expanded.get(id);
      expanded.set(id,open);
      btn.setAttribute('aria-expanded',open);
      section.querySelector('.platformBody').hidden = !open;
      return;
    }
    if (editing && (editing !== id || !['cover','clear','cancel','save'].includes(action))) return ctx.toast('文案未保存');
    busy = true;
    lane.inert = true;
    try {
      const post = (op,data) => ctx.api('POST',root + op,{projectId,revision:state.revision,...data});
      const pick = async kind => { const f = await ctx.pick(kind); return f?.path || f; };
      if (action === 'cover' || action === 'clear') {
        if (action === 'cover') {
          const path = await pick('image');
          if (!path) return;
          cover = path;
        } else cover = null;
        // Only replace this field: the other controls may contain unsubmitted edits.
        const temp = document.createElement('div');
        temp.innerHTML = editor(state.drafts[id],state.categories,cover);
        section.querySelector('[data-field=cover]').replaceWith(temp.querySelector('[data-field=cover]'));
        return;
      }
      if (action === 'edit') { editing = id; cover = state.drafts[id].cover; }
      else if (action === 'cancel') editing = null;
      else if (action === 'spec') handoff = {platform:id,...await post('spec',{platform:id})};
      else {
        if (action === 'video') {
          const video = await pick('video');
          if (!video) return;
          state = await post('save',{video});
        } else if (action === 'save') {
          const val = name => section.querySelector(`[name="${name}"]`).value;
          const tags = val('tags').trim().split(/\s+/).filter(Boolean).map(t => t.replace(/^[#＃]/,''));
          const draft = { title:val('title'), desc:val('desc'), tags, cover, visibility:val('visibility'), scheduleAt:val('scheduleAt').trim() || null, platformExtra:{} };
          if (id === 'bilibili' && val('category')) draft.platformExtra = /^\d+$/.test(val('category')) ? {tid:Number(val('category'))} : {category:val('category')};
          if (id === 'tencent' && val('shortTitle')) draft.platformExtra.shortTitle = val('shortTitle');
          state = await post('save',{drafts:{[id]:draft}});
          editing = null;
        } else state = await post(action,{platform:id});
        handoff = null;
      }
      render();
    } catch (err) {
      if (!editing || err.message.includes('请重新查看')) {
        try { state = await load(); handoff = null; editing = null; render(); }
        catch (reloadError) { return ctx.toast(reloadError.message); }
      }
      ctx.toast(err.message);
    } finally { busy = false; lane.inert = false; }
  }
  state = await load();
  render();
  lane.addEventListener('click',click);
  return () => { disposed = true; lane.removeEventListener('click',click); lane.remove(); };
}
