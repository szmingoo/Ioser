import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';

fs.mkdirSync('.test-data', { recursive: true });
fs.mkdirSync('test-results', { recursive: true });
const directory = fs.mkdtempSync(path.resolve('.test-data', 'ui-'));
const env = { ...process.env, IOSER_DATA_DIR: directory }; delete env.ELECTRON_RUN_AS_NODE;
const service = http.createServer((request, response) => {
  response.writeHead(request.headers.authorization === 'test-only-navigation-key' ? 200 : 401, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(request.headers.authorization === 'test-only-navigation-key' ? { content: [], count: 0 } : { error: 'Unauthorized' }));
});
await new Promise(resolve => service.listen(0, '127.0.0.1', resolve));
const serviceUrl = `http://127.0.0.1:${service.address().port}`;
let app = await electron.launch({ args: ['.'], env });
try {
  let page = await app.firstWindow(); await page.getByRole('heading', { name: '测试用例', exact: true }).waitFor();
  const { bounds, workArea, maximized, fullscreen } = await app.evaluate(({ BrowserWindow, screen }) => {
    const main = BrowserWindow.getAllWindows()[0];
    return { bounds: main.getBounds(), workArea: screen.getPrimaryDisplay().workArea, maximized: main.isMaximized(), fullscreen: main.isFullScreen() };
  });
  assert.equal(maximized || fullscreen, false, 'Ioser starts in a normal window');
  const frameTolerance = 12; // Native frame and DPI rounding can change the reported bounds slightly.
  assert(Math.abs(bounds.width - Math.min(1280, Math.floor(workArea.width * 0.88))) <= frameTolerance, 'startup width fits the work area');
  assert(Math.abs(bounds.height - Math.min(800, Math.floor(workArea.height * 0.88))) <= frameTolerance, 'startup height fits the work area');
  assert(Math.abs(bounds.x + bounds.width / 2 - workArea.x - workArea.width / 2) <= frameTolerance, 'window is centered horizontally');
  assert(Math.abs(bounds.y + bounds.height / 2 - workArea.y - workArea.height / 2) <= frameTolerance, 'window is centered vertically');
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('button', { name: '新增用例', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const controls = dialog.locator('input,textarea');
  await controls.nth(0).fill('Simulator 登录回归');
  await controls.nth(1).fill('1. 点击登录。');
  await controls.nth(2).fill('显示首页。');
  await dialog.getByRole('button', { name: /保存/ }).click();
  await page.getByText('Simulator 登录回归', { exact: true }).waitFor();
  await page.screenshot({ path: 'test-results/cases.png', fullPage: true });
  await page.getByRole('button', { name: '安全扫描', exact: true }).click();
  await page.getByRole('heading', { name: '安全扫描', exact: true }).waitFor();
  await page.getByLabel('测试设备', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: '开始扫描', exact: true }).isDisabled(), true);
  assert.equal(await page.getByLabel('MobSF API Key', { exact: true }).count(), 0, 'connection fields live in project settings');
  await page.getByRole('button', { name: '连接配置', exact: true }).click();
  await page.getByRole('heading', { name: 'MobSF 连接配置', exact: true }).waitFor();
  await page.locator('.security-settings-card[aria-busy="false"]').waitFor();
  assert.equal(await page.getByLabel('MobSF API Key', { exact: true }).getAttribute('type'), 'password');
  assert.equal(await page.getByLabel('MobSF 服务地址', { exact: true }).inputValue(), 'http://127.0.0.1:18001');
  await page.getByLabel('MobSF API Key', { exact: true }).fill('test-only-navigation-key');
  await page.getByRole('button', { name: '显示 MobSF API Key', exact: true }).click();
  assert.equal(await page.getByLabel('MobSF API Key', { exact: true }).getAttribute('type'), 'text');
  await page.getByLabel('MobSF 服务地址', { exact: true }).fill(serviceUrl);
  await page.getByRole('button', { name: '保存并测试连接', exact: true }).click();
  await page.locator('.connection-reply').filter({ hasText: 'MobSF 连接成功' }).waitFor();
  assert.equal(await page.getByLabel('MobSF API Key', { exact: true }).getAttribute('type'), 'password');
  assert(!fs.readFileSync(path.join(directory, 'security/config.json'), 'utf8').includes('test-only-navigation-key'));
  await page.locator('#workspace-navigation').focus(); await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('.sidebar').getBoundingClientRect().width < 80);
  assert.equal(await page.getByRole('button', { name: '安全扫描', exact: true }).getAttribute('title'), '安全扫描');
  await page.getByRole('button', { name: '安全扫描', exact: true }).click();
  await page.getByRole('heading', { name: '安全扫描', exact: true }).waitFor();
  await page.getByText(`MobSF 服务：${serviceUrl}`, { exact: true }).waitFor();
  await page.getByRole('button', { name: '连接配置', exact: true }).click();
  await page.getByRole('heading', { name: 'MobSF 连接配置', exact: true }).waitFor();
  await page.locator('.security-settings-card[aria-busy="false"]').waitFor();
  assert.equal(await page.getByLabel('MobSF API Key', { exact: true }).inputValue(), 'test-only-navigation-key');
  await page.reload();
  await page.locator('.sidebar.is-collapsed').waitFor();
  assert.equal(await page.locator('.sidebar.is-collapsed').count(), 1);
  await page.getByRole('button', { name: 'MobSF 连接配置', exact: true }).click();
  await page.getByRole('heading', { name: 'MobSF 连接配置', exact: true }).waitFor();
  await page.locator('.security-settings-card[aria-busy="false"]').waitFor();
  assert.equal(await page.getByLabel('MobSF 服务地址', { exact: true }).inputValue(), serviceUrl);
  assert.equal(await page.getByLabel('MobSF API Key', { exact: true }).inputValue(), 'test-only-navigation-key');
  await page.screenshot({ path: 'test-results/security-config-collapsed.png', fullPage: true });
  await page.locator('.sidebar-spacer').click();
  await page.waitForFunction(() => document.querySelector('.sidebar').getBoundingClientRect().width > 200);
  await page.getByRole('button', { name: '安全扫描', exact: true }).click();
  assert.equal(await page.locator('.sidebar-toggle').count(), 0, 'sidebar now toggles through its blank area or keyboard');
  const minioSecret = 'fixture-minio-secret';
  await page.evaluate(secretKey => window.api.minioSave({
    endpoint: 'http://127.0.0.1:19093', bucket: 'ioser', prefix: 'regression', accessKey: 'ioser', secretKey
  }), minioSecret);
  assert.equal(await page.evaluate(async () => (await window.api.minioState()).config.secretKey), '');
  await page.getByRole('button', { name: 'MinIO 连接配置', exact: true }).click();
  const revealMinio = page.getByRole('button', { name: '显示 MinIO Secret Key', exact: true });
  const minioKey = page.getByLabel('Secret Key', { exact: true });
  await revealMinio.waitFor();
  assert.equal(await minioKey.inputValue(), '');
  assert.equal(await minioKey.getAttribute('type'), 'password');
  await revealMinio.click();
  await page.getByRole('button', { name: '隐藏 MinIO Secret Key', exact: true }).waitFor();
  assert.equal(await minioKey.inputValue(), minioSecret);
  await page.getByRole('button', { name: '隐藏 MinIO Secret Key', exact: true }).click();
  assert.equal(await minioKey.getAttribute('type'), 'password');
  assert(!fs.readFileSync(path.join(directory, 'minio.json'), 'utf8').includes(minioSecret));
  await page.getByRole('button', { name: '数据库配置', exact: true }).click();
  await page.getByRole('heading', { name: '数据库配置', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: '部署环境', exact: true }).isEnabled(), true);
  await page.getByRole('button', { name: 'MobSF 连接配置', exact: true }).click();
  await page.locator('.security-settings-card[aria-busy="false"]').waitFor();
  assert.equal(await page.getByRole('button', { name: '部署环境', exact: true }).isEnabled(), true);
  await page.getByRole('button', { name: '安全扫描', exact: true }).click();
  const navigation = await page.locator('nav > button').allTextContents();
  assert(navigation[0].includes('测试用例') && navigation[1].includes('安装升级') && navigation[2].includes('安全扫描'));
  const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  assert.equal(await page.locator('.sidebar-foot span').last().innerText(), `v${version}`);
  await page.screenshot({ path: 'test-results/security.png', fullPage: true });
  await app.evaluate(({ ipcMain }) => {
    const baseline = { name: 'Baseline.app', bundleId: 'com.example.diff', version: '1.0', bytes: 100, architectures: ['arm64'] };
    const target = { ...baseline, name: 'Target.app', version: '1.1' };
    const replace = (channel, fn) => { ipcMain.removeHandler(channel); ipcMain.handle(channel, fn); };
    replace('app-diff:pick', (_event, input) => input === 'baseline' ? baseline : target);
    replace('app-diff:compare', () => ({
      id: 'diff-report', baseline, target, unchangedFiles: 0, unchangedSymbols: 0, notes: [],
      symbols: [{ path: 'Example', name: '_fixture', architecture: 'arm64', kind: 'changed', baselineBytes: 4, targetBytes: 4 }],
      files: [{ path: 'Info.plist', kind: 'changed', baselineBytes: 30, targetBytes: 34 }]
    }));
    replace('app-diff:evidence', () => ({ baseline: '01 02\n', target: '01 03\n', truncated: false }));
    replace('app-diff:export', (_event, id) => id === 'diff-report');
  });
  await page.getByRole('button', { name: '版本差异', exact: true }).click();
  await page.getByRole('heading', { name: '版本差异', exact: true }).waitFor();
  const compareApps = page.getByRole('button', { name: '开始对比', exact: true });
  assert(await compareApps.isDisabled());
  await page.getByRole('button', { name: '选择基准 .app', exact: true }).click();
  await page.getByRole('button', { name: '选择新版 .app', exact: true }).click();
  await compareApps.click();
  await page.getByRole('button', { name: '查看字节差异', exact: true }).click();
  await page.getByText('01 03', { exact: true }).waitFor();
  await page.getByRole('button', { name: '包内文件 (1)', exact: true }).click();
  await page.getByText('Info.plist', { exact: true }).waitFor();
  const searchDiff = page.getByRole('textbox', { name: '搜索差异' });
  await searchDiff.fill('missing');
  await page.getByText('没有符合筛选条件的差异。', { exact: true }).waitFor();
  await searchDiff.fill('');
  await page.getByRole('button', { name: '下载差异报告', exact: true }).click();
  await page.getByText('差异报告已保存。', { exact: true }).waitFor();
  await page.getByRole('button', { name: '测试用例', exact: true }).click();
  await page.getByRole('button', { name: '版本差异', exact: true }).click();
  await page.getByText('Info.plist', { exact: true }).waitFor();
  await page.getByRole('button', { name: '模拟器配置', exact: true }).click();
  await page.getByRole('heading', { name: '模拟器配置', exact: true }).waitFor();
  await page.getByRole('button', { name: '前往安装升级', exact: true }).click();
  await page.getByRole('heading', { name: '安装升级', exact: true }).waitFor();
  await page.getByRole('button', { name: '导入 .app', exact: true }).waitFor();
  assert.equal(await page.locator('main').getByRole('button', { name: '安装升级', exact: true }).isEnabled(), false);
  assert.equal(await page.getByRole('button', { name: '卸载应用', exact: true }).isEnabled(), false);
  if (process.platform === 'win32') {
    await page.getByText('没有已启动的模拟器。', { exact: false }).waitFor();
    await page.getByRole('button', { name: '前往模拟器配置', exact: true }).click();
    await page.getByRole('heading', { name: '模拟器配置', exact: true }).waitFor();
    await page.getByRole('button', { name: '前往安装升级', exact: true }).click();
  }
  assert.equal(await page.getByText(/MuMu|ADB|真机连接/).count(), 0);
  await page.screenshot({ path: 'test-results/installation.png', fullPage: true });
  await page.getByRole('button', { name: '模拟器配置', exact: true }).click();
  await page.screenshot({ path: 'test-results/simulators.png', fullPage: true });
  await page.getByRole('button', { name: '性能监控', exact: true }).click();
  await page.getByRole('heading', { name: '性能监控', exact: true }).waitFor();
  await page.screenshot({ path: 'test-results/performance.png', fullPage: true });
  await page.getByRole('button', { name: '稳定性测试', exact: true }).click();
  await page.getByRole('heading', { name: '稳定性测试', exact: true }).waitFor();
  const mode = page.getByRole('combobox', { name: '运行方式', exact: true });
  assert.equal(await mode.inputValue(), 'script');
  assert.equal(await page.getByRole('button', { name: 'WDA 自动探索', exact: true }).count(), 0);
  await mode.selectOption('exploration');
  await page.getByLabel('测试时长', { exact: true }).waitFor();
  await mode.selectOption('script');
  await page.getByLabel('循环轮数', { exact: true }).waitFor();
  await page.getByRole('button', { name: '历史记录', exact: true }).click();
  await page.getByText('暂无稳定性测试记录。', { exact: true }).waitFor();
  await page.getByRole('button', { name: '返回稳定性测试', exact: true }).click();
  await mode.waitFor();
  await page.screenshot({ path: 'test-results/stability.png', fullPage: true });
  await page.getByRole('button', { name: '探索性测试', exact: true }).click();
  await page.getByRole('heading', { name: '探索性测试', exact: true }).waitFor();
  const toggle = page.getByRole('checkbox', { name: '逐步截图', exact: true });
  assert.equal(await toggle.isChecked(), false);
  await toggle.check(); await page.reload();
  await page.getByRole('button', { name: '探索性测试', exact: true }).click();
  await toggle.waitFor();
  assert.equal(await toggle.isChecked(), true);
  assert.equal(await page.getByLabel('测试时长', { exact: true }).inputValue(), '20');
  await page.getByLabel('Figma 链接', { exact: true }).fill('https://www.figma.com/design/FixtureKey/Screen?node-id=1-1');
  await page.getByRole('button', { name: '稳定性测试', exact: true }).click();
  assert.equal(await page.getByLabel('Figma 链接', { exact: true }).count(), 0);
  await page.getByRole('button', { name: '探索性测试', exact: true }).click();
  assert.match(await page.getByLabel('Figma 链接', { exact: true }).inputValue(), /FixtureKey/);
  await page.screenshot({ path: 'test-results/exploration.png', fullPage: true });
  await page.getByRole('button', { name: '页面对比', exact: true }).click();
  await page.getByRole('heading', { name: '页面对比', exact: true }).waitFor();
  await page.getByRole('button', { name: '历史记录', exact: true }).click();
  await page.getByText('暂无页面对比记录。', { exact: true }).waitFor();
  await page.locator('.sidebar').getByRole('button', { name: 'Figma 连接配置', exact: true }).click();
  const token = page.getByLabel('Figma 个人访问令牌', { exact: true });
  await token.fill('fixture-token-for-storage');
  await page.getByRole('button', { name: '保存令牌', exact: true }).click();
  await page.getByText('令牌已加密保存。', { exact: false }).waitFor();
  assert.equal(await token.getAttribute('type'), 'password');
  await page.getByRole('button', { name: '显示令牌', exact: true }).click();
  assert.equal(await token.getAttribute('type'), 'text');
  assert.doesNotMatch(fs.readFileSync(path.join(directory, 'figma.json'), 'utf8'), /fixture-token-for-storage/);
  await page.evaluate(async () => {
    const { settings } = await window.api.state();
    await window.api.saveSettings({ ...settings, model: { ...settings.model, apiKey: 'fixture-legacy-key' } });
  });
  await app.close();
  const settingsFile = path.join(directory, 'settings.json');
  const { model: { baseUrl, encryptedKey }, ...general } = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  assert(encryptedKey);
  const legacy = {
    ...general,
    text: { baseUrl, model: 'legacy-text-model', encryptedKey: '' },
    vision: { baseUrl, model: 'legacy-vision-model', family: 'minicpm-v', encryptedKey },
  };
  fs.writeFileSync(settingsFile, JSON.stringify(legacy));
  const visualId = '5c308bb3-6b6b-43fa-a913-f66409565153';
  const visualFolder = path.join(directory, 'visual-comparisons', visualId);
  fs.mkdirSync(visualFolder, { recursive: true });
  fs.writeFileSync(path.join(visualFolder, 'comparison.json'), JSON.stringify({
    id: visualId, figmaUrl: 'https://www.figma.com/design/FixtureKey?node-id=1-2', caseId: 1, caseName: '对比报告用例',
    deviceLabel: 'iPhone fixture', status: 'completed', startedAt: new Date().toISOString(), reportReady: true,
    designSize: '100 × 200', screenshotSize: '100 × 200',
    result: {
      comparable: true, summary: '页面背景有差异', warnings: [], counts: { high: 0, medium: 1, low: 0 }, modelName: 'fixture-vision', limitation: '基于 iOS 无障碍树和截图',
      issues: [{ id: 1, title: '背景颜色不同', severity: 'medium', category: 'color', source: 'visual' }],
      measurements: [{ name: '标题', selector: 'title', property: '横向位置', expected: '10.0%', actual: '10.0%', passed: true }],
      pixel: { diffPercent: 5, ssim: 0.95, colorThreshold: 16, comparedPixels: 100, warnings: [], regions: [] }
    }
  }));
  const visualHtml = '<!doctype html><title>测试对比报告</title>';
  fs.writeFileSync(path.join(visualFolder, 'report.html'), visualHtml);
  app = await electron.launch({ args: ['.'], env });
  page = await app.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('button', { name: '模型配置', exact: true }).click();
  await page.getByText(/已载入旧版用例生成和界面执行模型/).waitFor();
  const vision = page.getByRole('region', { name: '多模态模型', exact: true }).getByLabel('模型名称', { exact: true });
  const text = page.getByRole('region', { name: '文本模型', exact: true }).getByLabel('模型名称', { exact: true });
  assert.equal(await vision.inputValue(), 'legacy-vision-model');
  assert.equal(await text.inputValue(), 'legacy-text-model');
  await vision.fill('qwen3-vl-test');
  await page.getByRole('button', { name: '保存配置', exact: true }).click();
  await page.getByText('模型配置已保存', { exact: true }).waitFor();
  const models = JSON.parse(fs.readFileSync(path.join(directory, 'settings.json'), 'utf8'));
  assert.equal(models.model.model, 'qwen3-vl-test');
  assert.equal(models.textModel.model, 'legacy-text-model');
  assert.equal(models.text, undefined);
  assert.equal(models.vision, undefined);
  assert.equal(models.model.legacyFamily, undefined);
  assert.equal(models.model.apiKey, undefined);
  assert.equal((await page.evaluate(() => window.api.state())).settings.model.apiKey, 'fixture-legacy-key');
  await page.getByText(/Midscene 已自动选择 qwen3-vl/).waitFor();
  const modelBackup = fs.readFileSync(settingsFile + '.legacy-models-backup', 'utf8');
  assert.deepEqual(JSON.parse(modelBackup), legacy);
  assert.doesNotMatch(modelBackup, /fixture-legacy-key/);
  await page.getByRole('button', { name: '页面对比', exact: true }).click();
  await page.getByRole('button', { name: '历史记录', exact: true }).click();
  await page.getByRole('button', { name: '查看详情', exact: true }).click();
  await page.getByText('背景颜色不同', { exact: false }).waitFor();
  await page.getByRole('tab', { name: '视图实测（1）' }).click();
  await page.getByRole('cell', { name: '横向位置' }).waitFor();
  await page.getByRole('tab', { name: '像素与 SSIM' }).click();
  await page.getByText('0.9500', { exact: true }).waitFor();
  const visualExport = path.join(directory, 'visual-export.html');
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, visualExport);
  const downloadReport = page.getByRole('region', { name: '对比详情' }).getByRole('button', { name: '下载报告', exact: true });
  await downloadReport.click();
  await downloadReport.and(page.locator(':enabled')).waitFor();
  assert.equal(await fs.promises.readFile(visualExport, 'utf8'), visualHtml);
  await page.getByRole('button', { name: '测试用例', exact: true }).click();
  await page.getByRole('button', { name: '导入用例', exact: true }).click();
  const caseForm = page.getByRole('dialog');
  await caseForm.getByLabel('用例名称').fill('三字段用例');
  await caseForm.getByLabel('操作步骤').fill('点击确认');
  await caseForm.getByLabel('预期结果').fill('显示提示');
  await caseForm.getByRole('button', { name: '确认导入', exact: true }).click();
  await page.getByText('三字段用例', { exact: true }).waitFor();
  await page.getByRole('button', { name: '安全扫描', exact: true }).click();
  await page.getByLabel('测试设备', { exact: true }).waitFor();
  await page.getByRole('combobox', { name: '扫描应用', exact: true }).waitFor();
  assert.equal(await page.getByLabel('扫描方式', { exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: /选择.*\.app/ }).count(), 0);
  assert(await page.getByRole('button', { name: '开始扫描', exact: true }).isDisabled());
  assert.equal(await page.getByRole('button', { name: 'ZAP 连接配置', exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: /导入.*ZAP.*报告/ }).count(), 0);
  assert.equal(await page.evaluate(() => Object.keys(window.api).some(name => name.startsWith('zap'))), false);
  await page.locator('#workspace-navigation').focus(); await page.keyboard.press('Enter');
  await page.locator('.sidebar.is-collapsed').waitFor();
  await app.close(); app = await electron.launch({ args: ['.'], env });
  page = await app.firstWindow(); page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('heading', { name: '测试用例', exact: true }).waitFor();
  await page.locator('.sidebar.is-collapsed').waitFor();
  assert.equal(await page.locator('.sidebar.is-collapsed').count(), 1, 'sidebar preference survives a full application restart');
  await page.getByRole('button', { name: 'MobSF 连接配置', exact: true }).click();
  await page.locator('.security-settings-card[aria-busy="false"]').waitFor();
  assert.equal(await page.getByLabel('MobSF API Key', { exact: true }).inputValue(), 'test-only-navigation-key', 'encrypted key survives restart');
  await page.screenshot({ path: 'test-results/security-config-collapsed.png', fullPage: true });

  const stoppedSimulator = { id: '11111111-1111-4111-8111-111111111111', label: 'iPhone SE fixture', state: 'shutdown', simulatorState: 'Shutdown' };
  const bootedSimulator = { id: '22222222-2222-4222-8222-222222222222', label: 'iPhone 15 fixture', state: 'unconfigured', simulatorState: 'Booted' };
  const readySimulator = { id: '33333333-3333-4333-8333-333333333333', label: 'iPhone 16 fixture', state: 'device', simulatorState: 'Booted' };
  await assert.rejects(page.evaluate(() => window.api.shutdownSimulator('all')), /Simulator UDID 无效/);
  await app.evaluate(({ ipcMain }, { devices, diagnosticsDevice, shutdownDevice }) => {
    globalThis.simulatorFixture = devices;
    for (const channel of ['devices', 'devices:boot', 'devices:wda', 'devices:screenshot', 'devices:logs', 'devices:shutdown']) ipcMain.removeHandler(channel);
    ipcMain.handle('devices', () => globalThis.simulatorFixture);
    ipcMain.handle('devices:boot', (_, id) => {
      if (id !== shutdownDevice) throw new Error('Boot requested for the wrong simulator');
      globalThis.simulatorFixture = globalThis.simulatorFixture.map(device => device.id === id
        ? { ...device, state: 'device', simulatorState: 'Booted' } : device);
      return globalThis.simulatorFixture;
    });
    ipcMain.handle('devices:wda', (_, id) => {
      if (id !== diagnosticsDevice) throw new Error('WDA retry requested for the wrong simulator');
      globalThis.simulatorFixture = globalThis.simulatorFixture.map(device => device.id === id
        ? { ...device, state: 'device', wdaStartup: undefined } : device);
      return globalThis.simulatorFixture;
    });
    ipcMain.handle('devices:screenshot', (_, id) => {
      if (id !== diagnosticsDevice) throw new Error('Screenshot requested for the wrong simulator');
      return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWMoC7oOAALhAaDDkk2VAAAAAElFTkSuQmCC';
    });
    ipcMain.handle('devices:logs', (_, deviceId, buffer) => {
      if (deviceId !== diagnosticsDevice) throw new Error('Logs requested for the wrong simulator');
      return { deviceId, buffer, text: 'Simulator log fixture', capturedAt: new Date().toISOString(), truncated: false };
    });
    ipcMain.handle('devices:shutdown', (_, id) => {
      if (id !== shutdownDevice) throw new Error('Shutdown requested for the wrong simulator');
      globalThis.simulatorFixture = globalThis.simulatorFixture.map(device => device.id === id
        ? { ...device, state: 'shutdown', simulatorState: 'Shutdown' } : device);
      return globalThis.simulatorFixture;
    });
  }, { devices: [stoppedSimulator, bootedSimulator, readySimulator], diagnosticsDevice: bootedSimulator.id, shutdownDevice: stoppedSimulator.id });
  await page.getByRole('button', { name: '模拟器配置', exact: true }).click();
  const simulatorCards = page.locator('.device-card');
  await simulatorCards.first().getByText(readySimulator.label, { exact: true }).waitFor();
  const waitingCard = simulatorCards.nth(1);
  await waitingCard.getByText('待启动 WDA', { exact: true }).waitFor();
  assert.equal(await waitingCard.getByRole('button', { name: '重试 WDA', exact: true }).count(), 0);
  await simulatorCards.last().getByText('未启动', { exact: true }).waitFor();
  assert.deepEqual(await simulatorCards.locator('h3').allTextContents(), [readySimulator.label, bootedSimulator.label, stoppedSimulator.label]);
  assert(await simulatorCards.last().getByRole('button', { name: '查看截图', exact: true }).isDisabled());
  assert(await simulatorCards.last().getByRole('button', { name: '查看运行日志', exact: true }).isDisabled());
  await waitingCard.getByRole('button', { name: '查看截图', exact: true }).click();
  const screenshot = page.getByRole('img', { name: `实时截图 · ${bootedSimulator.label}` });
  await screenshot.waitFor();
  await screenshot.evaluate(image => image.decode());
  await page.keyboard.press('Escape');
  await screenshot.waitFor({ state: 'hidden' });
  await waitingCard.getByRole('button', { name: '查看运行日志', exact: true }).click();
  const logs = page.getByRole('dialog', { name: 'Simulator 运行日志' });
  await logs.getByText('Simulator log fixture', { exact: true }).waitFor();
  await logs.getByRole('button', { name: '关闭日志', exact: true }).click();
  await page.getByRole('button', { name: '检测模拟器', exact: true }).and(page.locator(':enabled')).waitFor();
  await app.evaluate((_, devices) => { globalThis.simulatorFixture = devices; }, [
    { ...bootedSimulator, wdaStartup: 'starting' },
    { ...readySimulator, state: 'offline' },
    { ...stoppedSimulator, state: 'device', simulatorState: 'Booted' }
  ]);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await simulatorCards.first().getByText(stoppedSimulator.label, { exact: true }).waitFor();
  await simulatorCards.nth(1).getByText('正在启动 WDA…', { exact: true }).waitFor();
  await simulatorCards.first().getByRole('button', { name: '关闭模拟器', exact: true }).click();
  await simulatorCards.last().getByText(stoppedSimulator.label, { exact: true }).waitFor();
  await simulatorCards.last().getByRole('button', { name: '启动模拟器', exact: true }).click();
  await simulatorCards.first().getByText(stoppedSimulator.label, { exact: true }).waitFor();
  await simulatorCards.first().getByText('已连接', { exact: true }).waitFor();
  await app.evaluate((_, deviceId) => {
    globalThis.simulatorFixture = globalThis.simulatorFixture.map(device => device.id === deviceId
      ? { ...device, wdaStartup: 'failed' } : device);
  }, bootedSimulator.id);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await simulatorCards.nth(1).getByText('WDA 启动失败', { exact: true }).waitFor();
  await simulatorCards.nth(1).getByRole('button', { name: '重试 WDA', exact: true }).click();
  await simulatorCards.filter({ hasText: bootedSimulator.label }).getByText('已连接', { exact: true }).waitFor();
  assert.equal(await simulatorCards.count(), 3, 'shutting down a simulator retains its instance');
  assert.deepEqual(errors, []);
  console.log('Electron UI smoke passed: cases, service settings, UI comparison and export, version difference, MobSF security modes, sidebar navigation, Simulator .app, performance and stability.');
} finally { await app.close(); await new Promise(resolve => { service.close(resolve); service.closeAllConnections(); }); }
