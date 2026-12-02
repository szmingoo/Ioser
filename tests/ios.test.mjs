import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const directory = fs.mkdtempSync(path.join(fs.mkdirSync('.test-data', { recursive: true }) || '.test-data', 'ios-'));
async function load(name) {
  const file = path.resolve(directory, `${name}.mjs`);
  await build({ entryPoints: [`src/main/${name}.ts`], outfile: file, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
  return import(pathToFileURL(file).href);
}
const ios = await load('ios');
const apps = await load('apps');
const probe = await load('performance-probe');
const { WdaClient, validateWdaAddress } = await load('wda');
const { parseRules } = await load('stability-engine');
const { validateStabilityOptions } = await load('stability');
const { StabilityRules } = await load('stability-rules');
const { machoSlices, validateSimulatorBinary } = await load('macho');
const id = '8818a1aa-1234-4567-abcd-0123456789ab';

test('Mach-O platform checks reject arm64 device builds even when CPU and plist claim compatibility', () => {
  function thin(cpu, platform, legacy = false) {
    const buffer = Buffer.alloc(56);
    buffer.writeUInt32LE(0xfeedfacf, 0); buffer.writeUInt32LE(cpu, 4);
    buffer.writeUInt32LE(1, 16); buffer.writeUInt32LE(24, 20);
    buffer.writeUInt32LE(legacy ? 0x25 : 0x32, 32); buffer.writeUInt32LE(24, 36); buffer.writeUInt32LE(platform, 40);
    return buffer;
  }
  const simulator = thin(0x0100000c, 7), device = thin(0x0100000c, 2), intel = thin(0x01000007, 0, true);
  validateSimulatorBinary(simulator, 'arm64'); validateSimulatorBinary(intel, 'x86_64');
  assert.throws(() => validateSimulatorBinary(device, 'arm64'), /Simulator/);
  assert.throws(() => validateSimulatorBinary(simulator, 'x86_64'), /Simulator/);
  const fat = Buffer.alloc(256); fat.writeUInt32BE(0xcafebabe, 0); fat.writeUInt32BE(2, 4);
  fat.writeUInt32BE(64, 16); fat.writeUInt32BE(simulator.length, 20);
  fat.writeUInt32BE(128, 36); fat.writeUInt32BE(intel.length, 40);
  simulator.copy(fat, 64); intel.copy(fat, 128);
  assert.deepEqual(machoSlices(fat), [{ architecture: 'arm64', platform: 7 }, { architecture: 'x86_64', platform: 7 }]);
  fat.writeUInt32BE(99999, 16); assert.throws(() => machoSlices(fat), /大小/);
  for (const buffer of [Buffer.alloc(0), Buffer.alloc(4), simulator.subarray(0, 40)]) assert.throws(() => machoSlices(buffer));
});

test('only available iOS simulators are listed and an unbound booted device is not ready', () => {
  const list = ios.parseSimulators({ devices: {
    'com.apple.CoreSimulator.SimRuntime.iOS-18-2': [{ udid: id, name: 'iPhone 16', isAvailable: true, state: 'Booted' }, { udid: id, name: 'Removed', isAvailable: false }],
    'com.apple.CoreSimulator.SimRuntime.tvOS-18-2': [{ udid: id, isAvailable: true }],
  } });
  assert.equal(list.length, 1); assert.equal(list[0].state, 'unconfigured'); assert.equal(list[0].label, 'iPhone 16 · iOS 18.2');
  assert.throws(() => ios.validateSimulatorId('127.0.0.1:8100'));
  assert.throws(() => ios.parseSimulators({}));
});

test('WDA bindings accept local HTTP only and equivalent loopback endpoints normalize', () => {
  assert.equal(validateWdaAddress('localhost:8100/'), 'http://127.0.0.1:8100');
  assert.equal(validateWdaAddress('http://127.0.0.1:8100'), 'http://127.0.0.1:8100');
  for (const url of ['file:///tmp/test', 'http://example.com:8100', 'http://user:secret@localhost:8100', 'http://localhost:8100?secret=x']) assert.throws(() => validateWdaAddress(url));
  ios.validateWdaSimulatorInfo({ isSimulator: true, simulatorUDID: id.toUpperCase() }, id);
  assert.throws(() => ios.validateWdaSimulatorInfo({ isSimulator: true, simulatorUDID: 'another-simulator' }, id), /UDID/);
  assert.throws(() => ios.validateWdaSimulatorInfo({ isSimulator: false, simulatorUDID: id }, id), /真机/);
});

test('Simulator discovery retains custom instance names and uses Xcode model metadata', () => {
  const type = 'com.apple.CoreSimulator.SimDeviceType.iPhone-SE-3rd-generation';
  const list = ios.parseSimulators({
    devicetypes: [{ name: 'iPhone SE (3rd generation)', identifier: type }],
    devices: {
      'com.apple.CoreSimulator.SimRuntime.iOS-17-2': [{ udid: id, name: '回归环境', deviceTypeIdentifier: type, isAvailable: true, state: 'Booted' }]
    }
  });
  assert.equal(list[0].label, '回归环境 · Apple iPhone SE (3rd generation) · iOS 17.2');
  assert.equal(list[0].modelIdentifier, 'iPhone-SE-3rd-generation');
  assert.equal(list[0].state, 'unconfigured');
});

test('uninstall only lists user apps and excludes the WDA runner', () => {
  const listing = {
    'com.apple.mobilesafari': { ApplicationType: 'System' },
    'com.example.fixture': { ApplicationType: 'User', CFBundleDisplayName: ' 示例应用 ' },
    'com.example.unknown': {},
    'com.facebook.WebDriverAgentRunner.xctrunner': { ApplicationType: 'User' }
  };
  assert.deepEqual(apps.parseInstalledApplications(listing, true), [{ packageName: 'com.example.fixture', name: '示例应用' }]);
  assert.deepEqual(apps.parseInstalledApplications(listing), Object.keys(listing).map(packageName => ({ packageName })));
  assert.throws(() => apps.parseInstalledApplications([]), /已安装应用列表/);
});

test('Simulator app validation distinguishes device platform, architecture and deployment version', () => {
  const info = { CFBundleSupportedPlatforms: ['iPhoneSimulator'], CFBundleIdentifier: 'com.example.test-app', CFBundleName: 'Demo', MinimumOSVersion: '18.2' };
  assert.equal(apps.validateAppInfo(info, '/Demo.app', ['arm64'], 'arm64').bundleId, 'com.example.test-app');
  assert.equal(apps.validateAppInfo(info, '/Demo.app', ['x86_64'], 'x86_64').name, 'Demo');
  assert.throws(() => apps.validateAppInfo({ ...info, CFBundleSupportedPlatforms: ['iPhoneOS'] }, '/Demo.app', ['arm64'], 'arm64'), /Simulator/);
  assert.throws(() => apps.validateAppInfo(info, '/Demo.app', ['x86_64'], 'arm64'), /架构/);
  assert.equal(apps.compareVersions('18.2', '18.1.9'), 1);
  assert.equal(apps.compareVersions('18.0', '18'), 0);
  assert.equal(apps.compareVersions('17.5', '18.1'), -1);
});

test('process metrics select only the exact target app and preserve RSS units', () => {
  const text = 'PID Status Label\n44 0 UIKitApplication:com.example.app[001]\n45 0 UIKitApplication:com.example.app2[001]\n46 0 UIKitApplication:com.example.app.extension[001]\n- 0 UIKitApplication:com.example.app[002]\n';
  assert.deepEqual(probe.parseLaunchctlPids(text, 'com.example.app'), [44]);
  const point = probe.performancePoint({ at: 2000, processes: [{ pid: 44, startedAt: 'fixture', cpuMs: 50000, rssKb: 2048 }], cpuCount: 4, rssKb: 2048, totalMemoryKb: 8192, processCount: 1 }, undefined, 1000);
  assert.equal(point.memoryPssMb, 2); assert.equal(point.memoryPercent, 25); assert.equal(point.cpuPercent, null); assert.equal(point.elapsedMs, 1000);
  assert.throws(() => probe.parseProcessMetrics('invalid'));
});

async function withServer(handler, work) {
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try { await work(`http://127.0.0.1:${server.address().port}`); }
  finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}
test('WDA owns exactly one session and reports protocol failures', async () => {
  const requests = [];
  await withServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    requests.push([req.method, req.url, chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined]);
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/session') res.end(JSON.stringify({ value: { sessionId: 'own-session' } }));
    else if (req.url.endsWith('/broken')) { res.statusCode = 404; res.end(JSON.stringify({ value: { error: 'no such element', message: 'missing button' } })); }
    else res.end(JSON.stringify({ value: null }));
  }, async base => {
    const client = await new WdaClient(base).connect('com.example.app');
    await assert.rejects(client.session('/broken'), /missing button/);
    await client.destroy(); await client.destroy();
  });
  assert.equal(requests[0][2].capabilities.alwaysMatch.bundleId, 'com.example.app');
  assert.equal(requests.filter(([method]) => method === 'DELETE').length, 1);
  assert.equal(requests.at(-1)[1], '/session/own-session');
});
test('cancellation interrupts WDA requests but does not prevent session cleanup', async () => {
  let deleted = false;
  await withServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'DELETE') { deleted = true; res.end('{"value":null}'); }
    else if (req.url === '/session') res.end('{"value":{"sessionId":"owned"}}');
  }, async base => {
    const controller = new AbortController();
    const client = await new WdaClient(base, controller.signal, 1000).connect();
    const request = client.session('/waiting');
    setTimeout(() => controller.abort(), 20);
    await assert.rejects(request, /abort/i);
    await client.destroy();
  });
  assert(deleted);
});
test('rules reject Python and unsupported actions; defaults remain isolated per app', () => {
  const content = JSON.stringify([{ name: 'login', when: '登录', actions: [{ type: 'tap', label: '登录' }], expect: [{ label: '首页', present: true }] }]);
  assert.equal(parseRules(content)[0].when, '登录');
  assert.throws(() => parseRules('import unittest'), /JSON/);
  assert.throws(() => parseRules('[{"name":"bad","actions":[{"type":"shell"}],"expect":[]}]'));
  assert.throws(() => validateStabilityOptions({ minutes: 0, throttleMs: 300, maxEvents: 0, monitorPerformance: false }));
  const rules = new StabilityRules(path.join(directory, 'rules'));
  rules.save('com.example.a', { name: 'login.json', content });
  assert.equal(rules.read('com.example.b'), undefined);
  const saved = rules.list()[0]; rules.apply('com.example.b', saved.id);
  rules.save('com.example.a', null);
  assert.equal(rules.read('com.example.b').content, content);
  assert.equal(rules.list().length, 1);
});
