#!/bin/bash
# One-off recovery for a stuck Ioser/WDA session on macOS.
# Run in Terminal on the macOS VM:
#   bash /Volumes/code/Ioser/scripts/recover-wda-macos.sh
set -uo pipefail

DATA="${IOSER_DATA_DIR:-$HOME/Library/Application Support/Ioser}"
echo "Ioser data dir: $DATA"

echo
echo "== 1. Ioser-started WDA builds still running =="
ps -ax -o pid,pgid,command | grep -E '[x]codebuild test .*WebDriverAgentRunner' || true

echo
echo "== 2. Stop stale builds (INT, then KILL) =="
pkill -INT -f 'xcodebuild test .*WebDriverAgentRunner' 2>/dev/null || true
sleep 2
pkill -KILL -f 'xcodebuild test .*WebDriverAgentRunner' 2>/dev/null || true
sleep 1

echo
echo "== 3. Stop WDA runner inside every booted simulator =="
for udid in $(xcrun simctl list devices booted 2>/dev/null | sed -n 's/.*(\([0-9A-Fa-f-]\{36\}\)).*/\1/p'); do
  echo "  $udid"
  xcrun simctl terminate "$udid" com.facebook.WebDriverAgentRunner.xctrunner 2>/dev/null || true
done

echo
echo "== 4. Simulator states =="
xcrun simctl list devices 2>/dev/null | grep -E 'Booted|Shutting Down' || true

echo
echo "== 5. Ports previously used by Ioser WDA =="
for port in 8100 8102 8104 8106; do
  lsof -nP -iTCP:$port -sTCP:LISTEN 2>/dev/null || true
done

echo
echo "Done. Restart Ioser from the updated build, then click '启动 WDA' again."
echo "The new build scans and kills these stale builds by themselves on every start."
