import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { command, requireMac, xcrun } from './native';
import { validateSimulatorId } from './ios';
import { validateSimulatorBinary } from './macho';
import type { InstalledApplication, PackageVerification, SimulatorApp, SimulatorBuild } from '../shared/types';

const wdaRunner = 'com.facebook.webdriveragentrunner';

export function parseInstalledApplications(value: unknown, userOnly = false): InstalledApplication[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Xcode 未返回有效的已安装应用列表。');
  const applications: InstalledApplication[] = [];
  const apps = value as Record<string, { ApplicationType?: unknown; CFBundleDisplayName?: unknown; CFBundleName?: unknown }>;
  for (const packageName of Object.keys(apps).sort()) {
    if (!userOnly) { applications.push({ packageName }); continue; }
    const metadata = apps[packageName];
    if (metadata?.ApplicationType !== 'User') continue;
    const id = packageName.toLowerCase();
    if (id === wdaRunner || id === `${wdaRunner}.xctrunner`) continue;
    try { validateBundleId(packageName); } catch { continue; }
    const name = [metadata.CFBundleDisplayName, metadata.CFBundleName].find((value): value is string => typeof value === 'string' && !!value.trim());
    applications.push({ packageName, ...(name && { name: name.trim() }) });
  }
  return applications;
}

export async function listInstalledApplications(deviceId: string, userOnly = false, signal?: AbortSignal) {
  validateSimulatorId(deviceId);
  const output = await xcrun(['simctl', 'listapps', deviceId], 15000, signal);
  // CoreSimulator returns an OpenStep plist rather than JSON.
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ioser-apps-'));
  try {
    const file = path.join(directory, 'apps.plist');
    await fs.promises.writeFile(file, output);
    return parseInstalledApplications(JSON.parse(await command('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file], 15000, signal)), userOnly);
  } finally { await fs.promises.rm(directory, { recursive: true, force: true }); }
}

export async function installedAppBundle(deviceId: string, bundleId: string, signal: AbortSignal) {
  validateSimulatorId(deviceId); validateBundleId(bundleId);
  const file = (await xcrun(['simctl', 'get_app_container', deviceId, bundleId, 'app'], 15000, signal)).trim();
  if (!path.isAbsolute(file) || path.extname(file).toLowerCase() !== '.app') throw new Error('无法读取所选 Simulator 应用的 .app 路径。');
  return file;
}

export function validateBundleId(bundleId: string) {
  if (typeof bundleId !== 'string' || bundleId.length > 255 || !/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(bundleId)) throw new Error('Bundle ID 无效，例如 com.example.app。');
  return bundleId;
}
export function validateAppInfo(info: any, appPath: string, architectures: string[], hostArch: string): SimulatorApp {
  if (!Array.isArray(info?.CFBundleSupportedPlatforms) || !info.CFBundleSupportedPlatforms.includes('iPhoneSimulator')) throw new Error('这不是 iOS Simulator 构建。请提供使用 iphonesimulator SDK 编译的 .app；真机 .app 无法运行。');
  if (info.MinimumOSVersion !== undefined && (typeof info.MinimumOSVersion !== 'string' || !/^\d+(?:\.\d+){0,3}$/.test(info.MinimumOSVersion))) throw new Error('应用最低 iOS 版本格式无效。');
  const expected = hostArch === 'arm64' ? 'arm64' : 'x86_64';
  if (!architectures.includes(expected)) throw new Error(`应用架构不兼容：当前 Mac 需要 ${expected}，此 .app 仅包含 ${architectures.join(', ') || '未知架构'}。`);
  return { path: appPath, bundleId: validateBundleId(info.CFBundleIdentifier), name: String(info.CFBundleDisplayName || info.CFBundleName || path.basename(appPath)), version: String(info.CFBundleShortVersionString || info.CFBundleVersion || ''), minimumOS: info.MinimumOSVersion, architectures };
}
export async function inspectApp(appPath: string, matchHost = true): Promise<SimulatorApp> {
  requireMac();
  if (typeof appPath !== 'string' || path.extname(appPath).toLowerCase() !== '.app' || !fs.statSync(appPath).isDirectory()) throw new Error('请选择 Simulator 版 .app 应用目录。');
  const realPath = fs.realpathSync(appPath);
  const info = JSON.parse(await command('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path.join(realPath, 'Info.plist')]));
  const executable = info.CFBundleExecutable;
  if (typeof executable !== 'string' || path.basename(executable) !== executable) throw new Error('应用 CFBundleExecutable 无效。');
  const architectures = (await xcrun(['lipo', '-archs', path.join(realPath, executable)])).trim().split(/\s+/);
  // Detect the physical CPU even when an Intel DMG runs under Rosetta on Apple Silicon.
  const appleSilicon = await command('/usr/sbin/sysctl', ['-n', 'hw.optional.arm64']).catch(() => '0');
  const hostArch = appleSilicon.trim() === '1' ? 'arm64' : (await command('/usr/bin/uname', ['-m'])).trim();
  // Static security analysis can inspect either Simulator architecture without running it.
  const validationArch = matchHost ? hostArch : architectures.includes('arm64') ? 'arm64' : 'x86_64';
  const app = validateAppInfo(info, realPath, architectures, validationArch);
  const binary = fs.readFileSync(path.join(realPath, executable));
  for (const architecture of matchHost ? [hostArch === 'arm64' ? 'arm64' : 'x86_64'] : architectures) validateSimulatorBinary(binary, architecture);
  return app;
}
export function compareVersions(a: string, b: string) {
  if (!/^\d+(?:\.\d+){0,3}$/.test(a) || !/^\d+(?:\.\d+){0,3}$/.test(b)) throw new Error('无法识别应用或 Simulator 的 iOS 版本。');
  const left = a.split('.').map(Number), right = b.split('.').map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i++) { const delta = (left[i] || 0) - (right[i] || 0); if (delta) return Math.sign(delta); }
  return 0;
}
export async function installApp(deviceId: string, appPath: string, expected?: SimulatorApp) {
  validateSimulatorId(deviceId);
  const app = await inspectApp(appPath);
  if (expected && (app.bundleId !== expected.bundleId || app.version !== expected.version)) {
    throw new Error('安装包在批量操作期间发生变化，请重新导入。');
  }
  const version = (await xcrun(['simctl', 'getenv', deviceId, 'SIMULATOR_RUNTIME_VERSION'])).trim();
  if (app.minimumOS && compareVersions(app.minimumOS, version) > 0) throw new Error(`应用至少需要 iOS ${app.minimumOS}，当前 Simulator 为 ${version}。`);
  await xcrun(['simctl', 'install', deviceId, app.path], 300000);
  return app;
}

export async function uninstallApp(deviceId: string, bundleId: string) {
  validateBundleId(bundleId);
  if (!(await listInstalledApplications(deviceId, true)).some(app => app.packageName === bundleId)) {
    throw new Error('所选应用已卸载或不在可卸载的应用列表中，请刷新列表。');
  }
  await xcrun(['simctl', 'uninstall', deviceId, bundleId], 60000);
}

async function readBuild(deviceId: string, bundleId: string): Promise<SimulatorBuild | null> {
  const apps = await listInstalledApplications(deviceId);
  if (!apps.some(app => app.packageName === bundleId)) return null;
  const bundle = await installedAppBundle(deviceId, bundleId, AbortSignal.timeout(15000));
  return readBundleBuild(bundle);
}

async function readBundleBuild(bundle: string): Promise<SimulatorBuild> {
  const info = JSON.parse(await command('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path.join(bundle, 'Info.plist')]));
  return { version: String(info.CFBundleShortVersionString ?? ''), build: String(info.CFBundleVersion ?? '') };
}

export async function verifyInstallation(deviceId: string, app: SimulatorApp): Promise<PackageVerification> {
  const before = await readBuild(deviceId, app.bundleId);
  const expected = await readBundleBuild(app.path);
  await installApp(deviceId, app.path, app);
  try {
    const after = await readBuild(deviceId, app.bundleId);
    const matches = after && after.version === expected.version && after.build === expected.build;
    return { before, after, expected, detail: matches ? undefined : '安装命令已完成，但未核实到目标版本和构建号。' };
  } catch (cause) {
    return { before, after: null, expected, detail: `安装命令已完成，无法读取安装结果：${String(cause)}` };
  }
}

export async function verifyUninstallation(deviceId: string, bundleId: string): Promise<PackageVerification> {
  const before = await readBuild(deviceId, bundleId);
  const container = (await xcrun(['simctl', 'get_app_container', deviceId, bundleId, 'data'], 15000).catch(() => '')).trim();
  await uninstallApp(deviceId, bundleId);
  try {
    const after = await readBuild(deviceId, bundleId);
    const dataRemoved = path.isAbsolute(container)
      ? await fs.promises.stat(container).then(() => false, error => error.code === 'ENOENT' ? true : null)
      : null;
    const detail = after ? '卸载后仍可读取应用。' : dataRemoved === false ? '卸载后原数据容器仍存在。'
      : dataRemoved === null ? '应用已从列表移除，无法核实原数据容器。' : undefined;
    return { before, after, dataRemoved, detail };
  } catch (cause) {
    return { before, after: null, dataRemoved: null, detail: `卸载命令已完成，无法读取卸载结果：${String(cause)}` };
  }
}
