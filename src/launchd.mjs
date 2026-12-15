import { isAbsolute } from 'node:path';
import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { readConfig } from './config.mjs';

export function stableNode(executable, exists = existsSync) {
  const match = /^(\/opt\/homebrew|\/usr\/local)\/Cellar\/(node(?:@\d+)?)\/[^/]+\/bin\/node$/.exec(executable);
  const stable = match && `${match[1]}/opt/${match[2]}/bin/node`;
  return stable && exists(stable) ? stable : executable;
}
const xml = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export function preview(home, executable = process.execPath) {
  const template = readFileSync(new URL('../launchd/com.autopub.tick.plist.tmpl', import.meta.url), 'utf8');
  const values = { NODE: stableNode(executable), CLI: fileURLToPath(new URL('../bin/autopub.mjs', import.meta.url)),
    USER_HOME: homedir(), HOME: home, SECONDS: readConfig(home).tickMinutes * 60 };
  const cmd = process.env.AUTOPUB_NOTIFY_CMD;
  let warning = /\/(?:Cellar|\.?(?:nvm|volta|asdf|mise|fnm))\//.test(values.NODE) ? '\n⚠ Node 使用版本路径，升级或卸载后 tick 可能无法启动。' : '';
  if (cmd) try {
    if (!isAbsolute(cmd) || /\s/u.test(cmd) || !statSync(cmd).isFile()) throw new Error();
    accessSync(cmd, constants.X_OK);
  } catch { warning += '\n⚠ 通知命令不可用：请指定不含空白的可执行文件绝对路径。'; }
  const notify = cmd ? `\n    <key>AUTOPUB_NOTIFY_CMD</key><string>${xml(cmd)}</string>` : '';
  const plist = template.replace(/\{\{(\w+)\}\}/g, (_, key) => key === 'NOTIFY' ? notify : xml(values[key]));
  return `${plist}\n# 仅预览，未写入或加载。目标：~/Library/LaunchAgents/com.autopub.tick.plist\nlaunchctl bootstrap gui/$(id -u) "$HOME/Library/LaunchAgents/com.autopub.tick.plist"${cmd ? '' : '\n# 未配置通知命令，tick 只发本机横幅。'}\n# TCC：launchd 下的 node 可能无权读取文稿、桌面、下载或 /Volumes，请将视频与封面放到非受保护目录。${warning}`;
}
