#!/bin/sh
set -eu
umask 077
src=$(CDPATH='' cd -- "$(dirname "$0")" && pwd -P)
repo=$(dirname "$(dirname "$src")")
home=${AUTOPUB_HOME:-}; dest=; preview=no
config=${AUTOPUB_APP_CONFIG:-$HOME/Library/Application Support/Autopub/app.json}
while [ $# -gt 0 ]; do
    case $1 in
        --home) home=${2:?缺少数据目录}; shift 2;;
        --dest) dest=${2:?缺少安装目录}; shift 2;;
        --print) preview=yes; shift;;
        *) echo "用法：install.sh [--home 目录] [--dest 安装目录] [--print]" >&2; exit 2;;
    esac
done
if [ -z "$dest" ]; then
    dest=/Applications
fi
case "$dest" in /*) ;; *) dest="$PWD/$dest";; esac
if [ "$preview" = no ]; then sh "$src/build.sh"; fi
node=$(command -v node || true)
[ -n "$node" ] && [ -x "$node" ] || node=/opt/homebrew/bin/node
[ -x "$node" ] || { echo "找不到 node，请安装 Node.js 后重试。" >&2; exit 1; }
case "$node" in /*) ;; *) node="$PWD/$node";; esac
port=47321
if [ -f "$config" ]; then
    # Preserve a customized data directory, port and proxy settings on rename.
    if [ -z "$home" ]; then home=$("$node" -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1])).home || "")' "$config"); fi
    port=$("$node" -e 'const p=JSON.parse(require("fs").readFileSync(process.argv[1])).port ?? 47321; if(!Number.isInteger(p)||p<1||p>65535) process.exit(1);console.log(p)' "$config")
fi
home=${home:-$HOME/.autopub}
case "$home" in /*) ;; *) home="$PWD/$home";; esac
printf '构建：%s\n应用：%s/Stone.app\n配置：%s\nnode：%s\n仓库：%s\n数据：%s\n端口：%s\n' "$src/build.sh" "$dest" "$config" "$node" "$repo" "$home" "$port"
[ "$preview" = no ] || exit 0
mkdir -p "$dest" "$(dirname "$config")"
app=$dest/Stone.app
# Check every candidate before asking any running copy to quit.
set --
for candidate in "$app" "$dest/磐石.app" "$dest/Autopub.app"; do
    [ -e "$candidate" ] || [ -L "$candidate" ] || continue
    if [ -L "$candidate" ] || [ "$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$candidate/Contents/Info.plist" 2>/dev/null || true)" != io.github.autopub.app ]; then
        echo "同名目标不是本应用，未移动或覆盖：$candidate" >&2; exit 1
    fi
    set -- "$@" "$candidate"
done
work=$(mktemp -d "$dest/.autopub-install.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
ditto "$repo/dist/Stone.app" "$work/Stone.app"
codesign --verify --strict "$work/Stone.app"
if [ "$#" -gt 0 ]; then
    xcrun swift - "$@" <<'SWIFT'
import AppKit
let installed = CommandLine.arguments.dropFirst().map { URL(fileURLWithPath: $0).resolvingSymlinksInPath() }
func running() -> [NSRunningApplication] {
    NSRunningApplication.runningApplications(withBundleIdentifier: "io.github.autopub.app").filter { app in
        guard let path = app.bundleURL?.resolvingSymlinksInPath().path else { return false }
        return installed.contains { $0.path == path }
    }
}
for app in running() { guard app.terminate() else { exit(1) } }
let deadline = Date().addingTimeInterval(10)
while !running().isEmpty && Date() < deadline { RunLoop.current.run(until:Date().addingTimeInterval(0.1)) }
guard running().isEmpty else { fputs("旧应用没有退出，未替换\n",stderr);exit(1) }
for old in installed where old.lastPathComponent != "Stone.app" {
    var trashed: NSURL?
    try FileManager.default.trashItem(at: old, resultingItemURL: &trashed)
    print("已移到废纸篓：\(old.lastPathComponent) → \(trashed?.lastPathComponent ?? old.lastPathComponent)")
}
SWIFT
fi
"$node" --input-type=module - "$config" "$repo" "$home" "$node" "$port" <<'JS'
import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
const [config, repo, home, node, port] = process.argv.slice(2);
const previous = fs.existsSync(config) ? JSON.parse(fs.readFileSync(config,'utf8')) : {};
const tmp = `${config}.${randomUUID()}.tmp`;
try {
  fs.writeFileSync(tmp, JSON.stringify({...previous, node, repo, home, port: Number(port)}, null, 2) + '\n', {mode: 0o600, flag: 'wx'});
  fs.renameSync(tmp, config);
} finally { fs.rmSync(tmp, {force: true}); }
JS
rm -rf "$app"
mv "$work/Stone.app" "$app"
printf '已安装，未打开应用。\n'
