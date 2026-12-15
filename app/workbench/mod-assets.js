import { blank, readError, skeleton } from './ui.js';
const ROOT='/api/wb/assets/', MIME='application/x-wb-asset';
const types={all:'全部',image:'图像',video:'视频',audio:'音频',doc:'文档'};
const codes={'已保存原件':'original','引用本地文件':'local','仅参考图':'preview','仅存出处':'source'};
const layouts={waterfall:'瀑布流',tiles:'网格',assetList:'列表'};
const paths={search:'m21 21-4.4-4.4 M19 10.5a8.5 8.5 0 1 1-17 0 8.5 8.5 0 0 1 17 0',tiles:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',waterfall:'M3 3h7v11H3z M14 3h7v6h-7z M14 13h7v8h-7z M3 18h7v3H3z',assetList:'M4 6h16 M4 12h16 M4 18h16',clock:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M12 6v6l4 2',folder:'M3 6h7l2 2h9v12H3z',plus:'M12 5v14 M5 12h14',image:'M3 3h18v18H3z M3 17l6-6 4 4 3-3 5 5',video:'M3 5h12v14H3z M15 10l6-4v12l-6-4',audio:'M9 17V5l11-2v12 M9 17a3 3 0 1 1-3-3h3 M20 15a3 3 0 1 1-3-3h3',doc:'M6 2h8l4 4v16H6z M9 11h6 M9 15h6',off:'M3 3l18 18 M3 8v12h13 M8 4h13v13 M3 17l5-5'};
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const icon=(name,n=16)=>`<svg aria-hidden="true" width="${n}" height="${n}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`;
const button=(name,label,attr)=>`<button type="button" class="icon" title="${label}" aria-label="${label}" ${attr}>${icon(name)}</button>`;
const duration=t=>`${Math.floor(t/60)}:${String(Math.floor(t%60)).padStart(2,'0')}`;
// Browser drops have a filename, but no originalPath. Never infer a paste from a missing path.
function originLabel(o, a) {
  if (o.author) return o.author;
  if (o.source) { try { return new URL(o.source).hostname; } catch { return o.source; } }
  if (o.originalPath) return '本机文件';
  return o.name === '剪贴板截图' || a.status === '仅参考图' ? '剪贴板截图' : '本机文件';
}
export function credit(a) { return [...new Set(a.origins.map(o => originLabel(o, a)))].join(' · '); }
export const assetIcon = type => icon(paths[type] ? type : 'doc');
function thumb(a,attr){return `<span class="thumb">${a.thumbnail?`<img ${attr}="${esc(a.thumbnail)}" alt="" loading="lazy">`:`<span class="noImage">${icon(a.status==='仅存出处'?'off':a.type,24)}</span>`}${a.duration?`<time>${duration(a.duration)}</time>`:''}</span>`;}
function card(a,attr){const code=codes[a.status],c=credit(a);return `<button data-testid="asset-card" class="asset asset-card" draggable="true" data-id="${esc(a.id)}" data-keep="${code}" title="${esc(a.name)} · ${esc(c)}">${thumb(a,attr)}<span class="assetInfo"><span>${esc(a.name)}</span><small class="asset-credit" data-testid="asset-credit">${esc(c)}</small>${code==='original'?'':`<em>${esc(a.status)}</em>`}</span></button>`;}
const disposeFor=new WeakMap();
export async function mount(el,ctx){
  disposeFor.get(el)?.();
  const attr=ctx.privateMedia?'data-resource':'src';
  const ctrl=new AbortController(), listen=(target,event,fn)=>target.addEventListener(event,fn,{signal:ctrl.signal});
  const mini=el.dataset.view==='panel'||el.matches('#panel,[data-testid="asset-panel"]'), lib=document.createElement('div');
  lib.className='wbAssets library'+(mini?' miniLib asset-panel':''); if(mini)lib.dataset.testid='asset-panel';lib.tabIndex=-1;
  const search=`<label class="libSearch">${icon('search',14)}<input type="search" data-testid="asset-search" aria-label="搜索素材" placeholder="搜索素材"></label>`;
  lib.innerHTML=`<!-- OpenBot 资料库：libNav、filters、collection；Orca 右侧面板。对应 prototype.html 的 library(host, mini)。 -->${mini?'':`<nav class="libNav" aria-label="素材范围">${search}<div class="scopes"></div></nav>`}<section class="libBody"><header class="pageTitle"><span class="libTitle"></span><div class="viewBtns">${button('plus','收集素材','data-add')}${mini?'':Object.entries(layouts).map(([k,v])=>button(k,v,`data-layout="${k}"`)).join('')}</div></header>${mini?search:''}<div class="filters"></div><div class="collection"></div></section>`;
  el.replaceChildren(lib);const $=s=>lib.querySelector(s);
  let assets=[],projects=[],scope='all',layout=mini?'waterfall':'tiles',type='all',generation=0,drag=null,dialog=null;
  $('.collection').innerHTML = skeleton();
  let closeCapture;
  function close(){closeCapture?.();closeCapture=null;dialog?.close();dialog?.remove();dialog=null;}
  function dispose(){ctrl.abort();close();lib.remove();if(disposeFor.get(el)===dispose)disposeFor.delete(el);}
  disposeFor.set(el,dispose);
  const toast=msg=>ctx.toast(msg),api=(m,p,b)=>ctx.api(m,ROOT+p,b);
  function report(e, fallback) {
    if (/超过|过大/.test(e.message)) return toast('文件过大');
    if (/为空/.test(e.message)) return toast('文件为空');
    if (/ENOENT|找不到/.test(e.message)) return toast('文件不存在');
    if (/(本地|普通)文件/.test(e.message)) return toast('文件无效');
    toast(fallback);
  }
  const recent=a=>Date.now()-Date.parse(a.addedAt)<=7*86400000;
  function paint(){
    const scopes=[['all','全部','tiles'],['recent','最近','clock'],['inbox','未归档','folder'],...projects.map(p=>[p.id,p.name,null])];
    const inScope=(a,k)=>k==='all'||(k==='recent'?recent(a):k==='inbox'?!a.project:a.project===k);
    if(!mini)$('.scopes').innerHTML=scopes.map(([k,n,i],idx)=>`${idx===3?'<div class="sectionLabel">项目</div>':''}<button class="option ${k===scope?'active':''}" data-scope="${esc(k)}">${i?icon(i):`<b class="mono tone${idx%3}">${esc([...n][0])}</b>`}${esc(n)}<small>${assets.filter(a=>inScope(a,k)).length}</small></button>`).join('');
    $('.libTitle').textContent=mini?'素材':scopes.find(([k])=>k===scope)?.[1]||'全部';
    const q=$('input[type=search]').value.toLocaleLowerCase().trim().split(/\s+/);
    const pool=assets.filter(a=>{const haystack=[a.name,a.description,...a.tags,...a.origins.flatMap(o=>[o.name,o.author,o.source,o.originalPath])].join(' ').toLocaleLowerCase();return inScope(a,scope)&&q.every(word=>haystack.includes(word));});
    const count=k=>pool.filter(a=>k==='all'||a.type===k).length;if(!count(type))type='all';
    $('.filters').innerHTML=Object.entries(types).filter(([k])=>k==='all'||count(k)).map(([k,n])=>`<button class="asset-filter ${k===type?'active':''}" data-testid="asset-filter" aria-pressed="${k===type}" data-type="${k}">${n} <small>${count(k)}</small></button>`).join('');
    lib.querySelectorAll('[data-layout]').forEach(b=>{b.classList.toggle('active',b.dataset.layout===layout);b.setAttribute('aria-pressed',b.dataset.layout===layout);});
    const cards=pool.filter(a=>type==='all'||type===a.type);$('.collection').innerHTML=cards.length?`<div class="${layout}">${cards.map(a=>card(a,attr)).join('')}</div>`:blank({icon:'image',title:assets.length?'无结果':'还没有素材'});
  }
  async function load(){const gen=++generation;try{const result=await ctx.api('GET',ctx.capture?'/api/wb/capture/list':ROOT+'list');if(gen!==generation||ctrl.signal.aborted)return;({assets,projects}=result);paint();}catch(e){if(gen===generation&&!ctrl.signal.aborted)readError($('.collection'),'加载失败',e,load);}}
  function changed(){document.dispatchEvent(new Event('wb-assets-change'));}
  function modal(title,html){close();dialog=document.createElement('dialog');dialog.className='wbAssets assetDialog';dialog.innerHTML=`<!-- OpenBot 素材详情、T3 确认 Dialog --> <form><header><strong>${esc(title)}</strong><button type="button" data-close aria-label="关闭">×</button></header>${html}</form>`;lib.append(dialog);dialog.showModal();return dialog.querySelector('form');}
  function facts(a){
    // Capture metadata is indexed by the original origin position; deduplicate for display only.
    const seen = new Set();
    const origins = a.origins.filter(({addedAt, ...o}) => {
      const key = JSON.stringify(o);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const row=(label,html)=>`<div><dt>${label}</dt><dd>${html}</dd></div>`;
    const form=modal(a.name,`${a.thumbnail?`<img class="detailImage" ${attr}="${esc(a.thumbnail)}" alt="">`:''}<dl class="assetFacts">${row('状态',esc(a.status))}${row('所属项目',esc(projects.find(p=>p.id===a.project)?.name||'收件箱'))}${row('位置',a.path?`${esc(a.path)} <button type="button" data-copy>复制路径</button>`:'—')}${row('加入时间',esc(new Date(a.addedAt).toLocaleString()))}${origins.map((o,i)=>row(origins.length>1?'出处 '+(i+1):'出处',[o.source?`<button type="button" class="url" data-origin="${i}">${esc(o.source)}</button>`:'',esc(o.originalPath),esc(o.author),esc(o.clip),esc(o.license),esc(o.commercialUse && o.commercialUse !== '未知' ? o.commercialUse : '')].filter(Boolean).join('<br>')||esc([originLabel(o,a), o.name !== a.name && o.name].filter(Boolean).join(' · ')))).join('')}${row('描述',`<input name="description" aria-label="描述" value="${esc(a.description)}">`)}${row('标签',`<input name="tags" aria-label="标签" value="${esc(a.tags.join('、'))}">`)}</dl><footer><button>保存</button></footer>`);
    const copy=form.querySelector('[data-copy]');if(copy)copy.onclick=async()=>{try{await navigator.clipboard.writeText(a.path);toast('已复制');}catch{toast('复制失败');}};
    form.querySelectorAll('[data-origin]').forEach(b=>b.onclick=()=>ctx.openExternal(origins[Number(b.dataset.origin)].source));
    form.onsubmit=async e=>{e.preventDefault();await perform(form,()=>api('POST','update',{id:a.id,description:form.elements.description.value,tags:form.elements.tags.value.split(/[、,，]+/).map(x=>x.trim()).filter(Boolean)}));};
  }
  function selected(){return projects.some(p=>p.id===scope)?scope:el.dataset.project||'';}
  async function perform(form,fn){if(form.dataset.busy)return;form.dataset.busy='1';const submit=form.querySelector('footer button');if(submit)submit.disabled=true;
    try{const r=await fn();if(r){if(dialog?.contains(form))close();toast(r.warning?r.asset.status:r.merged?'已合并':form.querySelector('[data-pick]')?r.asset.status:'已保存');changed();}}
    catch(e){report(e,'保存失败');}finally{delete form.dataset.busy;if(submit)submit.disabled=false;}}
  function collectDialog(){const form=modal('收集素材',`<label>所属项目<select name="project"><option value="">收件箱</option>${projects.map(p=>`<option value="${esc(p.id)}" ${p.id===selected()?'selected':''}>${esc(p.name)}</option>`).join('')}</select></label><label>来源<input type="${ctx.capture?'text':'url'}" name="url" placeholder="链接"></label><label>名称<input name="name"></label><label>作者或投稿人<input name="author"></label><div class="fileLine"><button data-pick type="button">选择文件</button><label><input type="checkbox" name="reference">仅引用</label></div><div tabindex="0" class="pasteTarget">粘贴截图</div><footer><button>收集链接</button></footer>`);
    const opts=()=>({project:form.elements.project.value||null,name:form.elements.name.value,author:form.elements.author.value});
    form.onsubmit=e=>{
      e.preventDefault();
      const url=form.elements.url.value.trim();
      if(!url){form.elements.url.focus();return;}
      if(!ctx.capture) return perform(form,()=>api('POST','collect',{...opts(),kind:'link',url}));
      const metadata=opts(), header=form.querySelector('header');
      dialog.replaceChildren(header);
      closeCapture=ctx.capture(dialog,{...ctx,projectId:metadata.project,metadata,prefill:url});
      dialog.querySelector('form').requestSubmit();
    };
    form.querySelector('[data-pick]').onclick=()=>perform(form,async()=>{const picked=await ctx.pick('attachment');if(!picked)return;return api('POST','collect',{...opts(),kind:'file',path:picked.path||picked,source:form.elements.url.value,reference:form.elements.reference.checked});});
    form.onpaste=e=>{const image=pasteFile(e);if(!image)return;e.preventDefault();e.stopPropagation();perform(form,()=>upload(image,{...opts(),source:form.elements.url.value,preview:true}));};
  }
  async function upload(file,opts){if(file.size>12*1024**2)throw Error('图片超过 12 MiB');const step=65536;let id;
    for(let offset=0;offset<file.size;offset+=step){const chunk=new Uint8Array(await file.slice(offset,offset+step).arrayBuffer());let raw='';for(let i=0;i<chunk.length;i+=8192)raw+=String.fromCharCode(...chunk.subarray(i,i+8192));
      const last=offset+step>=file.size,r=await api('POST','image-chunk',{...opts,upload:id,seq:offset/step,base64:btoa(raw),last});if(last)return r;id=r.upload;
    }throw Error('图片为空');}
  function pasteFile(e){return [...(e.clipboardData?.items||[])].find(i=>i.kind==='file'&&i.type.startsWith('image/'))?.getAsFile();}
  async function importImage(file,preview){try{const r=await upload(file,{project:selected()||null,name:preview?'剪贴板截图':file.name,preview});toast(r.merged?'已合并':r.asset.status);changed();}catch(e){report(e,'导入失败');}}
  listen(lib,'paste',e=>{if(dialog?.open)return;const f=pasteFile(e);if(f){e.preventDefault();importImage(f,true);}});
  listen(lib,'dragover',e=>{if(e.dataTransfer.types.includes('Files'))e.preventDefault();});
  listen(lib,'drop',e=>{if(!e.dataTransfer.files.length)return;e.preventDefault();const f=e.dataTransfer.files[0];if(f.type.startsWith('image/'))importImage(f,false);else toast('格式不支持');});
  listen(lib,'input',e=>{if(e.target.type==='search')paint();});
  listen(lib,'click',e=>{const b=e.target.closest('button');if(!b)return;if(b.hasAttribute('data-close'))return close();if(b.closest('dialog'))return;
    if(b.hasAttribute('data-add'))return collectDialog();if(b.dataset.id)return facts(assets.find(a=>a.id===b.dataset.id));
    if(b.dataset.type)type=b.dataset.type;if(b.dataset.scope){scope=b.dataset.scope;type='all';}if(b.dataset.layout)layout=b.dataset.layout;paint();$('.collection').scrollTop=0;});
  listen(lib,'dragstart',e=>{const b=e.target.closest('.asset-card');if(!b)return;drag=assets.find(a=>a.id===b.dataset.id);if(drag){e.dataTransfer.setData(MIME,drag.id);e.dataTransfer.effectAllowed='copy';}});
  listen(lib,'dragend',()=>{drag=null;});
  function target(e){const input=e.target.closest?.('[data-testid="composer-input"], [data-testid="composer"],textarea,[contenteditable="true"]');return input?.closest('[data-pane],[data-pane-id]');}
  listen(document,'dragover',e=>{if(drag&&target(e)&&e.dataTransfer.types.includes(MIME)){e.preventDefault();e.dataTransfer.dropEffect='copy';}});
  listen(document,'drop',e=>{const pane=target(e);if(!drag||!pane||e.dataTransfer.getData(MIME)!==drag.id)return;e.preventDefault();const {id,path,name,thumbnail}=drag;drag=null;
    Promise.resolve().then(()=>ctx.attach(pane.dataset.pane||pane.dataset.paneId,[{type:'asset',id,path,name,thumbnail}])).catch(()=>toast(path?'添加失败':'无本机文件'));});
  listen(document,'wb-assets-change',load);await load();return dispose;
}
