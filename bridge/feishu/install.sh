#!/bin/sh
set -eu
umask 077
base=$(cd "$(dirname "$0")" && pwd -P)
. "$base/services.sh"
name="$label.plist"
service_path=$(/usr/bin/python3 -c 'import os, plistlib, sys
with open(sys.argv[1], "rb") as stream:
    print(plistlib.load(stream)["EnvironmentVariables"]["PATH"].replace("__HOME__", os.environ["HOME"]))' "$base/$name")
WB_CLAUDE=$(PATH="$service_path" command -v claude) || { echo 'plist PATH 找不到 claude' >&2; exit 1; }
case "$WB_CLAUDE" in /*) ;; *) echo 'WB_CLAUDE 必须为绝对路径' >&2; exit 1;; esac
export WB_CLAUDE
/usr/bin/python3 - <<'TCC'
import json
from pathlib import Path
home = Path.home()
cfg = json.loads((home / '.autopub/bridge.json').read_text())
roots = cfg.get('readRoots', []) + cfg.get('writeRoots', []) + [cfg.get('contractRoot'), cfg.get('workspace')]
if any(Path(p).expanduser().resolve().is_relative_to(home / d) for p in roots if p
       for d in ('Documents', 'Desktop', 'Downloads')):
    print('提示：根目录涉及文稿、桌面或下载。终端自检通过不代表服务有 macOS TCC 权限，建议移出受限目录。')
TCC
PATH="$service_path" /usr/bin/python3 "$base/bridge.py" --check --no-lock
stop_bridges
PATH="$service_path" /usr/bin/python3 "$base/bridge.py" --check
mkdir -p "$HOME/.autopub/bridge/logs" "$agents"
/usr/bin/python3 - "$base" "$name" "$agents" <<'PY'
from pathlib import Path
import os, plistlib, sys
base, name, agents = sys.argv[1:]
plist = plistlib.loads((Path(base) / name).read_bytes())
plist['ProgramArguments'] = [p.replace('__BASE__', base) for p in plist['ProgramArguments']]
plist['WorkingDirectory'] = base
home = str(Path.home())
env = plist['EnvironmentVariables']
env['PATH'] = env['PATH'].replace('__HOME__', home)
env['WB_CLAUDE'] = os.environ['WB_CLAUDE']
for key in ('StandardOutPath', 'StandardErrorPath'):
    plist[key] = plist[key].replace('__HOME__', home)
(Path(agents) / name).write_bytes(plistlib.dumps(plist))
PY
launchctl bootstrap "gui/$(id -u)" "$agents/$name"
