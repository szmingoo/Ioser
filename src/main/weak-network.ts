import { spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { isIP } from 'node:net';
import { createInterface } from 'node:readline';
import { requireMac } from './native';
import { weakNetworkProfiles, type WeakNetworkProfileId } from '../shared/weak-network';

const script = String.raw`
set -e
anchor=$1; down=$2; up=$3; ip=$4; family=$5; down_rate=$6; up_rate=$7; loss=$8
pf=/sbin/pfctl
dn=/usr/sbin/dnctl
owned_down=0; owned_up=0; owned_anchor=0; token=
has_pipe() { printf '%s\n' "$1" | /usr/bin/grep -Eq "^0*$2:"; }
cleanup() {
  trap - EXIT
  trap '' HUP INT TERM
  # The Electron process may have closed its output pipes before cleanup begins.
  exec 2>/dev/null
  set +e
  ok=1
  if [ "$owned_anchor" = 1 ]; then
    "$pf" -a "$anchor" -f /dev/null >/dev/null || ok=0
    rules=$("$pf" -a "$anchor" -s dummynet) || ok=0
    [ -z "$rules" ] || ok=0
  fi
  if [ "$owned_down" = 1 ]; then "$dn" pipe "$down" delete >/dev/null || ok=0; fi
  if [ "$owned_up" = 1 ]; then "$dn" pipe "$up" delete >/dev/null || ok=0; fi
  pipes=$("$dn" pipe show) || ok=0
  if [ "$owned_down" = 1 ] && has_pipe "$pipes" "$down"; then ok=0; fi
  if [ "$owned_up" = 1 ] && has_pipe "$pipes" "$up"; then ok=0; fi
  if [ -n "$token" ]; then "$pf" -X "$token" >/dev/null || ok=0; fi
  if [ "$ok" = 1 ]; then echo RESTORED; else echo RESTORE_UNVERIFIED; fi
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
"$pf" -s dummynet | /usr/bin/grep -Fq 'dummynet-anchor "com.apple/*"'
pipes=$("$dn" pipe show)
if has_pipe "$pipes" "$down" || has_pipe "$pipes" "$up"; then exit 1; fi
rules=$(printf 'dummynet in quick %s from %s to any pipe %s\ndummynet out quick %s from any to %s pipe %s\n' "$family" "$ip" "$down" "$family" "$ip" "$up")
printf '%s\n' "$rules" | "$pf" -n -a "$anchor" -f -
"$dn" pipe "$down" config bw "$down_rate"Kbit/s plr "$loss"
owned_down=1
"$dn" pipe "$up" config bw "$up_rate"Kbit/s plr "$loss"
owned_up=1
pipes=$("$dn" pipe show)
has_pipe "$pipes" "$down"
has_pipe "$pipes" "$up"
token=$("$pf" -E 2>&1 | /usr/bin/awk '/Token[[:space:]]*:/ {print $NF}')
[ -n "$token" ]
owned_anchor=1
printf '%s\n' "$rules" | "$pf" -a "$anchor" -f -
verify() {
  "$pf" -s info | /usr/bin/grep -q 'Status: Enabled' || return 1
  actual=$("$pf" -a "$anchor" -s dummynet) || return 1
  printf '%s\n' "$actual" | /usr/bin/grep -Eq "pipe $down([[:space:]]|$)" || return 1
  printf '%s\n' "$actual" | /usr/bin/grep -Eq "pipe $up([[:space:]]|$)" || return 1
  pipes=$("$dn" pipe show) || return 1
  # Ventura's listing can omit one pipe after real traffic creates queues.
  # Both pipes are checked before loading the rules. During traffic, check
  # that both rules remain attached and the pipe listing still sees this lease.
  has_pipe "$pipes" "$down" || has_pipe "$pipes" "$up"
}
verify
echo READY
while IFS= read -r -t 15 line && [ "$line" = keepalive ]; do verify; done
`;

export function validateWeakNetworkAddress(address: unknown) {
  if (typeof address !== 'string' || !isIP(address) || address.includes('%') || /^(127\.|0\.|::(?:0|1)?$|::ffff:)/i.test(address)) {
    throw new Error('请输入被测服务的非回环 IPv4 或 IPv6 地址。');
  }
  return address;
}

export function openWeakNetwork(address: string, profileId: WeakNetworkProfileId) {
  requireMac();
  const profile = weakNetworkProfiles[profileId];
  const pipe = randomInt(20000, 60000);
  const anchor = `com.apple/ioser-${process.pid}-${pipe}`;
  const child = spawn('/usr/bin/sudo', ['-n', '/bin/bash', '-c', script, 'ioser-weak-network', anchor,
    String(pipe), String(pipe + 1), address, isIP(address) === 4 ? 'inet' : 'inet6',
    String(profile.downKbps), String(profile.upKbps), String(profile.lossPercent / 100)], { env: { ...process.env, LC_ALL: 'C' } });
  let detail = '';
  let restored = false;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  child.stdin.on('error', () => {});
  child.stderr.on('data', chunk => { detail = (detail + String(chunk)).slice(-1500); });
  const exited = new Promise<void>(resolve => child.once('close', () => { clearInterval(heartbeat); resolve(); }));
  const ready = new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    void exited.then(() => reject(new Error(detail.trim() || 'macOS 未确认弱网规则生效。')));
    createInterface({ input: child.stdout }).on('line', line => {
      if (line === 'RESTORED') restored = true;
      if (line !== 'READY') return;
      heartbeat = setInterval(() => child.stdin.write('keepalive\n'), 3000);
      resolve();
    });
  });
  return {
    ready, exited,
    async close() {
      clearInterval(heartbeat);
      child.stdin.end();
      await exited;
      return restored;
    }
  };
}
