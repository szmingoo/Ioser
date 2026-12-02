#!/bin/bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"
output="$root/release/testlab-$(/bin/date +%Y%m%d-%H%M%S)"
mkdir -p "$output"
exec > >(/usr/bin/tee "$output/build.log") 2>&1

if [[ "$(/usr/bin/uname -s)" != Darwin ]]; then
    echo '此脚本需要 macOS。' >&2
    exit 1
fi

if [[ -z "${DEVELOPER_DIR:-}" && -d /Applications/Xcode.app/Contents/Developer ]]; then
    export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
fi

if [[ ! -x "$root/.ioser-runtime/bin/node" ]] && ! command -v node >/dev/null 2>&1; then
    version=v24.18.0
    architecture="$([ "$(/usr/sbin/sysctl -n hw.optional.arm64 2>/dev/null || true)" = 1 ] && printf arm64 || printf x64)"
    name="node-${version}-darwin-${architecture}.tar.gz"
    download="$(mktemp -d "$output/.node-download.XXXXXX")"
    (
        cd "$download"
        /usr/bin/curl --fail --location --retry 2 --output "$name" "https://nodejs.org/dist/$version/$name"
        /usr/bin/curl --fail --location --retry 2 --output SHASUMS256.txt "https://nodejs.org/dist/$version/SHASUMS256.txt"
        /usr/bin/grep "  $name$" SHASUMS256.txt | /usr/bin/shasum -a 256 -c -
        mkdir -p "$root/.ioser-runtime"
        /usr/bin/tar --strip-components 1 -xzf "$name" -C "$root/.ioser-runtime"
    )
fi
export PATH="$root/.ioser-runtime/bin:$PATH"
node --version
npm ci --include=optional

# Build a local validation installer without using an existing signing identity.
export CSC_IDENTITY_AUTO_DISCOVERY=false
version="$(node -p 'require("./package.json").version')"
arch="$(node -p 'process.arch')"
if [[ -n "${IOSER_TESTLAB_DMG:-}" ]]; then
    dmg="$IOSER_TESTLAB_DMG"
else
    npm run pack
    dmg="$root/release/Ioser-$version-mac-$arch.dmg"
fi
test -s "$dmg"
/usr/bin/hdiutil verify "$dmg"
echo "Ioser DMG：$dmg"
mount="$(mktemp -d "${TMPDIR:-/tmp}/ioser-dmg.XXXXXX")"
/usr/bin/hdiutil attach -readonly -nobrowse -mountpoint "$mount" "$dmg"
trap '/usr/bin/hdiutil detach "$mount" >/dev/null 2>&1 && rmdir "$mount" || true' EXIT
node "$root/scripts/verify-packaged-runtime.cjs" "$mount/Ioser.app"
if [[ "${1:-}" == --package-only ]]; then exit 0; fi

/usr/bin/xcodebuild -version
/usr/bin/xcrun --sdk iphonesimulator --show-sdk-path
/usr/bin/xcrun simctl list runtimes
mkdir "$output/Applications"
/usr/bin/ditto "$mount/Ioser.app" "$output/Applications/Ioser.app"
/usr/bin/hdiutil detach "$mount"
trap - EXIT
rmdir "$mount"

legacy="$(/bin/bash "$root/test-ios/build.sh" 1.0.1 "$output")"
current="$(/bin/bash "$root/test-ios/build.sh" 1.0.2 "$output")"
/usr/bin/ditto -c -k --sequesterRsrc --keepParent "$current" "$output/$(basename "$current").zip"
echo "TestLab .app：$current"
node "$root/test-ios/verify.mjs" "$output/Applications/Ioser.app" "$legacy" "$current" "$output"
