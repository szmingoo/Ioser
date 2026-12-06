#!/bin/bash
set -eu

here="$(cd "$(dirname "$0")" && pwd)"
version="${1:-1.0.5}"
output="${2:-"$here/../release"}"
if [[ "$(/usr/bin/uname -s)" != Darwin ]]; then
    echo 'TestLab Simulator .app 需要 macOS 上的完整 Xcode。' >&2
    exit 1
fi

case "$version" in
    1.0.1) build=101; defines=(-D TESTLAB_LEGACY) ;;
    1.0.2) build=102; defines=() ;;
    1.0.4) build=104; defines=() ;;
    1.0.5) build=105; defines=() ;;
    *) echo "版本须为 1.0.1、1.0.2、1.0.4 或 1.0.5。" >&2; exit 1 ;;
esac

if [[ "$(/usr/sbin/sysctl -n hw.optional.arm64 2>/dev/null || true)" == 1 ]]; then
    architecture=arm64
else
    architecture=x86_64
fi

sdk="$(/usr/bin/xcrun --sdk iphonesimulator --show-sdk-path)"
mkdir -p "$output"
work="$(mktemp -d "$output/.testlab-build.XXXXXX")"
artifact="$output/Androider-TestLab-$version-$architecture.app"
if [[ -e "$artifact" ]]; then
    rmdir "$work"
    echo "该版本的产物已存在，请选择新的输出目录。$artifact" >&2
    exit 1
fi

app="$work/Androider-TestLab.app"
mkdir "$app"
cp "$here/Info.plist" "$app/Info.plist"
/usr/bin/plutil -replace CFBundleShortVersionString -string "$version" "$app/Info.plist"
/usr/bin/plutil -replace CFBundleVersion -string "$build" "$app/Info.plist"
swift_args=(-swift-version 5 -sdk "$sdk" -target "$architecture-apple-ios16.0-simulator" -module-name AndroiderTestLab -parse-as-library -O)
if [[ "$version" == 1.0.1 ]]; then swift_args+=("${defines[@]}"); fi
/usr/bin/xcrun --sdk iphonesimulator swiftc "${swift_args[@]}" "$here/LabData.swift" "$here/LabAPI.swift" "$here/TestLabApp.swift" -o "$app/TestLab"
/usr/bin/codesign --force --sign - "$app"
/usr/bin/codesign --verify --strict "$app"
/usr/bin/xcrun vtool -show-build "$app/TestLab" | /usr/bin/grep -q IOSSIMULATOR
mv "$app" "$artifact"
rmdir "$work"
printf '%s\n' "$artifact"
