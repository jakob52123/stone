// Worker lifetime follows the workbench turn's process group. Never accept command/argv from HTTP.
import { startSession } from './wb-acp.mjs';
let session, stopping=false;
process.on('SIGTERM',()=>{stopping=true; session?.cancel().catch(()=>{});});
try {
  let text=''; for await (const part of process.stdin) text+=part;
  if (!stopping) {
    session = await startSession({
      agent: process.argv[2], grouped: false, cwd: process.cwd(), sessionId: process.argv[3],
      promptTimeoutMs: 3600000, // Same outer limit as the other workbench drivers.
      onEvent(e) { if (!stopping) console.log(JSON.stringify(e)); },
    });
    if (!stopping) await session.prompt(text);
  }
} catch (e) {
  if (!stopping) {
    console.log(JSON.stringify({ type: 'error', text: e.message }));
    process.exitCode = 1;
  }
}
finally {await session?.close();}
