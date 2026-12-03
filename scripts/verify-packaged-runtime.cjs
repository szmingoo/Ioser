const { spawnSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const path = require('node:path');

async function checkRuntime() {
  const { createRequire } = require('node:module');
  const { isAbsolute, join, relative, sep } = require('node:path');
  const { existsSync, statSync } = require('node:fs');
  const appRoot = process.argv[1];
  const resources = process.argv[2];
  const entry = join(appRoot, 'dist', 'main.cjs');
  if (!existsSync(entry)) throw new Error(`找不到应用入口：${entry}`);
  for (const relativePath of ['database/init.sql', 'reports/kea2-report.njk', 'webdriveragent/WebDriverAgent.xcodeproj/project.pbxproj', 'security-service/index.html', 'security-service/zap-setup.html', 'security-service/docker-compose.minio.yml']) {
    const resource = statSync(join(resources, relativePath), { throwIfNoEntry: false });
    if (!resource?.isFile() || !resource.size) throw new Error(`安装包缺少资源或文件为空：${relativePath}`);
  }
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
  for (const name of ['@midscene/ios', '@midscene/shared', 'fast-xml-parser', 'mammoth', 'minio', 'nunjucks', 'pdfjs-dist', 'pg', 'yaml']) {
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
  const check = spawnSync(executable, ['-e', `(${checkRuntime.toString()})().catch(error => { console.error(error); process.exitCode = 1; });`, app, resources], {
    cwd: resources, env, encoding: 'utf8', timeout: 30000, windowsHide: true
  });
  if (check.error || check.status !== 0) {
    const detail = [check.error?.message, check.stderr?.trim(), check.stdout?.trim()].filter(Boolean).join('\n');
    throw new Error(`Ioser 包内运行时校验失败。请在目标架构的系统上执行 npm ci --include=optional 后重新打包。\n${detail || `退出码：${check.status}`}`);
  }
  console.log(check.stdout.trim());
}

async function verifyFirstLaunch(executablePath) {
  const fs = require('node:fs/promises');
  const { tmpdir } = require('node:os');
  const { _electron } = require('playwright');
  const workspace = await fs.mkdtemp(path.join(tmpdir(), 'ioser-first-launch-'));
  const env = { ...process.env, IOSER_DATA_DIR: workspace };
  delete env.ELECTRON_RUN_AS_NODE;
  let application;
  try {
    application = await _electron.launch({ executablePath, args: [], env, timeout: 60000 });
    const page = await application.firstWindow({ timeout: 30000 });
    await page.getByRole('heading', { name: '测试用例', exact: true }).waitFor({ timeout: 30000 });
    const prompt = await fs.readFile(path.join(workspace, 'prompts', 'test-cases.md'), 'utf8');
    const expected = await fs.readFile(path.join(__dirname, '..', 'prompts', 'test-cases.md'), 'utf8');
    if (!expected.trim() || prompt !== expected) throw new Error('首次启动写入的提示词与源码模板不一致。');
    await application.close();
    console.log('安装包首次启动成功，已验证默认提示词。');
  } catch (error) {
    const child = application?.process();
    if (child?.pid && child.exitCode === null) {
      // Playwright launches Electron through a shell on Windows.
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true });
      else child.kill('SIGKILL');
    }
    throw error;
  } finally {
    await fs.rm(workspace, { recursive: true, force: true, maxRetries: 3 });
  }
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
  const target = process.argv[2];
  if (!target) throw new Error('请指定安装包中的 Ioser.app 或 Ioser.exe。');
  const isMacBundle = path.extname(target).toLowerCase() === '.app';
  const executable = isMacBundle ? path.resolve(target, 'Contents', 'MacOS', 'Ioser') : path.resolve(target);
  const resources = isMacBundle ? path.resolve(target, 'Contents', 'Resources') : path.join(path.dirname(executable), 'resources');
  verify(executable, resources);
  verifyFirstLaunch(executable).catch(error => { console.error(error); process.exitCode = 1; });
}
