// prototype.html agentSettings(): T3 settingsLayout.tsx SettingsSection / SettingsRow.
const icons = {
  claude:`<g stroke="#da7756" stroke-width="2.5">${Array.from({length:7},(_,n)=>`<path transform="rotate(${n*26} 12 12)" d="M12 2v20"/>`).join('')}</g>`,
  codex:`<g stroke-width="1.8">${Array.from({length:6},(_,n)=>`<path transform="rotate(${n*60} 12 12)" d="M8 14V7a5 5 0 0 1 9.5-2"/>`).join('')}</g>`,
  gemini:'<path fill="#5287fa" stroke="none" d="M0 12Q11 11 12 0q1 11 12 12-11 1-12 12Q11 13 0 12"/>',
  pi:'<g transform="scale(.03)" stroke="none" fill="currentColor"><path fill-rule="evenodd" d="M165.29 165.29 H517.36 V400 H400 V517.36 H282.65 V634.72 H165.29 Z M282.65 282.65 V400 H400 V282.65 Z"/><path d="M517.36 400 H634.72 V634.72 H517.36 Z"/></g>',
};
const labels = {image:'读图',permission:'权限确认',isolation:'Skill 隔离'};
function node(tag,cls,text) {
  const e = document.createElement(tag); if (cls) e.className = cls;
  if (text != null) e.textContent = text; return e;
}
export async function mount(el,ctx) {
  const body = node('div','wb-acp dialogBody');
  body.innerHTML = '<!-- 抄 T3 settingsLayout.tsx SettingsSection / SettingsRow；原型 agentSettings() -->'+
    '<h2>Agent 设置</h2>';
  el.replaceChildren(body);
  const loading = node('small','muted','检测中'); body.append(loading);
  try {
    const {agents} = await ctx.api('GET','/api/wb/acp/agents');
    for (const a of agents) {
      const section = node('section'), header = node('div','row');
      if (Object.hasOwn(icons,a.id)) header.innerHTML = `<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-linecap="round">${icons[a.id]}</svg>`;
      const status = node('small',`end ${a.available ? 'muted' : 'warnText'}`,a.available ? '已连接' : '不可用');
      header.append(document.createTextNode(a.name),status); section.append(header);
      for (const [key,label] of Object.entries(labels)) {
        const v = a.capabilities[key];
        if (v == null) continue;
        const row = node('div','row capability',label);
        if (a.available && v === true) row.append(node('small','end','✓'));
        else row.setAttribute('aria-disabled', 'true');
        section.append(row);
      }
      body.append(section);
    }
    loading.remove();
  } catch { loading.textContent = '检测失败'; loading.setAttribute('role','alert'); }
}
