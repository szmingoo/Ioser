import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { _electron as electron } from 'playwright';

const root = path.resolve('.test-data', 'security-real-' + Date.now()); fs.mkdirSync(root, { recursive: true });
const library = path.join(root, 'security.cjs');
await build({ stdin: { contents: "export * from './src/main/security'; export * from './src/main/security-app';", resolveDir: process.cwd() }, outfile: library, bundle: true, platform: 'node', format: 'cjs', packages: 'external' });
const { SecurityScanner, walkSecurityApp } = createRequire(import.meta.url)(library);
const run = (file, args, env = process.env) => execFileSync(file, args, { env, encoding: 'utf8', timeout: 180000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (check, timeout = 180000) => { const deadline = Date.now() + timeout; while (!(await check())) { if (Date.now() > deadline) throw new Error('Security integration timed out'); await delay(200); } };

// A tiny independent Mach-O fixture for the real Linux MobSF parser on non-Mac hosts.
// This is static-analysis data, not a runnable iOS application. Mac hosts compile UIKit.
function macho(architecture) {
  const buffer = Buffer.alloc(4096), arm = architecture === 'arm64', base = 0x100000000n;
  const u32 = (offset, value) => buffer.writeUInt32LE(value, offset), u64 = (offset, value) => buffer.writeBigUInt64LE(BigInt(value), offset);
  [0xfeedfacf, arm ? 0x100000c : 0x1000007, arm ? 0 : 3, 2, 5, 256, 0x200085, 0].forEach((value, i) => u32(i * 4, value));
  let p = 32; u32(p, 0x19); u32(p + 4, 152); buffer.write('__TEXT', p + 8); u64(p + 24, base); u64(p + 32, 4096); u64(p + 40, 0); u64(p + 48, 4096); u32(p + 56, 7); u32(p + 60, 5); u32(p + 64, 1);
  buffer.write('__text', p + 72); buffer.write('__TEXT', p + 88); u64(p + 104, base + 1024n); u64(p + 112, 8); u32(p + 120, 1024); u32(p + 124, 2); u32(p + 136, 0x80000400);
  p += 152; [0x32, 24, 7, 15 << 16, 18 << 16, 0].forEach((v, i) => u32(p + i * 4, v));
  p += 24; u32(p, 0x80000028); u32(p + 4, 24); u64(p + 8, 1024);
  p += 24; u32(p, 0xe); u32(p + 4, 32); u32(p + 8, 12); buffer.write('/usr/lib/dyld\0', p + 12);
  p += 32; [2, 24, 1536, 1, 1552, 7].forEach((v, i) => u32(p + i * 4, v));
  Buffer.from(arm ? 'c0035fd6' : 'c3', 'hex').copy(buffer, 1024); u32(1536, 1); buffer[1540] = 0x0f; buffer[1541] = 1; u64(1544, base + 1024n); buffer.write('\0_main\0', 1552);
  return buffer;
}
function zipStored(entries) {
  const crc = bytes => { let n = 0xffffffff; for (const byte of bytes) { n ^= byte; for (let i = 0; i < 8; i++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0); } return (n ^ 0xffffffff) >>> 0; };
  const local = [], central = []; let offset = 0;
  for (const [name, data] of entries) {
    const filename = Buffer.from(name), hash = crc(data), header = Buffer.alloc(30), directory = Buffer.alloc(46);
    header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4); header.writeUInt16LE(0x800, 6); header.writeUInt32LE(hash, 14); header.writeUInt32LE(data.length, 18); header.writeUInt32LE(data.length, 22); header.writeUInt16LE(filename.length, 26);
    directory.writeUInt32LE(0x02014b50); directory.writeUInt16LE(20, 4); directory.writeUInt16LE(20, 6); directory.writeUInt16LE(0x800, 8); directory.writeUInt32LE(hash, 16); directory.writeUInt32LE(data.length, 20); directory.writeUInt32LE(data.length, 24); directory.writeUInt16LE(filename.length, 28); directory.writeUInt32LE(offset, 42);
    local.push(header, filename, data); central.push(directory, filename); offset += header.length + filename.length + data.length;
  }
  const index = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(index.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, index, end]);
}

const container = 'ioser-mobsf-smoke-' + randomUUID(), key = randomBytes(32).toString('hex');
let scanner, ui, started = false;
try {
  run('docker', ['info', '--format', '{{.OSType}}']);
  run('docker', ['run', '-d', '--rm', '--name', container, '-p', '127.0.0.1::8000', '-e', 'MOBSF_API_KEY', '-e', 'MOBSF_ASYNC_ANALYSIS=0', '-e', 'MOBSF_DOMAIN_MALWARE_SCAN=0', 'opensecurity/mobile-security-framework-mobsf:v4.6.4'], { ...process.env, MOBSF_API_KEY: key }); started = true;
  const address = run('docker', ['port', container, '8000/tcp']);
  const config = { baseUrl: 'http://' + address, apiKey: key };
  scanner = new SecurityScanner(root, () => {}, { requestTimeout: 1500 });
  console.log('Waiting for isolated MobSF service…');
  await until(async () => { try { await scanner.test(config); return true; } catch { return false; } });
  const results = [];
  for (const architecture of ['arm64', 'x86_64']) {
    const name = 'Fixture-' + architecture + '.app', appPath = path.join(root, name); fs.mkdirSync(appPath);
    const bundleId = 'cn.ioser.security.' + architecture.replace('_', '');
    const plist = `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${bundleId}</string><key>CFBundleExecutable</key><string>Fixture</string><key>CFBundleName</key><string>Ioser Security Fixture</string><key>CFBundleShortVersionString</key><string>1.0</string><key>CFBundleVersion</key><string>1</string><key>CFBundlePackageType</key><string>APPL</string><key>MinimumOSVersion</key><string>15.0</string><key>DTPlatformName</key><string>iphonesimulator</string><key>CFBundleSupportedPlatforms</key><array><string>iPhoneSimulator</string></array><key>NSCameraUsageDescription</key><string>Fixture camera reason</string><key>NSAppTransportSecurity</key><dict><key>NSAllowsArbitraryLoads</key><true/></dict></dict></plist>`;
    fs.writeFileSync(path.join(appPath, 'Info.plist'), plist);
    if (process.platform === 'darwin') {
      const sdk = run('/usr/bin/xcrun', ['--sdk', 'iphonesimulator', '--show-sdk-path']);
      run('/usr/bin/xcrun', ['--sdk', 'iphonesimulator', 'clang', '-target', `${architecture}-apple-ios15.0-simulator`, '-isysroot', sdk, '-fobjc-arc', '-framework', 'UIKit', '-framework', 'Foundation', path.resolve('tests/ios-fixture/main.m'), '-o', path.join(appPath, 'Fixture')]);
      run('/usr/bin/codesign', ['--force', '--sign', '-', appPath]);
      scanner = new SecurityScanner(root, () => {});
    } else {
      fs.writeFileSync(path.join(appPath, 'Fixture'), macho(architecture));
      scanner = new SecurityScanner(root, () => {}, {
        inspect: async file => ({ app: { path: file, bundleId, architectures: [architecture] }, size: await walkSecurityApp(file) }),
        prepare: async (_file, folder) => { const input = path.join(folder, 'input'); fs.mkdirSync(input); const file = path.join(input, 'input.ipa'); fs.writeFileSync(file, zipStored(['Info.plist', 'Fixture'].map(leaf => [`Payload/${name}/${leaf}`, fs.readFileSync(path.join(appPath, leaf))]))); return file; }
      });
    }
    const selected = await scanner.select(appPath), record = scanner.start(selected.id, config);
    console.log(`Analyzing ${architecture} Simulator fixture…`);
    await until(() => !scanner.active, 10 * 60000);
    const result = scanner.read(record.id); assert.equal(result.status, 'completed', result.error); assert(result.reportReady && result.pdfReady, result.reportWarning);
    assert.equal(result.packageName, bundleId); assert.equal(result.versionName, '1.0');
    assert(result.findings.some(item => item.category === 'ATS 网络配置' && item.severity === 'high'));
    assert(result.findings.some(item => item.category === '隐私权限' && /Camera|NSCamera/i.test(item.title + item.description)));
    assert(result.findings.some(item => item.category === 'Mach-O 防护'));
    const raw = JSON.parse(fs.readFileSync(scanner.report(record.id, 'json'), 'utf8')); assert.equal(raw.binary_info.arch.toLowerCase(), architecture.toLowerCase());
    results.push({ id: record.id, architecture, findingCount: result.findingCount, counts: result.counts, pdfReady: result.pdfReady });
  }
  // Exercise actual Electron IPC, safeStorage, local results, filtering and exports against
  // the real reports above; no WDA or simulator is started by this test.
  fs.writeFileSync(path.join(root, 'mobsf-service.env'), `IOSER_MOBSF_API_KEY=${key}\n`);
  const env = { ...process.env, IOSER_DATA_DIR: root }; delete env.ELECTRON_RUN_AS_NODE;
  ui = await electron.launch({ args: ['.'], env });
  const page = await ui.firstWindow(), errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('heading', { name: '测试用例', exact: true }).waitFor();
  await ui.evaluate(({ dialog, shell }, folder) => { const path = process.getBuiltinModule('node:path'); dialog.showSaveDialog = async (...args) => ({ canceled: false, filePath: path.join(folder, 'export.' + args.at(-1).filters[0].extensions[0]) }); shell.openPath = async file => { globalThis.securityOpened = file; return ''; }; }, root);
  await page.getByRole('button', { name: '安全扫描', exact: true }).click();
  await page.getByRole('button', { name: '查看报告', exact: true }).waitFor();
  await page.getByRole('button', { name: '连接配置', exact: true }).click();
  await page.getByRole('heading', { name: 'MobSF 连接配置', exact: true }).waitFor();
  assert.equal(await page.getByLabel('MobSF API Key', { exact: true }).getAttribute('type'), 'password');
  await page.getByLabel('MobSF 服务地址', { exact: true }).fill(config.baseUrl);
  await page.getByRole('button', { name: '保存并测试连接', exact: true }).click();
  await page.locator('.connection-reply').filter({ hasText: 'MobSF 连接成功' }).waitFor();
  assert(!fs.readFileSync(path.join(root, 'security/config.json'), 'utf8').includes(key));
  if (process.platform === 'darwin') {
    await ui.evaluate(({ dialog }, folder) => { const path = process.getBuiltinModule('node:path'); dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path.join(folder, 'Fixture-arm64.app')] }); }, root);
  }
  await page.getByRole('button', { name: '安全扫描', exact: true }).click();
  await page.getByRole('button', { name: '查看报告', exact: true }).waitFor();
  if (process.platform === 'darwin') {
    await page.getByRole('button', { name: '选择 .app', exact: true }).click();
    await page.locator('.security-app strong').filter({ hasText: 'Fixture-arm64.app' }).waitFor();
    await page.getByRole('button', { name: '连接配置', exact: true }).click();
    await page.getByRole('heading', { name: 'MobSF 连接配置', exact: true }).waitFor();
    await page.getByRole('button', { name: '安全扫描', exact: true }).click();
    await page.locator('.security-app strong').filter({ hasText: 'Fixture-arm64.app' }).waitFor();
  }
  await page.getByLabel('安全风险等级', { exact: true }).selectOption('high');
  assert(await page.locator('.security-finding').count() > 0);
  await page.locator('.security-finding > summary').first().click();
  await page.getByLabel('搜索安全检查项', { exact: true }).fill('no-such-finding-123'); await page.getByText('没有符合筛选条件的检查项', { exact: true }).waitFor();
  await page.getByLabel('搜索安全检查项', { exact: true }).fill('');
  await page.getByRole('button', { name: '查看报告', exact: true }).click(); assert((await ui.evaluate(() => globalThis.securityOpened)).endsWith('report.html'));
  await page.getByRole('button', { name: 'MobSF 原始 PDF', exact: true }).click(); assert((await ui.evaluate(() => globalThis.securityOpened)).endsWith('report.pdf'));
  for (const format of ['JSON', 'PDF']) { await page.getByRole('button', { name: '导出 ' + format, exact: true }).click(); await until(() => fs.existsSync(path.join(root, 'export.' + format.toLowerCase()))); }
  assert(fs.readFileSync(path.join(root, 'export.pdf')).subarray(0, 5).equals(Buffer.from('%PDF-')));
  await page.getByRole('button', { name: /^测试用例/ }).click(); await page.reload(); await page.getByRole('button', { name: '安全扫描', exact: true }).click(); await page.getByRole('button', { name: '查看报告', exact: true }).waitFor();
  assert.equal((await page.evaluate(() => window.api.securityState())).scans.length, 2);
  await page.screenshot({ path: path.join(root, 'security.png'), fullPage: true }); assert.deepEqual(errors, []);
  fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify({ mode: process.platform === 'darwin' ? 'native-xcode-app' : 'synthetic-macho-static-only', results }, null, 2));
  console.log(`PASS real MobSF ARM64 + x86_64 analysis, PDF/JSON/HTML, encrypted credentials and Electron results UI. Evidence: ${root}`);
} finally {
  if (scanner?.active) await scanner.cancel(scanner.state().activeId);
  if (ui) await ui.close();
  if (started && /^ioser-mobsf-smoke-[a-f\d-]+$/.test(container)) run('docker', ['rm', '-f', '-v', container]);
}
