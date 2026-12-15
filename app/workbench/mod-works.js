import { esc, ic, labels, logo } from './ui.js';

const ROOT = '/api/wb/works/';
const verdict = { rejected: '已拒绝', returned: '已退回' };
const age = iso => {
  const date = new Date(iso), now = new Date();
  const minutes = Math.floor((now - date) / 60000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟`;
  const days = Math.round((now.setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 86400000);
  return days ? `${days} 天` : date.toTimeString().slice(0, 5);
};
function choice(w, privateMedia) {
  const lines = [w.project !== w.title && w.project, w.version && `定稿 v${w.version}`, verdict[w.decision] || w.question];
  return `<button class="workChoice" role="option" aria-selected="false" data-testid="pick-option" data-work="${esc(w.projectId)}">
    ${w.thumbnail ? `<img data-testid="pick-thumb" alt="" ${privateMedia ? 'data-resource' : 'src'}="${esc(w.thumbnail)}" draggable="false">` : ''}
    <span class="col grow"><strong class="cut">${esc(w.title)}</strong>${lines.filter(Boolean).map(line => `<span class="cut">${esc(line)}</span>`).join('')}</span>
    <time datetime="${esc(w.updatedAt)}" title="${esc(new Date(w.updatedAt).toLocaleString())}">${age(w.updatedAt)}</time></button>`;
}
function rows(pack, removable) {
  return `<dl class="handoffList">${pack.included.map((item, i) => {
    const content = item.title ? `<details><summary>${esc(item.title)}</summary><div class="draftText">${esc(item.text)}</div></details>` : `<span>${esc(item.text)}</span>`;
    const remove = removable && item.id !== 'scope' ? `<button class="icon" data-remove="${i}" aria-label="移除${esc(item.title || item.text)}" title="移除">${ic('x', 14)}</button>` : '';
    return `<div data-testid="handoff-item"><dt>${esc(item.label)}</dt><dd>${content}${remove}</dd></div>`;
  }).join('')}</dl>`;
}
function card(input, pack, busy) {
  const key = input.toAgent, target = esc(Object.hasOwn(labels, key) ? labels[key] : key);
  return `<!-- T3 FeedbackRequestCard / HandoffRequestCard；删项沿用 T3 附件移除按钮 -->
    <section class="handoff" data-testid="handoff-card" data-state="pending" tabindex="-1">
      <header><h3 class="row">${Object.hasOwn(labels, key) ? logo(key, 14) : ''}交给 ${target}</h3></header>
      ${rows(pack, true)}<footer class="row"><button class="muted" data-testid="handoff-cancel">取消</button>
      <button class="primary" data-testid="handoff-confirm" ${busy ? 'disabled' : ''}>交给 ${target}</button></footer>
    </section>`;
}

// Mount in the owning pane, not a global modal. The cleanup function also exposes the two entry points.
export async function mount(el, ctx) {
  const root = document.createElement('div');
  root.className = 'wb-works';
  el.replaceChildren(root);
  let revision = 0, disposed = false;
  const post = (name, body) => ctx.api('POST', ROOT + name, body);
  const valid = rev => rev === revision && !disposed;
  const busy = () => !!ctx.isBusy?.();
  async function run(fn) {
    if (disposed || root.inert) return;
    const rev = ++revision;
    root.inert = true;
    try { await fn(rev); }
    catch (e) { if (valid(rev)) ctx.toast(e.message); }
    finally { if (valid(rev)) root.inert = false; }
  }
  function stopped(projectId, result) {
    const decision = verdict[result.decision] || verdict[result.receipts.find(r => verdict[r.status])?.status];
    const wait = result.action === 'wait';
    const title = decision || (wait ? '已受理' : '回执未确认');
    root.innerHTML = `<!-- Orca NativeChatApprovalCard；原型 receipt-banner / taskNotice -->
      <div class="notice taskNotice" role="alert" data-testid="receipt-banner">${ic('triangleAlert', 12)}<strong>${title}</strong>
      <div class="taskActions">${decision ? '' : '<button class="outline" data-testid="receipt-check">查回执</button>'}<button class="muted">返回</button></div></div>`;
    const check = root.querySelector('.outline');
    if (check) check.onclick = () => resume(projectId);
    root.querySelector('button.muted').onclick = recent;
  }
  function resume(projectId) {
    return run(async rev => {
      const result = await post('resume', { projectId });
      if (!valid(rev)) return;
      if (result.action !== 'continue') return stopped(projectId, result);
      // Receipts can contain prior account/authorization details. Never prefill them.
      await ctx.openSession(projectId, { resume: true });
    });
  }
  function recent() {
    return run(async rev => {
      const { candidates } = await ctx.api('GET', ROOT + 'recent');
      if (!valid(rev)) return;
      root.innerHTML = `<!-- Orca NativeChatPickerParts / AiVaultSessionRow / palette-session-age -->
        <section class="banner workList" data-testid="pick-list" role="listbox" aria-label="最近作品"><h3>最近作品 · ${candidates.length}</h3>
        ${candidates.map(w => choice(w, ctx.privateMedia)).join('')}</section>`;
      const options = [...root.querySelectorAll('.workChoice')];
      options.forEach((option, index) => {
        option.onclick = () => resume(option.dataset.work);
        option.onfocus = option.onmouseenter = () => options.forEach(o => o.setAttribute('aria-selected', String(o === option)));
        option.onkeydown = e => {
          if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
          e.preventDefault();
          options[(index + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length].focus();
        };
      });
    });
  }
  function show(input, pack) {
    root.innerHTML = card(input, pack, busy());
    root.querySelector('[data-testid=handoff-cancel]').onclick = () => {
      root.replaceChildren();
      if (ctx.onCancel) ctx.onCancel(); else recent();
    };
    for (const button of root.querySelectorAll('[data-remove]')) {
      button.onclick = () => {
        const id = pack.included[Number(button.dataset.remove)].id;
        return handoff({ ...input, omit: [...input.omit, id] });
      };
    }
    root.querySelector('.primary').onclick = () => run(async rev => {
      const latest = await post('handoff', input);
      if (!valid(rev)) return;
      if (busy() || JSON.stringify(pack) !== JSON.stringify(latest)) {
        show(input, latest);
        ctx.toast(busy() ? '运行中' : '材料已变更');
        return;
      }
      const files = latest.included.filter(r => r.refId).map(r => ({ id: r.refId, name: r.text, path: r.path }));
      await ctx.openSession(input.projectId, { agent: input.toAgent, text: latest.prompt, files, baseHash: latest.baseHash });
      if (!valid(rev)) return;
      const name = key => esc(Object.hasOwn(labels, key) ? labels[key] : key);
      root.innerHTML = `<details class="activity" data-testid="handoff-card" data-state="done"><summary>${ic('check', 14)}${name(input.fromAgent)} → ${name(input.toAgent)} · 交了 ${latest.included.length} 样${ic('right', 14)}</summary>${rows(latest, false)}</details>`;
    });
  }
  function handoff({ projectId, fromAgent, toAgent, selectedRefs = [], scope, omit = [] }) {
    const input = { projectId, fromAgent, toAgent, selectedRefs: [...selectedRefs], scope, omit: [...omit] };
    return run(async rev => {
      const pack = await post('handoff', input);
      if (valid(rev)) show(input, pack);
    });
  }
  const cleanup = () => { disposed = true; root.remove(); };
  await (ctx.handoff ? handoff(ctx.handoff) : recent());
  return Object.assign(cleanup, { recent, resume, handoff });
}
