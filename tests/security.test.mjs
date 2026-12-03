import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve('.test-data', `security-unit-${Date.now()}`); fs.mkdirSync(root, { recursive: true });
const bundle = path.join(root, 'security.mjs');
await build({ stdin: { contents: "export * from './src/main/security'; export * from './src/main/security-app';", resolveDir: process.cwd() }, outfile: bundle, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
const { SecurityScanner, securityFindings, validateSecurityConfig, walkSecurityApp, removeSecurityInput } = await import(pathToFileURL(bundle).href);
// The HTTP fixture exercises the MobSF protocol; native .app validation and ditto are
// deliberately separate from this cross-platform test and exercised by test:security on Mac.
const archive = Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.from('protocol fixture only')]);
const hash = createHash('md5').update(archive).digest('hex');
const appPath = path.join(root, 'Fixture.app'); fs.mkdirSync(appPath); fs.writeFileSync(path.join(appPath, 'original'), 'keep');
const report = {
  md5: hash, bundle_id: 'com.example.security', app_name: '<script>alert(1)</script>', app_version: '1.0',
  binary_info: { arch: 'ARM64' },
  ats_analysis: { ats_findings: [{ severity: 'high', issue: 'Arbitrary loads allowed', description: '<b>Disable arbitrary loads</b>' }] },
  binary_analysis: { findings: { weak_crypto: { severity: 'warning', detailed_desc: 'Weak algorithm & avoid <b>legacy</b>', cwe: 'CWE-327', 'owasp-mobile': 'M5' } } },
  code_analysis: { findings: { sample: { metadata: { severity: 'info', description: 'Optional source analysis' }, files: { 'Main.m': '12,34' } } } },
  macho_analysis: { name: 'Fixture', pie: { severity: 'info', description: 'PIE enabled' }, code_signature: { severity: 'warning', description: 'No distribution signature' }, encrypted: { severity: 'warning', description: 'Not encrypted' } },
  dylib_analysis: [{ name: 'Frameworks/libexample.dylib', pie: { severity: 'info', description: 'Not applicable to dylib' } }],
  framework_analysis: [{ name: 'Frameworks/Example.framework/Example', stack_canary: { severity: 'warning', description: 'Cannot identify canary' } }],
  permissions: { NSCameraUsageDescription: { status: 'dangerous', info: 'Camera', reason: 'Capture profile picture' } },
  secrets: ['suspected constant'], file_analysis: [{ issue: 'Plist Files', files: [{ file_path: 'Fixture.app/Info.plist' }] }], firebase_urls: []
};
const options = overrides => ({
  inspect: async file => { if (file !== appPath) throw new Error('请选择 .app'); return { app: { path: appPath, bundleId: report.bundle_id, architectures: ['arm64'] }, size: archive.length }; },
  prepare: async (_file, folder, _selected, signal) => { signal.throwIfAborted(); const target = path.join(folder, 'input', 'input.ipa'); await fs.promises.mkdir(path.dirname(target)); await fs.promises.writeFile(target, archive); return target; },
  pollMs: 10, ...overrides
});
const until = async check => { const deadline = Date.now() + 6000; while (!check()) { if (Date.now() > deadline) throw new Error('Security test timed out'); await new Promise(resolve => setTimeout(resolve, 10)); } };
async function fixture(mode = 'normal') {
  let complete = false, taskPolls = 0;
  const calls = [], server = http.createServer(async (request, response) => {
    const chunks = []; for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks), endpoint = new URL(request.url, 'http://localhost').pathname.split('/').at(-1);
    calls.push({ endpoint, authorization: request.headers.authorization, body: body.toString() });
    const reply = (status, data) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(data)); };
    if (request.headers.authorization !== 'test-secret') return reply(401, { error: 'Unauthorized' });
    if (endpoint === 'scans') return reply(200, { content: [], count: 0 });
    if (endpoint === 'upload') { assert(body.includes(archive)); assert(body.includes(Buffer.from('filename="simulator-app.ipa"'))); return reply(200, { hash: mode === 'wrong-hash' ? '0'.repeat(32) : hash, scan_type: mode === 'wrong-type' ? 'apk' : 'ipa' }); }
    if (endpoint === 'scan_logs') return reply(200, { logs: ['analysis running test-secret'] });
    if (endpoint === 'scan') {
      if (mode === 'hang') { response.writeHead(200, { 'Content-Type': 'application/json' }); response.write('{'); return; }
      if (mode === 'async') return reply(200, { task_id: 'task-a' });
      if (mode === 'error') return reply(200, { error: 'engine error test-secret' });
      if (mode === 'redirect') { response.writeHead(302, { Location: '/leak' }); return response.end(); }
      await new Promise(resolve => setTimeout(resolve, 40)); complete = true; return reply(200, report);
    }
    if (endpoint === 'tasks') { if (++taskPolls > 1) complete = true; return reply(200, [{ task_id: 'task-a', checksum: hash, completed_at: complete ? new Date().toISOString() : null, status: 'Success' }]); }
    if (endpoint === 'report_json') return reply(complete ? 200 : 404, complete ? { ...report, ...(mode === 'wrong-bundle' ? { bundle_id: 'com.wrong.app' } : {}) } : { report: 'Report not Found' });
    if (endpoint === 'download_pdf') { if (mode === 'bad-pdf') return reply(200, { error: 'PDF unavailable' }); response.writeHead(200, { 'Content-Type': 'application/pdf' }); return response.end('%PDF-1.4\nfixture'); }
    return reply(404, { error: 'Unknown endpoint' });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { config: { baseUrl: `http://127.0.0.1:${server.address().port}`, apiKey: 'test-secret' }, calls, close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }) };
}

test('iOS fields retain ATS, binary rule evidence, library protections and privacy reasons; Simulator signing is not a release verdict', () => {
  for (const baseUrl of ['file:///etc', 'http://user:pass@localhost', 'https://localhost/#fragment']) assert.throws(() => validateSecurityConfig({ baseUrl, apiKey: 'key' }));
  assert.throws(() => validateSecurityConfig({ baseUrl: 'http://localhost', apiKey: '' }), /API Key/);
  assert.throws(() => securityFindings({ ...report, bundle_id: undefined }), /iOS/);
  assert.throws(() => securityFindings({ ...report, macho_analysis: {} }), /Mach-O/);
  const findings = securityFindings(report);
  assert.equal(findings.find(item => item.category === '隐私权限').severity, 'info');
  assert.match(findings.find(item => item.category === '隐私权限').description, /profile picture/);
  assert.deepEqual(findings.find(item => item.category === '代码安全').evidence, ['Main.m：12,34']);
  assert.equal(findings.find(item => item.category === 'ATS 网络配置').description, 'Disable arbitrary loads');
  assert.equal(findings.find(item => item.title === '二进制加密').severity, 'unknown');
  assert.equal(findings.find(item => item.title === '代码签名').severity, 'unknown');
  assert(findings.find(item => item.category === '二进制规则').references.includes('M5'));
  assert(findings.some(item => item.category === '动态库防护'));
  assert(findings.some(item => item.category === 'Framework 防护'));
  assert.equal(findings.find(item => item.category === '文件安全').severity, 'unknown');
  const extra = securityFindings({ ...report, trackers: { trackers: [{ name: 'Fixture tracker', categories: ['Analytics'], url: 'https://example.invalid' }] }, firebase_urls: [{ severity: 'warning', title: 'Fixture Firebase check', description: 'Review database policy' }] });
  assert.equal(extra.find(item => item.category === '跟踪组件').title, 'Fixture tracker');
  assert.equal(extra.find(item => item.category === 'Firebase 配置').title, 'Fixture Firebase check');
});

test('HTTP upload/scan/report, first scan vs rescan, original data preservation and history recovery', async () => {
  const service = await fixture(), dataPath = path.join(root, 'complete'), events = [];
  try {
    const scanner = new SecurityScanner(dataPath, update => events.push(update), options());
    assert.match(await scanner.test(service.config), /连接成功/);
    await assert.rejects(scanner.select(path.join(root, 'invalid.ipa')), /\.app/);
    const selected = await scanner.select(appPath);
    const state = scanner.state(); assert.equal(state.selectedApp.id, selected.id);
    assert.equal('file' in state.selectedApp, false, 'navigation state exposes only the selected app metadata');
    state.selectedApp.architectures.push('external-mutation');
    await scanner.test(service.config);
    assert.equal(scanner.state().selectedApp.id, selected.id, 'loading or testing connection configuration preserves the selection');
    assert.deepEqual(scanner.state().selectedApp.architectures, ['arm64']);
    for (let n = 0; n < 2; n++) {
      const started = scanner.start(selected.id, service.config);
      assert.throws(() => scanner.start(selected.id, service.config), /正在进行/);
      await until(() => !scanner.active);
      const result = scanner.read(started.id);
      assert.equal(result.status, 'completed', result.error); assert(result.reportReady && result.pdfReady);
      assert.equal(result.counts.high, 1); assert.equal(result.findingCount, 11);
      assert.equal(result.versionName, '1.0'); assert.equal(result.packageName, report.bundle_id);
      assert.equal(result.inputKind, 'simulator-app'); assert(result.scopeNotes.length >= 3);
      assert(!result.logs.join('\n').includes('test-secret'));
      const html = fs.readFileSync(scanner.report(started.id, 'html'), 'utf8');
      assert.equal(result.appName, 'alert(1)'); assert(!html.includes('<script>')); assert(html.includes('Weak algorithm &amp; avoid legacy')); assert(html.includes('App Store'));
      assert(fs.readFileSync(scanner.report(started.id, 'pdf')).subarray(0, 5).equals(Buffer.from('%PDF-')));
      assert.equal(JSON.parse(fs.readFileSync(scanner.report(started.id, 'json'), 'utf8')).md5, hash);
      assert(!fs.existsSync(path.join(dataPath, 'security/scans', started.id, 'input')));
      assert.equal(fs.readFileSync(path.join(appPath, 'original'), 'utf8'), 'keep');
    }
    assert.deepEqual(service.calls.filter(call => call.endpoint === 'scan').map(call => new URLSearchParams(call.body).get('re_scan')), ['0', '1']);
    const restored = new SecurityScanner(dataPath, () => {}); assert.equal(restored.state().scans.length, 2);
    assert(events.some(item => item.phase === 'scanning'));
    assert.throws(() => scanner.read('../outside'), /不存在/);
  } finally { await service.close(); }
});

test('authentication, wrong upload type/hash, wrong Bundle ID, server errors and redirects fail without leaking API key', async () => {
  for (const mode of ['wrong-hash', 'wrong-type', 'wrong-bundle', 'error', 'redirect']) {
    const service = await fixture(mode);
    try {
      const scanner = new SecurityScanner(path.join(root, mode), () => {}, options());
      const selected = await scanner.select(appPath), record = scanner.start(selected.id, service.config);
      await until(() => !scanner.active);
      const result = scanner.read(record.id); assert.equal(result.status, 'failed', mode); assert(!result.error.includes('test-secret')); assert(!result.reportReady);
      assert(!service.calls.some(item => item.endpoint === 'leak'));
      await assert.rejects(scanner.test({ ...service.config, apiKey: 'wrong-key' }), /API Key/);
    } finally { await service.close(); }
  }
});

test('combined scan keeps a completed static report when the runtime check is stopped', async () => {
  const service = await fixture();
  const data = path.join(root, 'combined-stop');
  const device = { id: '8818a1aa-1234-4567-abcd-0123456789ab', state: 'device', label: 'iOS Fixture' };
  const runtime = { id: 'baac5bad-f4be-4403-8da3-c26683e93201', purpose: 'security', deviceId: device.id, packageName: report.bundle_id, status: 'running', steps: 7, crashCount: 1, anrCount: 0, ruleFailures: 0, ruleErrors: 0, reportReady: false };
  const scanner = new SecurityScanner(data, () => {}, options());
  try {
    const record = scanner.startCombined(service.config, device, report.bundle_id, {
      resolveApp: async () => appPath,
      explore: signal => new Promise(resolve => {
        scanner.updateRuntime(runtime);
        signal.addEventListener('abort', () => resolve({ ...runtime, status: 'stopped', reportReady: true }), { once: true });
      })
    });
    assert.equal(scanner.activeRuntimeDeviceId, device.id);
    await until(() => scanner.read(record.id).runtime?.result?.steps === 7);
    assert(!fs.existsSync(path.join(data, 'security/scans', record.id, 'input')));
    assert(scanner.read(record.id).pdfReady);
    const cancelled = await scanner.cancel(record.id);
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.runtime.result.status, 'stopped');
    assert(cancelled.runtime.result.reportReady);
    assert(fs.existsSync(scanner.report(record.id, 'html')));
    assert.equal(scanner.activeRuntimeDeviceId, undefined);
    assert.deepEqual(new SecurityScanner(data, () => {}).read(record.id), cancelled);
  } finally { await scanner.close(); await service.close(); }
});

test('combined scan preserves runtime results after MobSF fails and skips runtime if cancelled during static analysis', async () => {
  for (const mode of ['error', 'hang']) {
    const service = await fixture(mode);
    const device = { id: '8818a1aa-1234-4567-abcd-0123456789ab', state: 'device', label: 'iOS Fixture' };
    const scanner = new SecurityScanner(path.join(root, 'combined-' + mode), () => {}, options());
    let explored = false;
    try {
      const { id } = scanner.startCombined(service.config, device, report.bundle_id, {
        resolveApp: async () => appPath,
        explore: async () => {
          explored = true;
          return { purpose: 'security', id: 'f9d4593e-fa59-4c5f-ab71-e1dbd111b2f4', deviceId: device.id, packageName: report.bundle_id, status: 'completed', steps: 3, crashCount: 0, anrCount: 0, ruleFailures: 0, ruleErrors: 0, reportReady: true };
        }
      });
      if (mode === 'hang') {
        await until(() => scanner.read(id).phase === 'scanning');
        assert.equal((await scanner.cancel(id)).status, 'cancelled');
        assert.equal(explored, false);
      } else {
        await until(() => !scanner.active);
        const result = scanner.read(id);
        assert.equal(result.status, 'partial');
        assert.match(result.staticError, /engine error/);
        assert.doesNotMatch(result.staticError, /test-secret/);
        assert.equal(result.runtime.result.status, 'completed');
        assert(result.runtime.result.reportReady);
        assert(!result.reportReady);
      }
    } finally { await scanner.close(); await service.close(); }
  }
});

test('response body timeout and cancellation stop local waiting, freeze records and clear temporary inputs', async () => {
  const service = await fixture('hang');
  try {
    const scanner = new SecurityScanner(path.join(root, 'timeout'), () => {}, options({ scanTimeout: 100, pollMs: 20 }));
    const selected = await scanner.select(appPath), first = scanner.start(selected.id, service.config);
    await until(() => !scanner.active);
    assert.equal(scanner.read(first.id).status, 'failed'); assert.match(scanner.read(first.id).error, /超时/);
    const next = scanner.start(selected.id, service.config); await until(() => scanner.read(next.id).phase === 'scanning');
    const cancelled = await scanner.cancel(next.id); assert.equal(cancelled.status, 'cancelled'); assert(!scanner.active);
    await new Promise(resolve => setTimeout(resolve, 60)); assert.deepEqual(scanner.read(next.id), cancelled);
    assert(!fs.existsSync(path.join(root, 'timeout/security/scans', next.id, 'input')));
  } finally { await service.close(); }
});

test('async task completion and PDF failure retain HTML and original JSON', async () => {
  for (const mode of ['async', 'bad-pdf']) {
    const service = await fixture(mode);
    try {
      const scanner = new SecurityScanner(path.join(root, mode), () => {}, options());
      const selected = await scanner.select(appPath), record = scanner.start(selected.id, service.config);
      await until(() => !scanner.active);
      const result = scanner.read(record.id); assert.equal(result.status, 'completed', result.error); assert(result.reportReady);
      if (mode === 'bad-pdf') { assert(!result.pdfReady); assert(result.reportWarning); }
      else assert(service.calls.filter(item => item.endpoint === 'tasks').length >= 2);
    } finally { await service.close(); }
  }
});

test('restarting an interrupted scan retains history, removes abandoned input and bounds live logs', () => {
  const dataPath = path.join(root, 'crash-recovery'), id = '5c06b685-79d3-49a8-a173-24c820166eb0', folder = path.join(dataPath, 'security/scans', id);
  fs.mkdirSync(path.join(folder, 'input'), { recursive: true }); fs.writeFileSync(path.join(folder, 'input/old.ipa'), archive);
  fs.writeFileSync(path.join(folder, 'session.json'), JSON.stringify({ id, status: 'running', startedAt: new Date().toISOString() }));
  fs.writeFileSync(path.join(folder, 'execution.log'), ('a'.repeat(1000) + '\n').repeat(1000));
  const scanner = new SecurityScanner(dataPath, () => {});
  const result = scanner.read(id); assert.equal(result.status, 'interrupted'); assert(!scanner.active);
  assert(!fs.existsSync(path.join(folder, 'input'))); assert(result.logs.join('\n').length <= 256 * 1024);
});

test('snapshot copies original data, rejects external links and cycles, honors cancellation and limits expanded size', async () => {
  const input = path.join(root, 'links.app'), copy = path.join(root, 'copy.app'); fs.mkdirSync(input);
  fs.writeFileSync(path.join(input, 'Info.plist'), 'fixture'); fs.mkdirSync(path.join(input, 'Resources')); fs.writeFileSync(path.join(input, 'Resources/data'), 'keep');
  await walkSecurityApp(input, copy); assert.equal(fs.readFileSync(path.join(copy, 'Resources/data'), 'utf8'), 'keep');
  const controller = new AbortController(); controller.abort(); await assert.rejects(walkSecurityApp(input, undefined, controller.signal));
  const outside = path.join(root, 'outside'); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'secret'), 'do not copy');
  fs.symlinkSync(outside, path.join(input, 'external'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(walkSecurityApp(input), /目录外/); fs.unlinkSync(path.join(input, 'external'));
  fs.symlinkSync(input, path.join(input, 'cycle'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(walkSecurityApp(input), /循环/); fs.unlinkSync(path.join(input, 'cycle'));
  fs.symlinkSync(path.join(input, 'Resources'), path.join(input, 'internal'), process.platform === 'win32' ? 'junction' : 'dir');
  const linkedCopy = path.join(root, 'linked.app'); await walkSecurityApp(input, linkedCopy);
  assert.equal(fs.readFileSync(path.join(linkedCopy, 'internal/data'), 'utf8'), 'keep'); assert(!fs.lstatSync(path.join(linkedCopy, 'internal')).isSymbolicLink());
  const large = path.join(input, 'large'); const fd = fs.openSync(large, 'w'); fs.ftruncateSync(fd, 1024 ** 3 + 1); fs.closeSync(fd);
  await assert.rejects(walkSecurityApp(input), /1 GB/); fs.unlinkSync(large);
  const cleanup = path.join(root, 'cleanup'); fs.mkdirSync(path.join(cleanup, 'input'), { recursive: true }); fs.writeFileSync(path.join(cleanup, 'keep'), 'keep'); removeSecurityInput(cleanup); assert(fs.existsSync(path.join(cleanup, 'keep')));
});

test('retired scanner records stay on disk and do not appear in MobSF history', () => {
  const data = path.join(root, 'retired-scanner-history');
  const records = [
    ['00000000-0000-0000-0000-000000000001', 'scans', { zapReport: { siteCount: 1 } }],
    ['00000000-0000-0000-0000-000000000002', 'scans', { zapTarget: { endpoint: 'https://example.invalid' } }],
    ['00000000-0000-0000-0000-000000000003', 'zap-scans', { engine: 'zap' }]
  ];
  const originalFiles = records.map(([id, collection, metadata]) => {
    const directory = path.join(data, 'security', collection, id);
    fs.mkdirSync(directory, { recursive: true });
    const file = path.join(directory, 'session.json');
    const original = JSON.stringify({ id, status: 'running', ...metadata });
    fs.writeFileSync(file, original);
    return { file, original, id };
  });
  const scanner = new SecurityScanner(data, () => {});
  assert.deepEqual(scanner.state().scans, []);
  for (const { file, original, id } of originalFiles) {
    assert.equal(fs.readFileSync(file, 'utf8'), original);
    assert.throws(() => scanner.read(id), /记录不存在/);
  }
});
