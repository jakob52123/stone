import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';

// Literal argv only; never launch a user's project-local binary from ./node_modules/.bin.
export const registry = [
  { id:'claude', name:'Claude Code', bin:'claude-code-acp', limitation:'需要适配器和可用的 Claude 凭据；握手不验证模型连接。' },
  { id:'codex', name:'Codex', bin:'codex-acp', limitation:'需要适配器和可用的 Codex 凭据；权限取决于 Agent 模式。' },
  { id:'gemini', name:'Gemini CLI', bin:'gemini', args:['--acp'], limitation:'需要支持 --acp 的 Gemini CLI；不自动登录。' },
  { id:'pi', name:'Pi', bin:'pi-acp', limitation:'pi --mode rpc 不是 ACP；仅检测独立的 pi-acp 适配器。' },
];
function find(name, dirs) {
  for (const dir of dirs) {
    if (!path.isAbsolute(dir) || path.normalize(dir).split(path.sep).includes('node_modules')) continue;
    const file = path.join(dir, name);
    try { accessSync(file, constants.X_OK); if (statSync(file).isFile()) return file; } catch {}
  }
}
const npmBins = new Map();
function executable(name, env) {
  const dirs = [...(env.PATH || '').split(path.delimiter), '/opt/homebrew/bin', '/usr/local/bin'];
  if (env.HOME) dirs.push(path.join(env.HOME,'.local/bin'), path.join(env.HOME,'.npm-global/bin'));
  const prefix = env.npm_config_prefix || env.NPM_CONFIG_PREFIX || env.npm_config_global_prefix || env.NPM_CONFIG_GLOBAL_PREFIX;
  if (prefix) dirs.push(path.join(prefix,'bin'));
  const file = find(name, dirs);
  if (file || prefix || !env.HOME) return file;
  // Ask only the caller's npm, never one from a project or an injected home.
  const npm = find('npm', env === process.env ? dirs : (env.PATH || '').split(path.delimiter));
  if (!npm) return;
  const key = JSON.stringify([npm, env.HOME, env.NPM_CONFIG_USERCONFIG]);
  if (!npmBins.has(key)) {
    let bin = '';
    try {
      const root = execFileSync(npm,['prefix','-g'],{ cwd:'/', encoding:'utf8', timeout:1000,
        stdio:['ignore','pipe','ignore'], env:{...env,npm_config_offline:'true',npm_config_update_notifier:'false'} }).trim();
      if (path.isAbsolute(root)) bin = path.join(root,'bin');
    } catch { /* npm is optional */ }
    npmBins.set(key, bin);
  }
  return find(name,[npmBins.get(key)]);
}
export function agentEnv(agent, env) {
  // Older Claude ACP builds bundle an older SDK CLI. Prefer the local CLI with the user's settings.
  const cli = agent === 'claude' && !env.CLAUDE_CODE_EXECUTABLE && executable('claude',env);
  return cli ? {...env, CLAUDE_CODE_EXECUTABLE:cli} : env;
}
export function launchSpec(agent, env = process.env) {
  const entry = registry.find(x => x.id === agent);
  if (!entry) throw new Error('未知 ACP Agent');
  const bin = executable(entry.bin, env);
  if (bin) return [bin, ...(entry.args || [])];
  throw new Error(`未安装 ${entry.bin}`);
}

export function capabilities(raw) {
  return {
    image: raw ? raw.promptCapabilities?.image === true : null,
    embeddedContext: raw ? raw.promptCapabilities?.embeddedContext === true : null,
    loadSession: raw ? raw.loadSession === true : null,
    resumeSession: raw ? raw.sessionCapabilities?.resume != null : null,
    // ACP v1 has no capability proving the agent asks before actions or isolates skills.
    permission: null, isolation: null,
  };
}
export function describe(entry, caps, available, reason = null) {
  if (!available && reason === `未安装 ${entry.bin}`) reason = 'not_installed';
  return { id:entry.id, name:entry.name, available, reason, capabilities:caps,
    missing: [caps.image !== true && `读图：${caps.image === false ? '不支持' : '没验证'}`, '权限确认：没验证', 'Skill 隔离：没验证'].filter(Boolean),
    detection: `PATH/Homebrew/local/npm:${entry.bin} → initialize v1`,
    launch: [entry.bin, ...(entry.args || [])], fallback: null,
    limitation:entry.limitation };
}
