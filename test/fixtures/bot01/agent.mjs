// Offline ACP demonstration. No subprocesses, account access or external tools.
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';

const send = data => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n');
const done = (id, result) => send({ id, result });
let sessionId, active, timer;
const update = update => send({ method: 'session/update', params: { sessionId, update } });
function answer(prompt) {
  if (prompt.startsWith('为 ') && prompt.includes('交付选题')) {
    const { assets, evidence } = JSON.parse(prompt.split('\n').at(-1));
    return [JSON.stringify({ items: evidence.length ? [{ title: '雨停后，怎样拍清石桥的倒影？', evidence: evidence[0].title,
      assets: assets.slice(0, 1), missing: '雨后同一机位的近景' }] : [] })];
  }
  if (prompt.startsWith('为 ') && prompt.includes('交付复盘')) return ['样本不足，暂不下结论。'];
  const text = prompt.split('用户：').at(-1);
  if (/改成每天\s*8/.test(text)) return ['PLAN {"frequency":"daily","time":"08:00"}'];
  if (prompt.startsWith('你是运营 Bot。')) return ['**快手** 需要重新登录。', '\n\n抖音有一条评论待处理，', '《池塘边的芦苇》还在审核。'];
  if (prompt.includes('交付资料')) return ['**石桥倒影** 可以这样拍：', '\n\n1. 贴近水面，先拍桥拱。', '\n2. 等水面平静，让倒影补全圆形。', '\n3. 用一滴雨打破画面。'];
  if (prompt.startsWith('你是复盘')) return ['先看 **24 小时** 留存，', '再比较 72 小时的完播率。'];
  return ['可以拍 **雨后的石桥**。', '\n\n先把镜头对准水里的倒影，', '等一阵风吹过，再抬到桥上。', '\n\n把脚步声留给最后两秒。'];
}
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') done(id, { protocolVersion: 1, agentCapabilities: { loadSession: true } });
  else if (method === 'session/new' || method === 'session/load') {
    sessionId = params.sessionId || randomUUID(); done(id, { sessionId });
  } else if (method === 'session/prompt') {
    active = id;
    const chunks = answer(params.prompt[0].text);
    update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '' } });
    const tool = { toolCallId: String(id), title: '读取素材目录' };
    const next = () => {
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: chunks.shift() } });
      if (chunks.length) timer = setTimeout(next, 520);
      else { done(id, { stopReason: 'end_turn' }); active = null; }
    };
    timer = setTimeout(() => {
      if (chunks.length > 1) {
        update({ sessionUpdate: 'tool_call', ...tool, status: 'pending' });
        update({ sessionUpdate: 'tool_call_update', ...tool, status: 'completed' });
      }
      next();
    }, 350);
  } else if (method === 'session/cancel' && active) {
    clearTimeout(timer); done(active, { stopReason: 'cancelled' }); active = null;
  }
}
