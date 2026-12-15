// node src/wb-acp-smoke.mjs <claude|codex|gemini|pi> [--medium]
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { startSession } from './wb-acp.mjs';
import { launchSpec } from './wb-acp-agents.mjs';

async function smoke(agent, flag) {
  const cwd = await mkdtemp(path.join(tmpdir(),'wb-acp-smoke-'));
  let session, text = '', phase = 'startSession';
  try {
    const command = launchSpec(agent);
    if (flag !== undefined) {
      if (agent !== 'codex' || flag !== '--medium') throw new Error('可选参数 --medium 仅适用于 Codex');
      command.push('-c','model_reasoning_effort="medium"');
    }
    session = await startSession({agent,cwd,command,env:{...process.env,AUTOPUB_HOME:cwd},permission:'ask',
      onPermission:()=>null,timeoutMs:120000,promptTimeoutMs:120000,
      onEvent:e=>{if(e.type === 'text') text += e.text;}});
    phase = 'session/prompt';
    const {stopReason} = await session.prompt('只回复 OK');
    if (stopReason !== 'end_turn' || text.trim() !== 'OK') throw new Error(`未得到单独的 OK (${stopReason})`);
    console.log(`${agent}: OK (${stopReason})`);
  } catch (e) { console.error(`${agent} ${phase}: ${e.message}`); process.exitCode = 1; }
  finally { await session?.close(); await rm(cwd,{recursive:true,force:true}); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await smoke(process.argv[2],process.argv[3]);
