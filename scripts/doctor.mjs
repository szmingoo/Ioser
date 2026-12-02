import { execFileSync } from 'node:child_process';
console.log(`Ioser 环境检查 · ${process.platform} / ${process.arch}`);
if (process.platform !== 'darwin') {
  console.error('iOS Simulator 和 DMG 构建需要 macOS。当前系统仅支持源码检查、构建和界面预览。');
  process.exit(1);
}
let failed = false;
for (const [label, tool, args] of [
  ['Xcode 路径', '/usr/bin/xcode-select', ['-p']],
  ['Xcode 版本', '/usr/bin/xcodebuild', ['-version']],
  ['iOS Runtime', '/usr/bin/xcrun', ['simctl', 'list', 'runtimes']],
  ['可用设备', '/usr/bin/xcrun', ['simctl', 'list', 'devices', 'available']],
]) {
  try { console.log(`\n${label}\n${execFileSync(tool, args, { encoding: 'utf8', timeout: 30000 }).trim()}`); }
  catch (error) { failed = true; console.error(`${label}检查失败：${error.message}`); }
}
process.exitCode = failed ? 1 : 0;
