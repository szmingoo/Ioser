import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron } from 'playwright';

if (process.platform !== 'darwin') throw new Error('TestLab 端到端验收需要 macOS 和 iOS Simulator。');
const [installedIoser, legacyApp, currentApp, outputArgument] = process.argv.slice(2);
if (!installedIoser || !legacyApp || !currentApp || !outputArgument) {
  throw new Error('用法：node ios-testlab/verify.mjs Ioser.app TestLab-1.0.1.app TestLab-1.0.2.app 输出目录');
}
const output = path.resolve(outputArgument);
fs.mkdirSync(output, { recursive: true });
const dataDir = fs.mkdtempSync(path.join(output, 'workspace-'));
const simctl = (...args) => execFileSync('/usr/bin/xcrun', ['simctl', ...args], { encoding: 'utf8', timeout: 180000 }).trim();
const bundleId = 'com.androider.testlab';
const runtimes = JSON.parse(simctl('list', 'runtimes', '--json')).runtimes;
const ios = runtimes.filter(runtime => runtime.isAvailable && runtime.identifier.includes('.iOS-') && Number(runtime.version.split('.')[0]) >= 16).at(-1);
assert(ios, '未安装 iOS 16 或更新版本的 Simulator Runtime。');
const models = JSON.parse(simctl('list', 'devicetypes', '--json')).devicetypes;
const iphone = models.find(model => model.identifier.endsWith('.iPhone-15')) || models.find(model => model.identifier.endsWith('.iPhone-14'));
assert(iphone, 'Xcode 未提供可用的 iPhone 设备类型。');
const name = `Ioser TestLab ${new Date().toISOString().replace(/[:.]/g, '-')}`;
const deviceId = simctl('create', name, iphone.identifier, ios.identifier);
assert.match(deviceId, /^[a-f0-9-]{36}$/i);
fs.writeFileSync(path.join(output, 'simulator.txt'), `${name}\n${deviceId}\n${ios.version}\n`);
console.log(`Simulator ${name} · iOS ${ios.version} · ${deviceId}`);

const env = { ...process.env, IOSER_DATA_DIR: dataDir };
delete env.ELECTRON_RUN_AS_NODE;
const executablePath = path.resolve(installedIoser, 'Contents', 'MacOS', 'Ioser');
const app = await electron.launch({ executablePath, args: [], env, timeout: 60000 });
const checks = [];
try {
  const page = await app.firstWindow({ timeout: 30000 });
  await page.getByRole('heading', { name: '测试用例', exact: true }).waitFor();
  await page.evaluate(id => window.api.bootSimulator(id), deviceId);
  const install = async file => {
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] });
    }, path.resolve(file));
    const installed = await page.evaluate(async id => {
      const selected = await window.api.importApp();
      return window.api.installAppMany([id], selected.path);
    }, deviceId);
    assert.equal(installed.app.bundleId, bundleId);
    assert.equal(installed.results[0].error, undefined, installed.results[0].error);
    return installed.app.version;
  };
  assert.equal(await install(legacyApp), '1.0.1');
  const ready = await page.evaluate(id => window.api.startWda(id), deviceId);
  const device = ready.find(item => item.id === deviceId);
  assert.equal(device?.state, 'device', JSON.stringify(device));
  assert.match(device.wdaUrl, /^http:\/\/127\.0\.0\.1:\d+$/);
  const request = async (route, method = 'GET', body) => {
    const response = await fetch(device.wdaUrl + route, {
      method, headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30000)
    });
    const { value } = await response.json();
    if (!response.ok || value?.error) throw new Error(`WDA ${method} ${route}: ${value?.message || response.status}`);
    return value;
  };
  async function interact(action) {
    const { sessionId } = await request('/session', 'POST', { capabilities: { alwaysMatch: { bundleId, shouldWaitForQuiescence: false } } });
    assert(sessionId);
    const base = '/session/' + encodeURIComponent(sessionId);
    const call = (route, method, data) => request(base + route, method, data);
    const element = async label => {
      const quoted = JSON.stringify(label);
      const hits = await call('/elements', 'POST', { using: 'predicate string', value: `visible == true AND (label == ${quoted} OR name == ${quoted} OR value == ${quoted})` });
      return hits[0]?.['element-6066-11e4-a52e-4f735466cecf'] || hits[0]?.ELEMENT;
    };
    const wait = async label => {
      for (let attempt = 0; attempt < 12; attempt++) {
        const id = await element(label);
        if (id) return '/element/' + encodeURIComponent(id);
        await delay(450);
      }
      throw new Error('Simulator 未显示：' + label);
    };
    const tap = async label => call(await wait(label) + '/click', 'POST', {});
    const fill = async (label, value, clear = false) => {
      const target = await wait(label);
      await call(target + '/click', 'POST', {});
      if (clear) await call(target + '/clear', 'POST', {});
      await call(target + '/value', 'POST', { value: [...value] });
      try { await call('/wda/keyboard/dismiss', 'POST', {}); } catch { /* The next action can move focus. */ }
    };
    try { await action({ tap, fill, wait }); }
    finally { await request(base, 'DELETE'); }
  }
  await interact(async ({ tap, fill, wait }) => {
    await wait('欢迎回来');
    await tap('login.submit');
    await wait('请输入账号和密码');
    await fill('login.account', 'test');
    await fill('login.password', '000000');
    await tap('login.submit');
    await wait('账号或密码错误');
    await fill('login.password', '123456', true);
    await tap('login.submit');
    await wait('plan.add');
    await tap('plan.add');
    await fill('plan.title', 'UpgradePlan');
    await tap('plan.save');
    await wait('UpgradePlan');
    await tap('nav.profile');
    await tap('profile.avatar.edit');
    await tap('薄荷绿');
    await wait('当前头像：薄荷绿');
  });
  checks.push('空账号及错误密码校验、成功登录、1.0.1 新建计划与修改头像');
  assert.equal(await install(currentApp), '1.0.2');
  await interact(async ({ tap, fill, wait }) => {
    await wait('UpgradePlan');
    await tap('nav.profile');
    await wait('当前头像：薄荷绿');
    await tap('nav.plans');
    await tap('plan.edit');
    await fill('plan.title', 'UpgradedPlan', true);
    await tap('plan.save');
    await wait('UpgradedPlan');
    await tap('plan.delete');
    await tap('取消');
    await wait('UpgradedPlan');
    await tap('nav.diary');
    await tap('diary.add');
    await fill('diary.body', 'abcdefghijklmnopqrstuvwxyz1234567890');
    await tap('diary.save');
    await wait('abcdefghijklmnopqrstuvwxyz1234');
  });
  checks.push('覆盖升级保留登录状态、计划与头像；编辑计划、取消删除、日记 30 字预览');
  try { simctl('terminate', deviceId, bundleId); } catch { /* A WDA session may have closed the app. */ }
  await interact(async ({ tap, wait }) => {
    await wait('UpgradedPlan');
    await tap('nav.diary');
    await wait('abcdefghijklmnopqrstuvwxyz1234');
    await tap('nav.plans');
    await tap('plan.delete');
    await tap('删除');
    await wait('还没有计划');
  });
  checks.push('重启后计划和日记持久化；确认删除后显示空列表');
  await interact(async ({ tap, fill, wait }) => {
    await tap('nav.profile');
    await tap('profile.password');
    await tap('password.save');
    await wait('请填写完整的密码信息');
    await fill('password.current', '123456');
    await fill('password.new', 'test5678');
    await fill('password.confirmation', 'test5678');
    await tap('password.save');
    await wait('密码修改成功');
    await tap('password.login');
    await fill('login.account', 'test');
    await fill('login.password', '123456');
    await tap('login.submit');
    await wait('账号或密码错误');
    await fill('login.password', 'test5678', true);
    await tap('login.submit');
    await wait('plan.add');
  });
  checks.push('修改密码表单校验、旧密码失效、新密码重新登录');

  const session = await page.evaluate(({ deviceId, bundleId }) => window.api.stabilityStart(deviceId, bundleId, {
    minutes: 4, maxEvents: 12, throttleMs: 450, monitorPerformance: false, takeScreenshots: true, seed: 42,
    script: { name: 'testlab.json', content: JSON.stringify([
      { name: '导航到日记并校验持久化内容', when: ['nav.diary', 'plan.add'], maxTries: 1, actions: [{ type: 'tap', label: 'nav.diary' }],
        expect: [{ label: 'diary.add', present: true }, { label: 'abcdefghijklmnopqrstuvwxyz1234', present: true }] }
    ]) }
  }), { deviceId, bundleId });
  let result = session;
  const deadline = Date.now() + 270000;
  while (Date.now() < deadline && (
    ['starting', 'running', 'stopping'].includes(result.status) || (result.status === 'completed' && !result.reportReady)
  )) {
    await delay(500);
    result = await page.evaluate(id => window.api.stabilityRead(id), session.id);
  }
  assert.equal(result.status, 'completed', result.error || result.logs.join('\n'));
  assert.equal(result.reportReady, true, '稳定性报告尚未保存。');
  assert.equal(result.steps, 12);
  assert.equal(result.ruleExecutions, 1);
  assert.equal(result.ruleFailures + result.ruleErrors + (result.screenshotErrors || 0), 0);
  const report = path.join(dataDir, 'stability', session.id, 'bug_report.html');
  assert(fs.existsSync(report));
  const events = fs.readFileSync(path.join(path.dirname(report), 'steps.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert(events.some(event => event.type === 'rule' && event.outcome === 'passed'));
  const operations = events.filter(event => event.type === 'explore' && event.outcome === 'observed');
  assert.equal(operations.length, 12);
  for (const event of operations) assert(event.screenshot && fs.existsSync(path.join(path.dirname(report), event.screenshot)));
  checks.push('从 DMG 安装的 Ioser 执行 WDA 规则、12 个探索事件、逐步截图和 HTML 报告');

  fs.writeFileSync(path.join(output, 'acceptance.json'), JSON.stringify({ deviceId, name, ios: ios.version, report, checks }, null, 2));
  console.log(checks.join('\n'));
  console.log(`报告：${report}`);
} finally {
  await app.close();
}
