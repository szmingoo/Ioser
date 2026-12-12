import { app, BrowserWindow, ipcMain, dialog, shell, Menu, screen } from 'electron';
import fs from 'node:fs';
import { atomicWrite } from './atomic-write';
import { FigmaConfiguration } from './figma-config';
import { figmaFrame, figmaPng } from './figma';
import { VisualComparisons } from './visual-comparison';
import type { VisualSnapshot } from './visual-window';
import { deployLocalService, localServiceUrl } from './local-services';
import { CodeScans } from './code-scans';
import { dockerContexts, normalizeOcrSettings } from './code-scan-docker';
import { codeScanDocument } from './code-scan-export';
import { gitLabUrl } from './gitlab';
import { codeScanLabels, codeScanSourceUrl } from '../shared/code-scan';
import path from 'node:path';
import { Store } from './store';
import { Runner } from './runner';
import { Database, defaultDatabaseConfig, sameDatabaseTarget } from './database';
import { StabilityLoops, validateStabilityLoop } from './stability-loop';
import { renderStabilityLoopReport } from './stability-loop-report';
import { loopNativeReportLabel, loopNativeReportReady, type StabilityLoopInput } from '../shared/stability-loop';
import { PerformanceMonitor } from './performance';
import { SecurityScanner } from './security';
import { SecurityConfiguration } from './security-config';
import { ServiceConnections } from './service-connections';
import { StabilityRunner, validateStabilityOptions } from './stability';
import { StabilityRules } from './stability-rules';
import { installedApplications, validatePackageName } from './performance-probe';
import { retainedRuns, cleanOldReports, renderWeakNetworkReport } from './reports';
import { validateCases, validateProject, validateModelConfig, redact } from './domain';
import { generateCases, listModels, testModelConnection } from './models';
import { deployLmStudioModel, stopLmStudioModel } from './lm-studio-deploy';
import type { LmStudioDeployProgress } from '../shared/model-config';
import { MinioConfiguration, minioStorage } from './minio-config';
import { Regressions } from './regression';
import { AppVersionDiff, validateAppDiffInput } from './app-version-diff';
import { readRequirement } from './documents';
import { prepareRuntimeProfile } from './profile';
import { inspectApp, installApp, installedAppBundle, listInstalledApplications, uninstallApp, validateBundleId, verifyInstallation, verifyUninstallation } from './apps';
import { weakNetworkProfiles, type WeakNetworkProfileId } from '../shared/weak-network';
import { validateWeakNetworkAddress } from './weak-network';
import { WdaManager } from './wda-manager';
import { configureReportResources } from './kea-report';
import { deviceWdaUrl, listDevices, listSimulators, readDeviceLogs, screenshot, connectDevice, bootSimulator, showSimulator, shutdownSimulator, validateSimulatorId } from './ios';
import { findDevice, selectedDeviceIds } from '../shared/devices';
import type { ModelKind, WorkspaceModel } from '../shared/model-config';
import type { DatabaseConfig, LocalService, PackageOperationResult, SecurityScanInput, Settings, TestCase } from '../shared/types';

declare const IOSER_DEFAULT_PROMPT: string;

app.setName('Ioser');
let win: BrowserWindow;
let store: Store;
let runner: Runner;
let database: Database;
let performanceMonitor: PerformanceMonitor;
let securityScanner: SecurityScanner;
const deploying = new Set<LocalService>();
let figmaConfiguration: FigmaConfiguration;
let visualComparisons: VisualComparisons;
let minioConfiguration: MinioConfiguration;
let regressions: Regressions;
let codeScans: CodeScans;
const appVersionDiff = new AppVersionDiff();
let securityConfiguration: SecurityConfiguration;
let serviceConnections: ServiceConnections;
let stabilityRunner: StabilityRunner;
let stabilityLoops: StabilityLoops;
let stabilityRules: StabilityRules;
let generation: AbortController | undefined;
let closing = false;
let wdaManager: WdaManager;
const importedApps = new Set<string>();
const applicationChanges = new Set<string>();
const shuttingDownSimulators = new Set<string>();
const bootingSimulators = new Set<string>();
const failedWdaStarts = new Map<string, string>();

const appRoot = path.resolve(__dirname, '..');
const resourcesRoot = path.resolve(process.resourcesPath);
// Electron can be launched with an explicit app path. Detect the packaged
// layout as well, since extraResources are siblings of app/ or app.asar.
const packaged = app.isPackaged || (
  path.relative(resourcesRoot, path.dirname(appRoot)) === '' && ['app', 'app.asar'].includes(path.basename(appRoot))
);
const resourceRoot = packaged ? resourcesRoot : appRoot;
const securityResources = packaged ? path.join(resourceRoot, 'security-service') : resourceRoot;
const dataPath = process.env.IOSER_DATA_DIR ? path.resolve(process.env.IOSER_DATA_DIR) : path.join(app.getPath('appData'), 'Ioser');
const deviceDataPath = dataPath;
const runtimePath = prepareRuntimeProfile(dataPath, app.getPath('userData'));
app.setPath('userData', runtimePath);
app.setPath('sessionData', runtimePath);
function handle(name: string, fn: (...args: any[]) => any) {
  ipcMain.handle(name, async (event, ...args) => {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) throw new Error('请求来源无效。');
    try { return await fn(...args); }
    catch (error: any) { throw new Error(redact(error?.message || String(error), [store.settings.model.apiKey, store.settings.textModel?.apiKey || '', figmaConfiguration?.token, database.config.password, securityConfiguration?.value.apiKey, minioConfiguration?.current().secretKey, codeScans?.gitlab.reveal()].filter((key): key is string => Boolean(key)))); }
  });
}
function assertDevice(id: string) {
  if (!id || typeof id !== 'string' || !/^[\w.:\-]+$/.test(id)) throw new Error('设备 ID 无效。');
}
async function bootedSimulator(id: string) {
  const key = validateSimulatorId(id).toLowerCase();
  const device = (await listSimulators()).find(item => item.id.toLowerCase() === key);
  if (device?.simulatorState !== 'Booted') throw new Error('请先启动所选 iOS Simulator，再刷新模拟器列表。');
  return device;
}
function checkApplicationChange(id: string) {
  checkSimulatorShutdown(id);
  if (bootingSimulators.has(id.toLowerCase())) throw new Error('所选模拟器正在开机，请等待完成。');
  if (applicationChanges.has(id.toLowerCase())) throw new Error('所选模拟器正在安装、升级或卸载应用，请等待操作完成。');
  if (regressions?.isUsingDevice(id)) throw new Error('所选模拟器正在录制或回放，请等待结束。');
  if (stabilityLoops?.isUsingDevice(id)) throw new Error('所选模拟器正在运行稳定性测试，请等待结束。');
}
function checkSimulatorShutdown(id: string) {
  if (shuttingDownSimulators.has(id.toLowerCase())) throw new Error('所选模拟器正在关机，请等待完成。');
}
function simulatorHasActiveWork(key: string) {
  return runner.active?.deviceIds.some(id => id.toLowerCase() === key) ||
    stabilityRunner.active?.deviceId.toLowerCase() === key || securityScanner.preparingDeviceId?.toLowerCase() === key ||
    performanceMonitor.activeDeviceId?.toLowerCase() === key;
}
async function startSimulatorWda(id: string) {
  const simulatorId = validateSimulatorId(id);
  const key = simulatorId.toLowerCase();
  checkApplicationChange(simulatorId);
  if (simulatorHasActiveWork(key)) throw new Error('请等待所选模拟器上的任务结束后再启动 WDA。');
  failedWdaStarts.delete(key);
  try { return await wdaManager.start(simulatorId); }
  catch (error) {
    if (!shuttingDownSimulators.has(key)) failedWdaStarts.set(key, error instanceof Error ? error.message : String(error));
    throw error;
  }
}
async function detectSimulatorConnections() {
  const devices = await listDevices(deviceDataPath);
  for (const key of failedWdaStarts.keys()) {
    if (!devices.some(device => device.id.toLowerCase() === key && device.simulatorState === 'Booted' && device.state !== 'device')) failedWdaStarts.delete(key);
  }
  if (!closing && !wdaManager.busy) {
    const next = devices.find(device => {
      const key = device.id.toLowerCase();
      return device.simulatorState === 'Booted' && device.state !== 'device' &&
        !failedWdaStarts.has(key) && !bootingSimulators.has(key) && !shuttingDownSimulators.has(key) && !applicationChanges.has(key) &&
        !regressions.isUsingDevice(device.id) && !stabilityLoops.isUsingDevice(device.id) && !simulatorHasActiveWork(key);
    });
    if (next) void startSimulatorWda(next.id).catch(() => { /* The card displays the failure until the user retries. */ });
  }
  return withWdaStatus(devices);
}
function withWdaStatus(devices: Awaited<ReturnType<typeof listDevices>>) {
  return devices.map(device => {
    if (device.state === 'device' || device.simulatorState !== 'Booted') return device;
    const wdaError = failedWdaStarts.get(device.id.toLowerCase());
    return { ...device, wdaStartup: wdaManager.isStarting(device.id) ? 'starting' as const : wdaError ? 'failed' as const : undefined, wdaError };
  });
}
async function withApplicationChange<T>(id: string, operation: (device: Awaited<ReturnType<typeof bootedSimulator>>) => Promise<T>) {
  const device = await bootedSimulator(id);
  const key = device.id.toLowerCase();
  checkApplicationChange(device.id);
  if (simulatorHasActiveWork(key)) {
    throw new Error('所选模拟器正在执行测试或采集性能，请等待结束后再管理应用。');
  }
  applicationChanges.add(key);
  try { return await operation(device); }
  finally { applicationChanges.delete(key); }
}
function applicationTargets(input: unknown) {
  if (!Array.isArray(input) || !input.length || input.length > 32) throw new Error('请选择 1–32 台已启动的模拟器。');
  const ids = input.map(id => validateSimulatorId(id));
  if (new Set(ids.map(id => id.toLowerCase())).size !== ids.length) throw new Error('模拟器不能重复选择。');
  return ids;
}
function savedStabilityRule(packageName: string) {
  validatePackageName(packageName);
  const saved = stabilityRules.read(packageName);
  if (saved !== undefined) return saved;
  const previous = stabilityRunner.state().sessions.find(item => item.packageName === packageName && item.options.script);
  const script = previous && stabilityRunner.read(previous.id).options.script;
  return script ? stabilityRules.save(packageName, script) : null;
}

function requireVisionModel() {
  const model = store.settings.model;
  if (!model.model) throw new Error('请先在模型配置中设置支持图片输入的多模态模型。');
  return model;
}
async function eachApplicationTarget(ids: string[], operation: (id: string) => Promise<NonNullable<PackageOperationResult['verification']>>): Promise<PackageOperationResult[]> {
  return Promise.all(ids.map(async deviceId => {
    try { return { deviceId, verification: await operation(deviceId) }; }
    catch (cause) { return { deviceId, error: (cause instanceof Error ? cause.message : String(cause)).slice(0, 1500) }; }
  }));
}
function safeResultFile(file: string) {
  const resolved = path.resolve(file);
  const root = path.resolve(store.dataPath, 'reports') + path.sep;
  if (!resolved.startsWith(root) || !fs.existsSync(resolved)) throw new Error('报告或截图文件不存在。');
  return resolved;
}
function checkDeployment(service: LocalService) {
  if (deploying.has(service)) throw new Error('正在部署本机服务，请等待部署完成。');
}

async function withDeployment<T>(service: LocalService, operation: () => Promise<T>) {
  checkDeployment(service);
  deploying.add(service);
  try { return await operation(); }
  finally { deploying.delete(service); }
}

function deploymentPaths() {
  return {
    resources: securityResources,
    directory: path.join(store.dataPath, 'local-services')
  };
}

async function deployMobSF() {
  if (securityScanner.active) throw new Error('请等待安全扫描完成后再部署 MobSF。');
  return withDeployment('mobsf', async () => {
    const configuration = securityConfiguration;
    const baseUrl = localServiceUrl('mobsf');
    const apiKey = await deployLocalService('mobsf', {
      ...deploymentPaths(),
      savedSecret: configuration.value.baseUrl === baseUrl ? configuration.value.apiKey : undefined,
      probe: apiKey => securityScanner.test({ baseUrl, apiKey })
    });
    return configuration.save({ baseUrl, apiKey });
  });
}

function registerIpc() {
  handle('gitlab:state', () => codeScans.gitlab.state());
  handle('gitlab:save', input => codeScans.gitlab.save(input));
  handle('gitlab:test', input => codeScans.gitlab.test(input));
  handle('gitlab:token', () => codeScans.gitlab.reveal());
  handle('gitlab:clear', () => codeScans.gitlab.clearToken());
  handle('ocr:state', () => codeScans.ocr.state());
  handle('ocr:save', input => codeScans.ocr.save(input));
  handle('ocr:test', input => codeScans.testOcr(normalizeOcrSettings(input)));
  handle('ocr:contexts', dockerContexts);
  handle('ocr:pick-ssh-key', async () => {
    const selected = await dialog.showOpenDialog(win, {
      title: '选择 SSH 私钥文件', properties: ['openFile'],
      filters: [{ name: 'SSH 私钥', extensions: ['', 'pem', 'key', 'txt'] }, { name: '所有文件', extensions: ['*'] }]
    });
    if (selected.canceled) return null;
    const file = selected.filePaths[0];
    const content = fs.readFileSync(file, 'utf8');
    if (content.length > 64 * 1024 || !/-----BEGIN (?:OPENSSH |RSA |EC |DSA |ENCRYPTED )?PRIVATE KEY-----/.test(content)) {
      throw new Error('所选文件不是有效的 OpenSSH 私钥（未找到 PRIVATE KEY 标记）。');
    }
    return file;
  });
  handle('ocr:deploy', input => codeScans.deployOcr(normalizeOcrSettings(input)));
  handle('ocr:deploy-service', () => codeScans.deployService());
  handle('code-scan:environment', () => codeScans.environment());
  handle('code-scan:list', kind => codeScans.list(kind));
  handle('code-scan:create', input => codeScans.create(input));
  handle('code-scan:start', id => codeScans.start(id));
  handle('code-scan:stop', id => codeScans.stop(id));
  handle('code-scan:cleanup', id => codeScans.retryCleanup(id));
  handle('code-scan:delete', id => codeScans.delete(id));
  handle('code-scan:report', id => codeScans.report(id).report);
  handle('code-scan:open-target', id => shell.openExternal(gitLabUrl(codeScans.target(id)).href));
  handle('code-scan:open-finding', (id, index) => {
    const { row, report } = codeScans.report(id);
    const finding = Number.isSafeInteger(index) ? report.findings[index] : undefined;
    const source = finding && codeScanSourceUrl(row, finding);
    if (!source) throw new Error('这条发现没有可查看的源码位置。');
    return shell.openExternal(gitLabUrl(source).href);
  });
  handle('code-scan:export', async id => {
    const { row, report } = codeScans.report(id);
    const selection = await dialog.showSaveDialog(win, {
      title: '下载代码扫描报告', defaultPath: `${codeScanLabels[row.input.kind]}-${row.id.slice(0, 8)}.docx`,
      filters: [{ name: 'Word 文档', extensions: ['docx'] }]
    });
    if (selection.canceled || !selection.filePath) return null;
    await fs.promises.writeFile(selection.filePath, await codeScanDocument(row, report));
    return selection.filePath;
  });
  handle('app-diff:state', () => appVersionDiff.state());
  handle('app-diff:pick', async input => {
    validateAppDiffInput(input);
    const selected = await dialog.showOpenDialog(win, {
      title: input === 'baseline' ? '选择基准 Simulator .app' : '选择新版 Simulator .app',
      properties: ['openFile', 'openDirectory'], filters: [{ name: 'Simulator 应用', extensions: ['app'] }]
    });
    return selected.canceled || !selected.filePaths.length ? null : appVersionDiff.select(input, selected.filePaths[0]);
  });
  handle('app-diff:clear', input => appVersionDiff.clear(input));
  handle('app-diff:compare', () => appVersionDiff.compare());
  handle('app-diff:cancel', () => appVersionDiff.cancel());
  handle('app-diff:evidence', (id, index) => appVersionDiff.evidence(id, index));
  handle('app-diff:export', async id => {
    const selected = await dialog.showSaveDialog(win, {
      title: '下载版本差异报告', defaultPath: 'Ioser-版本差异.html', filters: [{ name: 'HTML 报告', extensions: ['html'] }]
    });
    if (selected.canceled || !selected.filePath) return false;
    appVersionDiff.export(id, selected.filePath);
    return true;
  });
  handle('minio:state', includeSecret => minioConfiguration.state(includeSecret === true));
  handle('minio:save', config => {
    checkDeployment('minio');
    return minioConfiguration.save(config);
  });
  handle('minio:test', async config => {
    const target = minioConfiguration.resolve(config);
    try { await minioStorage(target).probe(); }
    catch (error) { throw new Error(redact(String((error as Error)?.message || error), [target.secretKey])); }
  });
  handle('minio:deploy', () => withDeployment('minio', async () => {
    const current = minioConfiguration.current();
    const local = { endpoint: localServiceUrl('minio'), bucket: 'ioser', prefix: 'regression', accessKey: 'ioser' };
    const secretKey = await deployLocalService('minio', {
      ...deploymentPaths(),
      savedSecret: current.endpoint === local.endpoint && current.accessKey === local.accessKey ? current.secretKey : undefined,
      probe: async secretKey => {
        const storage = minioStorage({ ...local, secretKey });
        await storage.ensureBucket();
        await storage.probe();
      }
    });
    return minioConfiguration.save({ ...local, secretKey });
  }));
  const recordingTarget = async (id: string, packageName: string) => {
    validateBundleId(packageName);
    const device = findDevice(await listDevices(deviceDataPath), validateSimulatorId(id));
    if (device?.state !== 'device') throw new Error('请先启动所选模拟器的 WDA。');
    if (!(await installedApplications(deviceDataPath, device.id)).some(app => app.packageName === packageName)) {
      throw new Error('所选应用未安装在当前模拟器中。');
    }
    checkApplicationChange(device.id);
    if (runner.active?.deviceIds.includes(device.id) || stabilityRunner.active?.deviceId === device.id ||
        visualComparisons.activeId) {
      throw new Error('请等待所选模拟器上的测试结束。');
    }
    return device;
  };
  handle('stability-loop:list', () => stabilityLoops.list());
  handle('stability-loop:start', async (input: StabilityLoopInput) => {
    validateStabilityLoop(input);
    const device = await recordingTarget(input.deviceId, input.packageName);
    const secrets = [store.settings.model.apiKey, minioConfiguration.current().secretKey, figmaConfiguration.token];
    if (simulatorHasActiveWork(device.id.toLowerCase())) throw new Error('请等待所选模拟器上的现有任务结束。');
    if (input.mode === 'script') {
      const script = regressions.state().rows.find(row => row.id === input.scriptId && row.status === 'ready');
      if (!script) throw new Error('请选择已同步的录制脚本。');
      return stabilityLoops.start(input, device, script.name, { mode: 'script', baseUrl: deviceWdaUrl(deviceDataPath, device.id),
        timeout: Math.round(store.settings.caseTimeout * 1000), load: () => regressions.yaml(script.id) }, secrets);
    }
    if (stabilityRunner.active) throw new Error('请等待现有 WDA 探索结束。');
    const options = validateStabilityOptions({ ...input.options, exploratory: true, monitorPerformance: false, takeScreenshots: false,
      exerciseCrud: false, script: savedStabilityRule(input.packageName) || undefined });
    const token = figmaConfiguration.token;
    if (options.figmaLink && !token) throw new Error('请先在 Figma 连接配置中保存访问令牌。');
    return stabilityLoops.start(input, device, '探索模式', { mode: 'exploration', run: async (signal, phase) => {
      signal.throwIfAborted();
      const session = stabilityRunner.start(device, input.packageName, options, token, 'loop', phase);
      const stop = () => { void stabilityRunner.stop(session.id).catch(() => undefined); };
      signal.addEventListener('abort', stop, { once: true });
      if (signal.aborted) stop();
      try { await stabilityRunner.waitForCompletion(session.id); return stabilityRunner.read(session.id); }
      finally { signal.removeEventListener('abort', stop); }
    } }, secrets);
  });
  handle('stability-loop:stop', id => stabilityLoops.stop(id));
  handle('stability-loop:performance', id => stabilityLoops.performance(id));
  handle('stability-loop:evidence', (id, index) => stabilityLoops.evidence(id, index));
  handle('stability-loop:report', async id => {
    const record = stabilityLoops.get(id);
    if (record.status === 'running') throw new Error('请先等待测试结束。');
    const selected = await dialog.showSaveDialog(win, { title: '导出稳定性测试报告', defaultPath: `稳定性测试-${record.id.slice(0, 8)}.html`, filters: [{ name: 'HTML 报告', extensions: ['html'] }] });
    if (!selected.canceled && selected.filePath) {
      const html = renderStabilityLoopReport(record, stabilityLoops.performance(id), index => stabilityLoops.evidence(id, index));
      atomicWrite(selected.filePath, html);
    }
  });
  handle('stability-loop:native-report', async id => {
    const record = stabilityLoops.get(id);
    if (record.status === 'running') throw new Error('请先等待测试结束。');
    if (!loopNativeReportReady(record)) throw new Error('录制脚本回放不生成独立回放报告，请使用稳定性报告。');
    const name = loopNativeReportLabel(record);
    const source = stabilityRunner.reportFile(record.exploration!.id);
    const selected = await dialog.showSaveDialog(win, { title: `导出${name}`, defaultPath: `稳定性测试-探索-${record.id.slice(0, 8)}.html`, filters: [{ name: 'HTML 报告', extensions: ['html'] }] });
    if (!selected.canceled && selected.filePath) await fs.promises.copyFile(source, selected.filePath);
  });
  handle('regression:state', () => regressions.state());
  handle('regression:record', async (id, packageName) => regressions.record(await recordingTarget(id, packageName), packageName));
  handle('regression:frame', id => regressions.frame(id));
  handle('regression:input', (id, input) => regressions.input(id, input));
  handle('regression:finish-recording', (id, name) => regressions.finishRecording(id, name));
  handle('regression:cancel-recording', id => regressions.cancelRecording(id));
  handle('regression:retry', id => regressions.retryUpload(id));
  handle('regression:delete', id => regressions.delete(id));
  handle('regression:rename', (id, name) => regressions.rename(id, name));
  handle('regression:yaml', id => regressions.yaml(id));
  handle('regression:save', (id, yaml, revision) => regressions.save(id, yaml, revision));
  handle('regression:run', async (id, deviceId, packageName) => regressions.run(id, await recordingTarget(deviceId, packageName), packageName));
  handle('regression:replay-frame', (id, runId) => regressions.replayFrame(id, runId));
  handle('regression:stop', runId => regressions.stop(runId));
  handle('regression:report', async (id, runId) => {
    const error = await shell.openPath(regressions.report(id, runId));
    if (error) throw new Error(error);
  });
  handle('figma:connection', includeToken => figmaConfiguration.state(includeToken === true));
  handle('figma:save', async (token: string, verificationLink?: string) => figmaConfiguration.save(token, verificationLink));
  handle('figma:test', async (token: string, link: string) => {
    await figmaPng(figmaFrame(link), token || figmaConfiguration.token);
    figmaConfiguration.saveVerificationLink(link);
  });
  handle('open:figma', async (url: string) => {
    let target: URL;
    try { target = new URL(url); } catch { throw new Error('Figma 画板链接无效。'); }
    if (target.protocol !== 'https:' || !['figma.com', 'www.figma.com'].includes(target.hostname)) throw new Error('只支持打开 Figma 官网链接。');
    await shell.openExternal(target.toString());
  });
  handle('visual:list', () => visualComparisons.list());
  handle('visual:start', async (link, caseId, deviceId, packageName) => {
    const device = await recordingTarget(deviceId, packageName);
    if (runner.active || stabilityRunner.active) throw new Error('请等待当前测试结束。');
    requireVisionModel();
    const testCase = store.project.cases.find(item => item.id === caseId);
    if (!testCase?.steps.trim() || !testCase.expected.trim() || /执行前请替换/.test(testCase.steps)) throw new Error('请选择内容完整、已补充测试数据的用例。');
    const selectedCase = structuredClone(testCase);
    return visualComparisons.start(link, selectedCase, device, figmaConfiguration.token, () => {
      if (database.config.enabled) checkDeployment('postgres');
      checkApplicationChange(device.id);
      if (stabilityRunner.active) throw new Error('测试环境已变化，请检查后重试。');
      const model = structuredClone(requireVisionModel());
      let view: VisualSnapshot | undefined;
      const run = runner.start([selectedCase], [device.id], 'single', snapshot => { view = snapshot; }, packageName);
      return { run, done: runner.completion!, stop: () => runner.active?.id === run.id ? runner.stop() : Promise.resolve(), model, view: () => view };
    }, packageName);
  });
  handle('visual:stop', id => visualComparisons.stop(id));
  handle('visual:image', (id, image) => visualComparisons.image(id, image));
  handle('visual:report', async id => {
    const file = await visualComparisons.reportFile(id);
    const selected = await dialog.showSaveDialog(win, { title: '下载页面对比报告', defaultPath: `页面对比报告-${id.slice(0, 8)}.html`, filters: [{ name: 'HTML 报告', extensions: ['html'] }] });
    if (!selected.canceled && selected.filePath) await fs.promises.copyFile(file, selected.filePath);
  });
  handle('state', snapshot);
  handle('project:save', async project => {
    const validated = validateProject(project);
    store.project = database.config.enabled ? await database.saveProject(validated) : validated;
    const before = [...store.runs];
    const kept = retainedRuns(before, store.project.cases.map(c => c.id));
    store.runs = before.filter(r => kept.some(k => k.id === r.id) || store.pendingRunIds.includes(r.id));
    store.save(); cleanOldReports(store.dataPath, before, store.runs); return store.project;
  });
  handle('requirement:import', async () => {
    const selected = await dialog.showOpenDialog(win, { title: '选择需求文档', properties: ['openFile'], filters: [{ name: '需求文档', extensions: ['md', 'txt', 'docx', 'pdf'] }] });
    return selected.canceled ? null : readRequirement(selected.filePaths[0]);
  });
  handle('generate', async requirement => {
    if (generation) throw new Error('正在生成用例，请等待完成或取消。');
    if (typeof requirement !== 'string' || requirement.length > 500000) throw new Error('需求内容格式错误或过长。');
    const textModel = store.settings.textModel;
    if (!textModel?.model) throw new Error('请先在模型配置中设置文本模型。');
    generation = new AbortController();
    try { return await generateCases(textModel, store.prompt(), requirement, generation.signal); }
    finally { generation = undefined; }
  });
  handle('generate:cancel', () => generation?.abort());
  handle('cases:import', async () => {
    const selected = await dialog.showOpenDialog(win, { title: '导入用例 JSON', properties: ['openFile'], filters: [{ name: '用例 JSON', extensions: ['json'] }] });
    if (selected.canceled) return null;
    if (fs.statSync(selected.filePaths[0]).size > 10 * 1024 * 1024) throw new Error('用例文件不能超过 10 MB。');
    const parsed = JSON.parse(fs.readFileSync(selected.filePaths[0], 'utf8').replace(/^\uFEFF/, ''));
    const cases = Array.isArray(parsed) ? parsed : parsed?.cases;
    return validateCases(cases, !Array.isArray(cases) || cases.some(item => item?.id !== undefined));
  });
  handle('cases:export', async (input: TestCase[], format: 'json' | 'md') => {
    const cases = validateCases(input);
    if (!['json', 'md'].includes(format)) throw new Error('导出格式无效。');
    const selected = await dialog.showSaveDialog(win, { title: '导出测试用例', defaultPath: `测试用例.${format}`, filters: [{ name: format === 'json' ? 'JSON' : 'Markdown', extensions: [format] }] });
    if (selected.canceled || !selected.filePath) return null;
    const content = format === 'json' ? JSON.stringify({ cases }, null, 2) : '# 测试用例\n\n' + cases.map(c => `## 用例 ${c.id}：${c.name}\n\n### 操作步骤\n\n${c.steps}\n\n### 预期结果\n\n${c.expected}\n`).join('\n');
    fs.writeFileSync(selected.filePath, content, 'utf8'); return selected.filePath;
  });
  handle('settings:save', (settings: Settings) => store.saveSettings(settings));
  handle('models:list', (config: WorkspaceModel, kind?: ModelKind) => listModels(validateModelConfig(config), kind));
  handle('models:test', (config: WorkspaceModel, kind?: ModelKind) => testModelConnection(validateModelConfig(config), kind));
  handle('models:lm-studio-deploy', async (kind: ModelKind) => {
    if (kind !== 'vision' && kind !== 'text') throw new Error('模型类型无效。');
    const notify = (message: string, state: LmStudioDeployProgress['state'] = 'running') =>
      win.webContents.send('models:lm-studio-deploy', { kind, message, state } satisfies LmStudioDeployProgress);
    try {
      const result = await deployLmStudioModel(kind, message => notify(message));
      notify(`${result.model} 已部署并加载，模型信息已自动填写。`, 'done');
      return result;
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error');
      throw error;
    }
  });
  handle('models:lm-studio-stop', async (kind: ModelKind) => {
    if (kind !== 'vision' && kind !== 'text') throw new Error('模型类型无效。');
    const notify = (message: string, state: LmStudioDeployProgress['state'] = 'running') =>
      win.webContents.send('models:lm-studio-deploy', { kind, message, state } satisfies LmStudioDeployProgress);
    try {
      const result = await stopLmStudioModel(kind, message => notify(message));
      notify(result.message, result.stopped ? 'done' : 'running');
      return result;
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error');
      throw error;
    }
  });
  handle('prompt:save', prompt => {
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 100000) throw new Error('提示词不能为空，且不能超过 10 万字符。');
    atomicWrite(store.promptPath, prompt); return store.promptPath;
  });
  handle('prompt:open', async () => { const error = await shell.openPath(store.promptPath); if (error) throw new Error(error); });
  handle('devices', detectSimulatorConnections);
  handle('devices:connect', (address, id) => { if (runner.active || stabilityRunner.active || regressions.busy) throw new Error('测试期间不能修改设备连接。'); return connectDevice(dataPath, address, id); });
  handle('devices:boot', async id => {
    const simulatorId = validateSimulatorId(id);
    const key = simulatorId.toLowerCase();
    checkApplicationChange(simulatorId);
    if (simulatorHasActiveWork(key)) throw new Error('请等待所选模拟器上的任务结束后再开机。');
    bootingSimulators.add(key);
    try {
      await bootSimulator(simulatorId);
      failedWdaStarts.delete(key);
    } finally { bootingSimulators.delete(key); }
    void startSimulatorWda(simulatorId).catch(() => { /* Report WDA separately from power on. */ });
    try { await showSimulator(simulatorId); }
    catch (error) { throw new Error(`模拟器已开机，打开 Simulator 窗口失败：${error instanceof Error ? error.message : error}`); }
    return withWdaStatus(await listDevices(deviceDataPath));
  });
  handle('devices:shutdown', async id => {
    const simulatorId = validateSimulatorId(id);
    const key = simulatorId.toLowerCase();
    checkApplicationChange(simulatorId);
    const comparisonId = visualComparisons.activeId;
    const comparing = comparisonId && visualComparisons.list().some(record => record.id === comparisonId && record.deviceId.toLowerCase() === key);
    if (comparing || simulatorHasActiveWork(key)) throw new Error('所选模拟器正在执行测试或采集性能，请等待结束后再关机。');
    shuttingDownSimulators.add(key);
    try {
      // Powering off can also release a stuck XCTest session. Always finish the
      // power transition even if xcodebuild did not respond to the first stop.
      let retryStop = false;
      try { await wdaManager.stop(simulatorId); } catch { retryStop = true; }
      await shutdownSimulator(simulatorId);
      failedWdaStarts.delete(key);
      if (retryStop) await wdaManager.stop(simulatorId);
    }
    finally { shuttingDownSimulators.delete(key); }
    return listDevices(deviceDataPath);
  });
  handle('devices:wda', startSimulatorWda);
  handle('app:import', async () => {
    const selected = await dialog.showOpenDialog(win, { title: '选择 iOS Simulator 版 .app', properties: ['openFile'], filters: [{ name: 'Simulator 应用', extensions: ['app'] }] });
    if (selected.canceled || !selected.filePaths.length) return null;
    const info = await inspectApp(selected.filePaths[0]); importedApps.add(info.path); return info;
  });
  handle('app:install', (id, appPath) => {
    if (!importedApps.has(appPath)) throw new Error('请先通过“导入 .app”选择要安装的应用。');
    return withApplicationChange(id, device => installApp(device.id, appPath));
  });
  handle('app:uninstallable', async id => listInstalledApplications((await bootedSimulator(id)).id, true));
  handle('app:install-many', async (input, appPath) => {
    const ids = applicationTargets(input);
    if (!importedApps.has(appPath)) throw new Error('请先通过“导入 .app”选择要安装的应用。');
    const app = await inspectApp(appPath);
    const results = await eachApplicationTarget(ids, id => withApplicationChange(id, device => verifyInstallation(device.id, app)));
    return { app, results };
  });
  handle('app:uninstall-many', async (input, appId) => {
    const ids = applicationTargets(input);
    const bundleId = validateBundleId(appId);
    const devices = await listSimulators();
    const descriptions = ids.map(id => {
      const device = devices.find(item => item.id.toLowerCase() === id.toLowerCase());
      return device ? `${device.label}（${device.id}）` : id;
    });
    const answer = await dialog.showMessageBox(win, {
      type: 'warning', title: '卸载应用', message: `从 ${ids.length} 台模拟器卸载 ${bundleId}？`,
      detail: `${descriptions.join('\n')}\n应用及其本地数据将从有该应用的所选模拟器删除。`,
      buttons: ['取消', '卸载'], defaultId: 0, cancelId: 0, noLink: true
    });
    if (answer.response !== 1) return null;
    return eachApplicationTarget(ids, id => withApplicationChange(id, device => verifyUninstallation(device.id, bundleId)));
  });
  handle('app:uninstall', (id, appId) => {
    const bundleId = validateBundleId(appId);
    return withApplicationChange(id, async device => {
      const item = (await listInstalledApplications(device.id, true)).find(app => app.packageName === bundleId);
      if (!item) throw new Error('所选应用已卸载或不在可卸载的应用列表中，请刷新列表。');
      const answer = await dialog.showMessageBox(win, {
        type: 'warning', title: '卸载应用', message: `卸载 ${item.name || bundleId}？`,
        detail: `应用：${bundleId}\n模拟器：${device.label}（${device.id}）\n应用及其本地数据将从所选模拟器删除。`,
        buttons: ['取消', '卸载'], defaultId: 0, cancelId: 0, noLink: true
      });
      if (answer.response !== 1) return false;
      await uninstallApp(device.id, bundleId);
      return true;
    });
  });
  handle('devices:screenshot', async id => { assertDevice(id); return 'data:image/png;base64,' + (await screenshot(deviceDataPath, id)).toString('base64'); });
  handle('devices:logs', (id, buffer) => { assertDevice(id); return readDeviceLogs(deviceDataPath, id, buffer); });
  handle('devices:applications', id => { assertDevice(id); return installedApplications(deviceDataPath, id); });
  handle('security:state', () => {
    securityConfiguration.importProvision();
    return { ...securityScanner.state(), config: structuredClone(securityConfiguration.value), credentialWarning: securityConfiguration.warning };
  });
  handle('security:config', config => {
    checkDeployment('mobsf');
    if (securityScanner.active) throw new Error('安全扫描进行中，结束后可修改连接配置。');
    return securityConfiguration.save(config);
  });
  handle('security:test', config => securityScanner.test(config));
  handle('security:deploy', () => deployMobSF());
  handle('security:setup-help', async () => {
    const file = path.join(securityResources, packaged ? 'index.html' : 'docs/mobsf-setup.html');
    const error = await shell.openPath(file); if (error) throw new Error(error);
  });
  handle('security:start', async (input: SecurityScanInput) => {
    const deviceId = validateSimulatorId(input?.deviceId);
    const packageName = validateBundleId(input?.packageName);
    checkDeployment('mobsf');
    const device = await bootedSimulator(deviceId);
    checkDeployment('mobsf');
    checkSimulatorShutdown(device.id);
    if (applicationChanges.has(device.id.toLowerCase())) throw new Error('所选模拟器正在安装、升级或卸载应用，请等待操作完成。');
    return securityScanner.start(securityConfiguration.value, device, packageName, async signal => {
      const installed = await listInstalledApplications(device.id, true, signal);
      if (!installed.some(item => item.packageName === packageName)) {
        throw new Error('所选应用未安装在当前模拟器中，请刷新应用列表。');
      }
      return installedAppBundle(device.id, packageName, signal);
    });
  });
  handle('security:read', id => securityScanner.read(id));
  handle('security:cancel', id => securityScanner.cancel(id));
  handle('security:report', async (id, format) => { const error = await shell.openPath(securityScanner.report(id, format)); if (error) throw new Error(error); });
  handle('performance:state', () => performanceMonitor.state());
  handle('performance:read', id => performanceMonitor.read(id));
  handle('performance:start', async (id: string, packageName: string) => {
    assertDevice(id); validatePackageName(packageName);
    const device = findDevice(await listDevices(deviceDataPath), id);
    if (device?.state !== 'device') throw new Error('实例未连接，请检测模拟器后重试。');
    if (!(await installedApplications(deviceDataPath, device.id)).some(app => app.packageName === packageName)) throw new Error('所选应用未安装在当前实例中，请刷新应用列表。');
    checkApplicationChange(device.id);
    return performanceMonitor.start(device, packageName);
  });
  handle('performance:stop', id => performanceMonitor.stop(id));
  handle('stability:state', () => stabilityRunner.state());
  handle('stability:read', id => stabilityRunner.read(id));
  handle('stability:start', async (id: string, packageName: string, options) => {
    assertDevice(id); validatePackageName(packageName);
    const device = findDevice(await listDevices(deviceDataPath), id);
    if (device?.state !== 'device') throw new Error('设备未连接，请刷新设备列表后重试。');
    if (!(await installedApplications(deviceDataPath, device.id)).some(item => item.packageName === packageName)) throw new Error('所选应用未安装在当前设备中。');
    if (runner.active) throw new Error('请等待当前测试结束后再开始稳定性测试。');
    checkApplicationChange(device.id);
    if (visualComparisons.activeId) throw new Error('请等待页面对比结束。');
    return stabilityRunner.start(device, packageName, options, figmaConfiguration.token);
  });
  handle('stability:stop', id => stabilityRunner.stop(id));
  handle('stability:saved-script', savedStabilityRule);
  handle('stability:remove-script', (packageName: string) => { stabilityRules.save(packageName, null); });
  handle('stability:scripts', () => stabilityRules.list());
  handle('stability:apply-script', (packageName: string, scriptId: string) => stabilityRules.apply(packageName, scriptId));
  handle('stability:script', async (packageName: string) => {
    validatePackageName(packageName);
    const selected = await dialog.showOpenDialog(win, { title: '选择 WDA JSON 规则文件', properties: ['openFile'], filters: [{ name: 'JSON 规则文件', extensions: ['json'] }] });
    if (selected.canceled) return null;
    const file = selected.filePaths[0];
    if (fs.statSync(file).size > 1024 * 1024) throw new Error('规则脚本不能超过 1 MB。');
    return stabilityRules.save(packageName, { name: path.basename(file), content: fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '') });
  });
  handle('stability:report', async (id, native) => { const error = await shell.openPath(stabilityRunner.reportFile(id, native === true)); if (error) throw new Error(error); });
  handle('stability:folder', async id => { const error = await shell.openPath(stabilityRunner.folder(id)); if (error) throw new Error(error); });
  handle('run:start', async (ids: number[], deviceIds: string[], kind: 'single' | 'batch', packageName?: string, weakNetworkProfile?: WeakNetworkProfileId, address?: string) => {
    if (weakNetworkProfile !== undefined && !Object.hasOwn(weakNetworkProfiles, weakNetworkProfile)) throw new Error('弱网配置无效。');
    const runPackage = typeof packageName === 'string' && packageName.trim() ? validateBundleId(packageName) : '';
    if (database.config.enabled) checkDeployment('postgres');
    if (stabilityRunner.active) throw new Error('请等待稳定性测试结束后再执行测试用例。');
    if (!Array.isArray(ids) || !ids.length || ids.length > 2000 || new Set(ids).size !== ids.length) throw new Error('请至少选择一条用例。');
    if (!Array.isArray(deviceIds) || !deviceIds.length || deviceIds.length > 32 || new Set(deviceIds).size !== deviceIds.length) throw new Error('请在模拟器配置中选择 1–32 个实例。');
    deviceIds.forEach(assertDevice);
    requireVisionModel();
    const connected = await listDevices(deviceDataPath);
    for (const id of deviceIds) if (findDevice(connected, id)?.state !== 'device') throw new Error(`实例 ${id} 未就绪，请刷新模拟器连接。`);
    const cases = ids.map(id => { const testCase = store.project.cases.find(c => c.id === id); if (!testCase || !testCase.steps.trim() || !testCase.expected.trim()) throw new Error(`用例 #${id} 不存在或内容为空。`); return structuredClone(testCase); });
    for (const testCase of cases) if (/执行前请替换/.test(testCase.steps)) throw new Error(`用例 #${testCase.id} 含有“执行前请替换”，请先补充真实测试数据再执行。`);
    if (!['single', 'batch'].includes(kind)) throw new Error('运行类型无效。');
    if (database.config.enabled) checkDeployment('postgres');
    if (stabilityRunner.active) throw new Error('请等待稳定性测试结束后再执行测试用例。');
    if (visualComparisons.activeId) throw new Error('请等待页面对比结束。');
    const targets = selectedDeviceIds(connected, deviceIds);
    targets.forEach(checkApplicationChange);
    requireVisionModel();
    if (runPackage) {
      for (const id of targets) {
        if (!(await installedApplications(deviceDataPath, id)).some(app => app.packageName === runPackage)) {
          throw new Error(`应用 ${runPackage} 未安装在实例 ${id} 中，请先在「安装升级」中安装，或重新选择应用。`);
        }
      }
    }
    return runner.start(cases, targets, kind, undefined, runPackage || undefined, weakNetworkProfile, weakNetworkProfile ? validateWeakNetworkAddress(address) : undefined);
  });
  handle('run:stop', () => runner.stop());
  handle('weak-network:export', async (runId: string) => {
    const run = store.runs.find(item => item.id === runId);
    if (!run?.weakNetworkProfile || !Object.hasOwn(weakNetworkProfiles, run.weakNetworkProfile) || run.status === 'running') {
      throw new Error('弱网报告尚未生成。');
    }
    const selected = await dialog.showSaveDialog(win, {
      title: '下载弱网测试报告', defaultPath: `弱网测试报告-${run.id.slice(0, 8)}.html`,
      filters: [{ name: 'HTML 报告', extensions: ['html'] }]
    });
    if (selected.canceled || !selected.filePath) return false;
    atomicWrite(selected.filePath, renderWeakNetworkReport(run));
    return true;
  });
  handle('report:open', async (runId: string, caseId?: number, deviceId?: string) => {
    const run = store.runs.find(r => r.id === runId); if (!run) throw new Error('运行记录不存在。');
    await ensureReports(run);
    const result = run.results.find(r => r.id === caseId && r.deviceId === deviceId);
    const file = result?.report ? safeResultFile(result.report) : path.join(store.dataPath, 'reports', run.id, caseId ? `case-${Number(caseId)}.html` : 'index.html');
    if (!fs.existsSync(file)) throw new Error('报告尚未生成。');
    const error = await shell.openPath(file); if (error) throw new Error(error);
  });
  handle('result:screenshot', async (runId: string, caseId: number, deviceId: string) => {
    const run = store.runs.find(r => r.id === runId);
    if (!run) throw new Error('运行记录不存在。');
    await ensureReports(run);
    const result = run.results.find(r => r.id === caseId && r.deviceId === deviceId);
    if (!result?.screenshot) throw new Error('此结果没有截图。');
    return 'data:image/png;base64,' + fs.readFileSync(safeResultFile(result.screenshot)).toString('base64');
  });
  handle('data:open', () => shell.openPath(store.dataPath));
  handle('database:save', async config => {
    checkDeployment('postgres');
    if (runner.active) throw new Error('请等待测试完成后再切换数据库。');
    if (database.config.enabled && !sameDatabaseTarget(config, database.config)) throw new Error('请先断开当前数据库，再保存其他数据库的连接信息。');
    return database.save({ ...config, enabled: database.config.enabled });
  });
  handle('database:test', config => database.test(config));
  handle('database:deploy', () => withDeployment('postgres', async () => {
    const current = database.config;
    const sameTarget = sameDatabaseTarget(current, defaultDatabaseConfig);
    if (current.enabled && !sameTarget) throw new Error('请先断开当前数据库，再部署本机 PostgreSQL。');
    if (current.enabled && runner.active) throw new Error('请等待测试完成后再部署本机 PostgreSQL。');
    const local = { ...defaultDatabaseConfig, enabled: current.enabled };
    local.password = await deployLocalService('postgres', {
      ...deploymentPaths(),
      sqlPath: database.sqlPath,
      savedSecret: sameTarget ? current.password : undefined,
      probe: password => database.test({ ...local, password })
    });
    const changed = !sameTarget || local.ssl !== current.ssl || local.password !== current.password;
    if (current.enabled && runner.active && (changed || !database.connected)) throw new Error('请等待测试完成后再保存本机 PostgreSQL 连接信息。');
    if (changed) await database.save(local);
    if (local.enabled && !database.connected) await database.connect();
    void serviceConnections.refreshQuietly();
    return database.state();
  }));
  handle('database:connect', async () => {
    checkDeployment('postgres');
    if (runner.active) throw new Error('请等待测试完成后再切换数据库。');
    await database.connect();
    await refreshDatabase(true);
    void serviceConnections.refreshQuietly();
    return snapshot();
  });
  handle('database:disconnect', async () => {
    checkDeployment('postgres');
    if (runner.active) throw new Error('请等待测试完成后再切换数据库。');
    if (store.pendingRunIds.length) throw new Error('尚有执行结果待补写，请先重新连接当前数据库完成同步。');
    const before = [...store.runs];
    await database.save({ ...database.config, enabled: false });
    const backup = path.join(store.dataPath, 'local-workspace.json');
    if (fs.existsSync(backup)) { const local = JSON.parse(fs.readFileSync(backup, 'utf8')); store.project = validateProject(local.project); store.runs = local.runs || []; fs.unlinkSync(backup); }
    store.save(); cleanOldReports(store.dataPath, before, store.runs); return snapshot();
  });
  handle('database:refresh', async () => {
    checkDeployment('postgres');
    if (runner.active) throw new Error('正在执行测试，请稍后再同步。');
    await database.connect(); await refreshDatabase(); return snapshot();
  });
  handle('database:init-sql', () => fs.readFileSync(database.sqlPath, 'utf8'));
  handle('database:initialize', async () => {
    checkDeployment('postgres');
    if (runner.active) throw new Error('请等待测试完成后再执行 SQL。');
    await database.initialize();
    if (database.config.enabled) await refreshDatabase();
    return snapshot();
  });
  handle('database:sql', async sql => {
    checkDeployment('postgres');
    if (runner.active) throw new Error('测试执行期间不能执行 SQL。');
    return database.executeSql(sql);
  });
}

function snapshot() { return { project: store.project, settings: store.settings, runs: store.runs, prompt: store.prompt(), promptPath: store.promptPath, dataPath: store.dataPath, database: database.state(), credentialWarnings: store.credentialWarnings, modelMigration: store.modelMigration, serviceConnections: serviceConnections?.status }; }
async function refreshDatabase(activate = false) {
  if (!database.initialized) {
    if (activate && !database.config.enabled) {
      store.atomic('local-workspace.json', JSON.stringify({ project: store.project, runs: store.runs }));
      database.enable();
    }
    store.save(); return;
  }
  for (const id of [...store.pendingRunIds]) {
    const run = store.runs.find(r => r.id === id);
    if (run) await database.persistRun(run);
    store.pendingRunIds = store.pendingRunIds.filter(item => item !== id); store.save();
  }
  const before = [...store.runs];
  const project = await database.loadProject();
  const runs = await database.loadRuns();
  if (activate && !database.config.enabled) {
    store.atomic('local-workspace.json', JSON.stringify({ project: store.project, runs: store.runs }));
    database.enable();
  }
  store.project = project; store.runs = runs; store.save();
  cleanOldReports(store.dataPath, before, store.runs);
}
async function ensureReports(run: import('../shared/types').Run) {
  if (database.config.enabled && (run.results.some(r => r.report === 'database' || r.screenshot === 'database') || !fs.existsSync(path.join(store.dataPath, 'reports', run.id, 'index.html')))) {
    await database.materialize(run); store.save();
  }
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(async () => {
    configureReportResources(path.join(resourceRoot, packaged ? 'reports' : 'assets/reports'));
    if (process.platform === 'darwin') Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: 'Ioser', submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'quit' }] }, { role: 'editMenu' }, { role: 'windowMenu' }]));
    else Menu.setApplicationMenu(null);
    store = new Store(dataPath, IOSER_DEFAULT_PROMPT);
    database = new Database(store.dataPath, path.join(resourceRoot, 'database', 'init.sql'));
    if (database.config.enabled) try { await database.connect(); await refreshDatabase(); } catch { /* Show connection failure in the database configuration page. */ }
    const { workArea } = screen.getPrimaryDisplay();
    const width = Math.min(1280, Math.floor(workArea.width * 0.88));
    const height = Math.min(800, Math.floor(workArea.height * 0.88));
    win = new BrowserWindow({
      x: workArea.x + Math.floor((workArea.width - width) / 2),
      y: workArea.y + Math.floor((workArea.height - height) / 2),
      width, height, minWidth: Math.min(900, width), minHeight: Math.min(560, height),
      title: 'Ioser · AI 测试工作台', backgroundColor: '#f5f6fa',
      webPreferences: { preload: path.join(__dirname, 'preload.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true }
    });
    performanceMonitor = new PerformanceMonitor(store.dataPath, deviceDataPath, update => { if (!win.isDestroyed()) win.webContents.send('performance:update', update); });
    figmaConfiguration = new FigmaConfiguration(store.dataPath);
    visualComparisons = new VisualComparisons(store.dataPath, safeResultFile);
    minioConfiguration = new MinioConfiguration(store.dataPath);
    const codeScanRuntime = packaged ? path.join(resourceRoot, 'code-scan-runtime') : path.join(appRoot, 'scripts', 'code-scan-runtime');
    codeScans = new CodeScans(store.dataPath, codeScanRuntime, () => store.settings.textModel);
    regressions = new Regressions(store.dataPath, {
      deviceUrl: id => deviceWdaUrl(deviceDataPath, id),
      storage: () => minioConfiguration.current(),
      settings: () => store.settings,
      notify: state => { if (!win.isDestroyed()) win.webContents.send('regression:update', state); }
    });
    securityConfiguration = new SecurityConfiguration(store.dataPath);
    securityScanner = new SecurityScanner(store.dataPath, record => { if (!win.isDestroyed()) win.webContents.send('security:update', record); });
    serviceConnections = new ServiceConnections({ security: securityConfiguration, figma: figmaConfiguration, scanner: securityScanner });
    stabilityRunner = new StabilityRunner(store.dataPath, update => {
      if (!win.isDestroyed()) win.webContents.send('stability:update', update);
    });
    wdaManager = new WdaManager(dataPath, path.join(resourceRoot, packaged ? 'webdriveragent' : 'node_modules/appium-webdriveragent', 'WebDriverAgent.xcodeproj'));
    stabilityRules = new StabilityRules(store.dataPath);
    stabilityLoops = new StabilityLoops(store.dataPath, record => { if (!win.isDestroyed()) win.webContents.send('stability-loop:update', record); });
    runner = new Runner(store, deviceDataPath, path.join(__dirname, 'worker.cjs'), run => { if (!win.isDestroyed()) win.webContents.send('run:update', run); }, async run => {
      if (!database.config.enabled) return;
      store.pendingRunIds = Array.from(new Set([...store.pendingRunIds, run.id])); store.save();
      // Enabled but not connected yet: keep the result queued for the next reconnect
      // instead of surfacing a misleading red error that looks like a test failure.
      if (!database.connected) {
        run.persistenceNotice = '结果已保存到本地，重新连接数据库后会自动补写。';
        return;
      }
      // A genuine write failure while connected stays a real error (surfaced by Runner.finish).
      await database.persistRun(run);
      store.pendingRunIds = store.pendingRunIds.filter(id => id !== run.id); store.save();
    });
    registerIpc();
    void codeScans.reconcile();
    void serviceConnections.refreshQuietly();
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', event => event.preventDefault());
    win.on('close', async event => {
      if (closing) return;
      if (runner.active || stabilityRunner.active || stabilityLoops.busy || securityScanner.active || visualComparisons.activeId || regressions.busy) {
        event.preventDefault();
        const answer = await dialog.showMessageBox(win, { type: 'question', buttons: ['继续测试', '停止并退出'], defaultId: 0, cancelId: 0, message: '测试或安全扫描正在执行，退出将停止测试和本机扫描等待。' });
        if (answer.response === 1) {
          closing = true; performanceMonitor.stopActive(); generation?.abort();
          const comparison = visualComparisons.activeId && visualComparisons.stop(visualComparisons.activeId);
          await Promise.allSettled([comparison, securityScanner.close(), runner.stop(), stabilityRunner.stopActive(), stabilityLoops.stop(), regressions.close(), codeScans?.close()]);
          app.quit();
        }
      } else { performanceMonitor.stopActive(); generation?.abort(); }
    });
    return win.loadFile(path.join(__dirname, 'index.html'));
  }).catch(error => { dialog.showErrorBox('Ioser 启动失败', error.message); app.quit(); });
  app.on('window-all-closed', () => app.quit());
  let wdaClosed = false;
  let quitCleanup: Promise<void> | undefined;
  app.on('will-quit', event => {
    if (wdaClosed || !wdaManager) return;
    event.preventDefault();
    if (quitCleanup) return;
    closing = true;
    appVersionDiff.cancel(); void regressions?.close(); void codeScans?.close(); performanceMonitor?.stopActive();
    quitCleanup = wdaManager.close().finally(() => { wdaClosed = true; app.quit(); });
  });
}
