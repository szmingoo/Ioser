const { spawnSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const path = require('node:path');

async function checkRuntime() {
  const { createRequire } = require('node:module');
  const { isAbsolute, join, relative, sep } = require('node:path');
  const { existsSync } = require('node:fs');
  const appRoot = process.argv[1];
  const entry = join(appRoot, 'dist', 'main.cjs');
  if (!existsSync(entry)) throw new Error(`找不到应用入口：${entry}`);
  const fromApp = createRequire(entry);
  const modules = join(appRoot, 'node_modules');
  const bundled = (load, name) => {
    const location = load.resolve(name);
    const inside = relative(modules, location);
    if (!inside || inside === '..' || inside.startsWith('..' + sep) || isAbsolute(inside)) {
      throw new Error(`${name} 解析到了包外：${location}`);
    }
    return location;
  };
  const fromSharp = createRequire(bundled(fromApp, 'sharp'));
  for (const name of ['detect-libc', 'semver', '@img/colour']) bundled(fromSharp, name);
  if (process.platform === 'darwin' || process.platform === 'win32') {
    bundled(fromSharp, `@img/sharp-${process.platform}-${process.arch}/sharp.node`);
  }
  if (process.platform === 'darwin') bundled(fromSharp, `@img/sharp-libvips-darwin-${process.arch}/binary`);
  for (const name of ['@midscene/ios', '@midscene/shared', 'fast-xml-parser', 'mammoth', 'nunjucks', 'pdfjs-dist', 'pg']) {
    bundled(fromApp, name);
  }
  const sharp = fromApp('sharp');
  const png = await sharp({ create: { width: 1, height: 1, channels: 3, background: '#123456' } }).png().toBuffer();
  if ((await sharp(png).metadata()).format !== 'png') throw new Error('sharp 的 PNG 读写校验失败。');
  console.log(`包内运行时校验通过：${process.platform}-${process.arch}，sharp ${sharp.versions.sharp}，libvips ${sharp.versions.vips}。`);
}

function verify(executable, resources) {
  const archive = path.join(resources, 'app.asar');
  const app = existsSync(archive) ? archive : path.join(resources, 'app');
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  delete env.NODE_PATH;
  delete env.NODE_OPTIONS;
  delete env.ELECTRON_NO_ASAR;
  const check = spawnSync(executable, ['-e', `(${checkRuntime.toString()})().catch(error => { console.error(error); process.exitCode = 1; });`, app], {
    cwd: resources, env, encoding: 'utf8', timeout: 30000, windowsHide: true
  });
  if (check.error || check.status !== 0) {
    const detail = [check.error?.message, check.stderr?.trim(), check.stdout?.trim()].filter(Boolean).join('\n');
    throw new Error(`Ioser 包内运行时校验失败。请在目标架构的系统上执行 npm ci --include=optional 后重新打包。\n${detail || `退出码：${check.status}`}`);
  }
  console.log(check.stdout.trim());
}

module.exports = function afterPack({ appOutDir, packager, electronPlatformName }) {
  const name = packager.appInfo.productFilename;
  if (electronPlatformName === 'darwin') {
    // Signing runs after this hook. Use the installed Electron to load the packaged files.
    verify(require('electron'), path.join(appOutDir, name + '.app', 'Contents', 'Resources'));
  } else if (electronPlatformName === 'win32') {
    verify(path.join(appOutDir, name + '.exe'), path.join(appOutDir, 'resources'));
  }
};

if (require.main === module) {
  const bundle = process.argv[2];
  if (!bundle) throw new Error('用法：node scripts/verify-packaged-runtime.cjs <Ioser.app 的路径>');
  const contents = path.resolve(bundle, 'Contents');
  verify(path.join(contents, 'MacOS', 'Ioser'), path.join(contents, 'Resources'));
}
