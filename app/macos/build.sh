#!/bin/sh
set -eu
src=$(CDPATH='' cd -- "$(dirname "$0")" && pwd -P)
out=$(dirname "$(dirname "$src")")/dist
mkdir -p "$out"
work=$(mktemp -d "$out/.build.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
bundle="$work/Stone.app/Contents"
mkdir -p "$bundle/MacOS" "$bundle/Resources" "$work/Icon.iconset"
cp "$src/Info.plist" "$bundle/Info.plist"
cp -R "$src/Resources/"*.lproj "$bundle/Resources/"
cp -R "$bundle/Resources/zh-Hans.lproj" "$bundle/Resources/zh-Hant.lproj"
xcrun swiftc -target "$(uname -m)-apple-macosx14.0" -O "$src"/Sources/*.swift -o "$bundle/MacOS/Stone"
xcrun swiftc -parse-as-library -D ICON_TOOL "$src/Sources/Icon.swift" -o "$work/icon"
"$work/icon" "$work/Icon.iconset"
iconutil -c icns "$work/Icon.iconset" -o "$bundle/Resources/Autopub.icns"
cp "$work/RockTemplate.png" "$bundle/Resources/"
codesign --force --deep -s - "$work/Stone.app"
codesign --verify --strict "$work/Stone.app"
rm -rf "$out/Autopub.app" "$out/磐石.app" "$out/Stone.app"
mv "$work/Stone.app" "$out/Stone.app"
printf '%s\n' "$out/Stone.app"
