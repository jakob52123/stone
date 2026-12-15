#!/bin/sh
set -eu
if [ $# -eq 0 ]; then
    set -- /Applications "$HOME/Applications"
elif [ $# -eq 2 ] && [ "$1" = --dest ] && [ -n "$2" ]; then
    set -- "$2"
else
    echo '用法：uninstall.sh [--dest 安装目录]' >&2; exit 2
fi
standard=no
manual='如已启用，请到「系统设置 → 通用 → 登录项」移除磐石 Stone。'
for dir do
    [ -d "$dir" ] || continue
    dir=$(CDPATH='' cd -- "$dir" && pwd -P)
    for name in Stone 磐石 Autopub; do
        app=$dir/$name.app
        [ -e "$app" ] || [ -L "$app" ] || continue
        if [ -L "$app" ] || [ "$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$app/Contents/Info.plist" 2>/dev/null || true)" != io.github.autopub.app ]; then
            echo "不是磐石 Stone 安装，拒绝删除：$app" >&2; exit 1
        fi
        case "$dir" in
            /Applications|"$HOME/Applications")
                standard=yes
                exe=Autopub
                [ "$name" != Stone ] || exe=Stone
                "$app/Contents/MacOS/$exe" --unregister-login-item || echo "$manual" >&2;;
            *) echo "$manual" >&2;;  # 隔离安装不操作机器的登录项。
        esac
        rm -rf "$app"
        printf '已删除 %s\n' "$app"
    done
done
if [ -n "${AUTOPUB_APP_CONFIG:-}" ]; then
    rm -f "$AUTOPUB_APP_CONFIG"
elif [ "$standard" = yes ]; then
    remaining=no
    for name in Stone 磐石 Autopub; do
        if [ -e "/Applications/$name.app" ] || [ -e "$HOME/Applications/$name.app" ]; then remaining=yes; fi
    done
    if [ "$remaining" = no ]; then rm -f "$HOME/Library/Application Support/Autopub/app.json"; fi
fi
printf '已保留磐石数据。\n'
