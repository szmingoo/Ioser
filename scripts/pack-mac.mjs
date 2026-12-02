import { execFileSync } from 'node:child_process';
if (process.platform !== 'darwin') {
  console.error('DMG 必须在 macOS 上构建。请将源码复制到 Mac，运行 npm ci && npm run pack；Windows 仅支持开发、构建和界面预览。');
  process.exit(1);
}
const arch = process.argv[2] || process.arch;
if (!['arm64', 'x64'].includes(arch)) throw new Error('仅支持 arm64 或 x64。');
if (arch !== process.arch) throw new Error('请在对应架构的 Mac 上使用匹配架构的 Node.js 安装依赖并打包，避免混入其他架构的原生模块。');
execFileSync('npm', ['run', 'build'], { stdio: 'inherit' });
execFileSync(process.execPath, ['node_modules/electron-builder/out/cli/cli.js', '--mac', 'dmg', `--${arch}`], { stdio: 'inherit' });
