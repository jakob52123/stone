import { esc, ic } from './ui.js';

const base = '/api/wb/retro/';
const time = iso => new Date(Date.parse(iso) + 8 * 3600000).toISOString().slice(0, 19);
const platforms = { douyin: '抖音', kuaishou: '快手', tencent: '视频号', bilibili: 'B 站', xiaohongshu: '小红书' };
const icon = (act, name, label) => `<button type="button" class="icon" data-retro="${act}" title="${label}" aria-label="${label}">${ic(name, 14)}</button>`;
function card(w) {
  const status = w.checkpoints.map(c => c.state === 'read' ? `${c.age} 已读` :
    `+${c.hours}h ${c.state === 'missing' ? '缺数' : time(c.dueAt).slice(5, 16).replace('T', ' ')}`).join(' · ');
  return `<!-- 原型 reportCard · OpenBot AttachmentCards 文件卡 -->
    <div class="fileCard reportCard">
      <button data-retro="report" title="${esc(w.title)} · ${esc(time(w.publishedAt).replace('T', ' '))} 发出"><span class="docIcon">MD</span>
        <span class="fileTitle"><strong class="cut">${esc(w.title)} · ${esc(w.platformName)}</strong><small>${esc(status)}</small></span>
      </button>${icon('download', 'download', '下载复盘报告')}${icon('report', 'open', '打开复盘报告')}
    </div>`;
}
function reportView(w, page) {
  const { report, title, meta, values, dropLabel } = page;
  const footer = [w.type, w.version, w.skills?.join('、'), w.cost && `成本 ${w.cost}`].filter(Boolean).join(' · ');
  const readings = values.map((v, i) => `<div class="row" data-testid="report-reading" data-age="${page.checkpoints[i].hours}h" data-missing="${+!page.checkpoints[i].reading}">
    <strong>${esc(v.value)}</strong><span class="muted small">${esc(v.label.split('，')[0])}</span></div>`).join('');
  const section = (q, label, text, before = '') => text || before ? `<section data-testid="report-section" data-q="${q}"><h3>${label}</h3>${before}${text ? `<p>${esc(text)}</p>` : ''}</section>` : '';
  return `<!-- 原型 showReport · OpenBot FilePreviewPanel 侧栏 / Orca markdown-preview、StatCard、CodexUsagePane -->
    <div class="row pageTitle">${ic('file', 14)}<span class="cut grow">${esc(w.title)}-复盘.md</span>${icon('close', 'x', '关闭')}</div>
    <div class="settingsBody scroll reportBody grow" data-testid="report-view">
      <h2>${esc(title)}</h2><p class="muted small" data-testid="report-meta">${esc(meta)}</p>
      ${section('hypothesis', '假设', w.hypothesis)}
      ${section('enough', '数据', !report.dataEnough && page.sources.length ? '样本不足' : '', `<div class="readingStack">${readings}</div>`)}
      ${section('drop', '掉点', dropLabel)}${section('next', '下条实验', page.nextLabel)}
      ${footer ? `<footer class="muted small">${esc(footer)}</footer>` : ''}
    </div>`;
}
function editor(w, projects) {
  const options = (entries, current) => entries.map(([k, label]) =>
    `<option value="${esc(k)}"${k === current ? ' selected' : ''}>${esc(label)}</option>`).join('');
  const input = (name, label, attr = '', value = w?.[name]) => `<label class="col">${label}<input class="field" name="${name}" value="${esc(value ?? '')}" ${attr}></label>`;
  return `<!-- 原型 OpenBot AgentSettingsPanel / T3 设置页编辑器 -->
    <div class="row pageTitle"><span class="grow">${w ? '作品信息' : '登记作品'}</span>${icon('back', 'x', '取消')}</div>
    <form class="scroll settingsBody" data-work="${esc(w?.id ?? '')}" autocomplete="off">
      ${input('title', '作品名')}
      ${w ? `<p class="muted small">${esc(w.platformName)} · ${esc(time(w.publishedAt).replace('T', ' '))}（北京时间）<br>${esc(w.url)}</p>` : `
        <label class="col">平台<select class="field" name="platform" required><option value="">请选择</option>${options(Object.entries(platforms))}</select></label>
        ${input('url', '作品链接', 'required inputmode="url"')}
        ${input('publishedAt', '发布（北京时间）', 'type="datetime-local" step="1" required')}`}
      ${input('hypothesis', '假设')}
      ${input('type', '片型')}${input('version', '版本')}${input('skills', 'Skill 组合', '', w?.skills?.join('、'))}
      ${input('cost', '成本')}
      ${projects.length ? `<label class="col">分镜所在项目<select class="field" name="projectId"><option value="">不指定</option>${options(projects.map(p => [p.id, p.name]), w?.projectId)}</select></label>` : ''}
      <div class="row approvalButtons"><button type="button" data-retro="back">取消</button><button class="mainAction">保存</button></div>
    </form>`;
}

export async function mount(el, ctx) {
  const host = document.createElement('section');
  host.className = 'botView wbRetro';
  host.innerHTML = `<!-- 工作台原型 Bot 对话、报告文件卡和右侧预览；复用 workbench.css 的主题和布局 -->
    <div class="col grow">
      <header class="botHead row"><strong>复盘 Bot</strong><button class="pillButton end" data-retro="new">登记作品</button></header>
      <div class="botFeed scroll grow"><div class="botLane"></div></div>
    </div>
    <aside class="botSettings col" hidden></aside><input type="file" hidden accept=".json,.csv,application/json,text/csv">`;
  el.replaceChildren(host);
  const $ = selector => host.querySelector(selector);
  const panel = $('aside'), feed = $('.botLane'), picker = $('input[type=file]');
  const get = id => ctx.api('GET', `${base}report?workId=${encodeURIComponent(id)}`);
  let works = [], projects = [], current, importing, revision = 0, busy = false;
  const alert = error => { if (host.parentNode) ctx.toast(error.message); };
  function open(html) {
    panel.innerHTML = html;
    panel.hidden = false;
    panel.querySelector('input')?.focus();
  }
  function close() {
    revision++;
    panel.hidden = true;
    panel.replaceChildren();
  }
  async function show(work) {
    if (!work) return close();
    const rev = ++revision, data = await get(work.id);
    if (rev !== revision) return;
    current = work;
    open(reportView(work, data));
  }
  async function refresh(id) {
    const rev = ++revision;
    const data = await ctx.api('GET', base + 'works');
    if (rev !== revision) return;
    works = data.works; projects = data.projects;
    feed.innerHTML = (data.gaps.length ? `<p class="muted">缺数 · ${data.gaps.length}</p>` : '') + works.map(w => `
      <section data-work="${esc(w.id)}">
        ${card(w)}
        <div class="row approvalButtons"><button data-retro="edit">补充信息</button><button data-retro="import" class="mainAction" title="JSON / CSV">导入快照</button></div>
      </section>`).join('');
    await show(works.find(w => w.id === id || w.url === id) ?? works.find(w => w.checkpoints.some(c => c.state === 'read')) ?? works[0]);
  }
  async function save(name, data) {
    busy = true;
    try {
      const result = await ctx.api('POST', base + name, data);
      await refresh(result.work?.id || data.workId);
      if (name === 'snapshots') ctx.toast(`已导入 ${result.snapshots.length} 条读数`);
    } finally { busy = false; }
  }
  host.addEventListener('click', async e => {
    const button = e.target.closest('[data-retro]');
    if (!button || busy) return;
    const work = works.find(w => w.id === button.closest('[data-work]')?.dataset.work);
    try {
      switch (button.dataset.retro) {
        case 'new': case 'edit': revision++; open(editor(work, projects)); break;
        case 'back': await show(current); break;
        case 'close': close(); break;
        case 'report': await show(work); break;
        case 'import': importing = work.id; picker.click(); break;
        case 'download': {
          const { report } = await get(work.id), a = document.createElement('a');
          a.href = URL.createObjectURL(new Blob([report.markdown], { type: 'text/markdown;charset=utf-8' }));
          a.download = `${work.title}-复盘.md`; a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 1000);
          break;
        }
      }
    } catch (err) { alert(err); }
  });
  host.addEventListener('submit', async e => {
    e.preventDefault();
    if (busy) return;
    const data = Object.fromEntries(new FormData(e.target));
    try {
      if (e.target.dataset.work) {
        const work = works.find(w => w.id === e.target.dataset.work);
        Object.assign(data, { id: work.id, url: work.url, platform: work.platform, publishedAt: work.publishedAt });
      }
      await save('works', data);
    } catch (err) { alert(err); }
  });
  picker.addEventListener('change', async () => {
    const file = picker.files[0], workId = importing;
    picker.value = '';
    if (!file || busy) return;
    busy = true;
    try {
      if (file.size > 131072) throw Error('快照过大');
      const data = await file.text();
      if (host.parentNode) await save('snapshots', { workId, data });
    } catch (err) { alert(err); } finally { busy = false; }
  });
  try { await refresh(ctx.workUrl); } catch (err) { alert(err); }
  return () => { revision++; host.remove(); };
}
