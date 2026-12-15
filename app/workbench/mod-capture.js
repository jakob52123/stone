const keep = { 已保存原件: 'original', 引用本地文件: 'local', 仅参考图: 'preview', 仅存出处: 'source' };
const icon = (d, size = 16) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
function node(parent, tag, cls, text = '') {
  const el = document.createElement(tag);
  el.className = cls;
  el.textContent = text;
  parent.append(el);
  return el;
}
// Keep CSP img-src 'self': candidates are JPEG pixels, never live external img URLs.
async function thumbnail(button, encoded) {
  try {
    const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width; canvas.height = bitmap.height;
    canvas.getContext('2d').drawImage(bitmap, 0, 0);
    bitmap.close(); button.prepend(canvas);
  } catch { /* The ordinal, alt and dimensions remain usable. */ }
}

export function mount(el, ctx) {
  const project = ctx.projectId || ctx.project?.id || el.dataset.project || null;
  const folder = project ? ctx.project?.name || ctx.projects?.().find(p => p.id === project)?.name || '当前项目' : '收件箱';
  const box = node(el, 'section', 'wb-capture chat');
  box.innerHTML = `<!-- Orca NativeChatPane / T3 TimelineAssistantRows；prototype.html .lane、gallery、savedCard -->
    <div class="timeline"><div class="lane" aria-live="polite"></div></div>
    <!-- T3 ChatComposer / ComposerControlsBar；Orca 工作区标签 -->
    <form class="dock"><div class="compose"><div class="editor">
      <textarea rows="2" class="prompt" aria-label="收素材" placeholder="链接"></textarea>
    </div><div class="controls row">
      <button type="button" class="icon" aria-label="引用本地文件" title="引用本地文件">${icon('m21 11-8.7 8.7a6 6 0 0 1-8.5-8.5l9.3-9.3a4 4 0 0 1 5.7 5.7L9.5 17a2 2 0 1 1-2.8-2.8l8.6-8.6')}</button>
      <button class="primary send" aria-label="收进素材" title="收进素材" disabled>${icon('M12 19V5m-7 7 7-7 7 7')}</button>
    </div></div><div class="workspace row">${icon('M3 5h7l2 2h9v12H3z', 12)}<span></span></div></form>`;
  const $ = selector => box.querySelector(selector);
  const lane = $('.lane'), input = $('.prompt'), form = $('form'), picker = $('.icon');
  $('.workspace span').textContent = folder;
  let busy = false, choice, disposed = false;
  const scroll = () => { $('.timeline').scrollTop = $('.timeline').scrollHeight; };
  const sync = () => {
    $('.send').disabled = busy || !input.value.trim(); picker.disabled = busy;
    for (const b of lane.querySelectorAll('.images button')) b.disabled = busy;
  };
  function source(parent, url) {
    const u = new URL(url);
    const link = node(parent, 'button', 'source', u.host + (u.pathname === '/' ? '' : u.pathname));
    link.onclick = () => ctx.openExternal(url);
  }
  function render({ asset, status, merged, originIndex = -1 }) {
    const origin = asset.origins.at(originIndex), state = keep[asset.status];
    if (status === 'needs_user' || merged) node(lane, 'div', 'answer', status === 'needs_user' ? '待验证' : '已合并');
    const card = node(lane, 'div', 'saved row');
    card.dataset.testid = 'saved-card'; card.dataset.keep = state;
    if (asset.thumbnail) {
      const zoom = node(card, 'button', 'zoom'); zoom.title = '放大 · ' + asset.name;
      const img = node(zoom, 'img', ''); img.alt = asset.name;
      img.setAttribute(ctx.privateMedia ? 'data-resource' : 'src', asset.thumbnail);
      img.onload = scroll;
      zoom.onclick = () => {
        const modal = node(box, 'dialog', 'lightbox');
        modal.append(img.cloneNode()); modal.onclick = () => modal.close();
        modal.onclose = () => modal.remove(); modal.showModal();
      };
    }
    const facts = node(card, 'div', '');
    const credit = [origin.name || asset.name, origin.source ? new URL(origin.source).hostname : origin.originalPath ? '本机' : '', origin.author];
    node(facts, 'span', 'asset-credit', credit.filter(Boolean).join(' · ')).dataset.testid = 'asset-credit';
    node(facts, 'small', '', asset.status);
    ctx.onCollected?.(asset);
  }
  function choices(data) {
    const mixed = data.items.some(i => i.type === 'video');
    const row = node(lane, 'div', 'images row');
    choice = { selection: data.selection, clear() { row.remove(); } };
    for (const item of data.items) {
      const button = node(row, 'button', '');
      if (item.thumb) thumbnail(button, item.thumb);
      const title = item.alt || (item.type === 'video' ? '视频' : '图片');
      node(button, 'span', '', `${item.index} · ${item.type === 'video' && item.alt ? '视频 · ' : ''}${title}`);
      const dims = item.width && item.height ? `${item.width} × ${item.height}` : '';
      node(button, 'small', '', [dims, item.author].filter(Boolean).join(' · '));
      button.onclick = () => submit({ selection: data.selection, index: item.index }, `收第 ${item.index} ${mixed ? '个' : '张'}`);
    }
  }
  async function submit(body, message, work) {
    if (busy || disposed) return;
    busy = true; sync();
    const mine = node(lane, 'div', 'mine');
    if (body.url) source(mine, body.url);
    if (message) mine.append((body.url ? '　' : '') + message);
    const pending = node(lane, 'div', 'answer', body.url ? '读取中' : '收集中');
    scroll();
    try {
      const { author, name, clip, license, commercialUse } = ctx.metadata || {};
      const data = work ? await work() : await ctx.api('POST', '/api/wb/capture/collect', {
        project, author, name, clip, license, commercialUse, ...body,
      });
      if (data.asset) document.dispatchEvent(new Event('wb-assets-change'));
      if (disposed) return;
      choice?.clear(); choice = null;
      if (data.status === 'choose') choices(data); else render(data);
    } catch (e) { node(lane, 'div', 'answer', ctx.shortError?.(e.message, '收集失败') || '收集失败'); }
    finally { pending.remove(); busy = false; sync(); scroll(); }
  }
  form.onsubmit = event => {
    event.preventDefault();
    const raw = input.value.trim();
    if (busy || !raw) return;
    const links = raw.match(/https?:\/\/[^\s，。！、」』<>]+/gi) || [];
    const url = links[0], prompt = url ? raw.replace(url, '').trim() : raw;
    if (url) {
      try { const u = new URL(url); if (links.length > 1 || u.username || u.password) throw Error(); }
      catch { return ctx.toast('链接无效'); }
    } else if (!choice) return ctx.toast('缺少链接');
    input.value = '';
    submit(url ? { url, prompt } : { selection: choice.selection, prompt }, prompt);
  };
  input.oninput = sync;
  input.onkeydown = e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); }
  };
  picker.onclick = async () => {
    try {
      const file = await ctx.pick('attachment');
      if (file) await submit({ path: file.path || file }, '引用本地文件');
    } catch (e) { ctx.toast(e.message); }
  };
  // Browser drop/paste has bytes, not a trusted absolute path. Use the existing
  // assets chunk API; pasted screenshots are not represented as originals.
  async function pictures(files, preview) {
    for (const file of files) {
      if (busy || disposed) return;
      if (!file.type.startsWith('image/') || !file.size || file.size > 12 * 1024 ** 2) { ctx.toast('图片无效'); continue; }
      await submit({}, file.name || '截图', async () => {
        const bytes = new Uint8Array(await file.arrayBuffer()), step = 48 * 1024;
        let result;
        for (let start = 0; start < bytes.length; start += step) {
          result = await ctx.api('POST', '/api/wb/assets/image-chunk', { project, name: file.name, preview,
            upload: result?.upload, seq: start / step, last: start + step >= bytes.length,
            base64: btoa(String.fromCharCode(...bytes.subarray(start, start + step))) });
        }
        return result;
      });
    }
  }
  form.onpaste = e => {
    if (e.clipboardData.files.length) { e.preventDefault(); e.stopPropagation(); pictures([...e.clipboardData.files], true); }
  };
  form.ondragover = e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); $('.compose').classList.add('over'); } };
  form.ondragleave = () => $('.compose').classList.remove('over');
  form.ondrop = e => {
    if (!e.dataTransfer.files.length) return;
    e.preventDefault(); e.stopPropagation(); form.ondragleave(); pictures([...e.dataTransfer.files], false);
  };
  if (ctx.prefill) { input.value = ctx.prefill; sync(); }
  return () => { disposed = true; box.remove(); };
}
