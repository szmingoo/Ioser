import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { build } from 'esbuild';
import sharp from 'sharp';
fs.mkdirSync('.test-data', { recursive: true });
const directory = fs.mkdtempSync(path.resolve('.test-data', 'stability-'));
const file = path.join(directory, 'stability.mjs');
await build({ entryPoints: ['src/main/stability.ts'], outfile: file, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
const { StabilityRunner, validateStabilityOptions } = await import(pathToFileURL(file).href);
const deviceId = '8818a1aa-1234-4567-abcd-0123456789ab';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jS1kAAAAASUVORK5CYII=', 'base64');
async function fixture(work, { state = 4, sourceError = false, source, screenshot = png, activeElement = false } = {}) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    calls.push({ method: req.method, url: req.url, body: chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined });
    let value = null;
    if (req.url === '/session') value = { sessionId: 'fixture-session' };
    else if (req.url.endsWith('/wda/apps/state')) value = typeof state === 'function' ? state(calls) : state;
    else if (req.url.endsWith('/window/size')) value = { width: 390, height: 844 };
    else if (req.url.endsWith('/elements')) value = [{ ELEMENT: 'fixture-element' }];
    else if (activeElement && req.url.endsWith('/element/active')) value = { ELEMENT: 'fixture-focus' };
    else if (activeElement && req.url.endsWith('/attribute/type')) value = 'XCUIElementTypeTextField';
    else if (req.url.endsWith('/source')) value = sourceError ? { error: 'unknown error', message: 'source unavailable' } : source ? source(calls) : '<AppiumAUT><XCUIElementTypeApplication x="0" y="0" width="390" height="844"><XCUIElementTypeButton name="Home" label="Home" x="30" y="200" width="330" height="50" visible="true" enabled="true"/></XCUIElementTypeApplication></AppiumAUT>';
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ value }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const dataPath = fs.mkdtempSync(path.join(directory, 'run-'));
  fs.writeFileSync(path.join(dataPath, 'simulators.json'), JSON.stringify([{ id: deviceId, wdaUrl: `http://127.0.0.1:${server.address().port}` }]));
  let captures = 0;
  const runner = new StabilityRunner(dataPath, () => {}, { capture: async () => { captures++; return screenshot; }, maxRecoveries: 2 });
  try { await work({ runner, calls, dataPath, captures: () => captures }); }
  finally { await runner.stopActive(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}
const device = { id: deviceId, state: 'device', label: 'Protocol fixture (not a real iOS device)' };
const options = { minutes: 1, throttleMs: 50, maxEvents: 3, monitorPerformance: false, seed: 42, takeScreenshots: false };
const exploratoryOptions = { ...options, exploratory: true, login: { username: 'tester', password: 'secret' } };
async function finish(runner) {
  const deadline = Date.now() + 10000;
  while (runner.active && Date.now() < deadline) await delay(10);
  assert(!runner.active, 'runner should finish within protocol fixture deadline');
}

test('exploratory config requires non-empty credentials and never echoes them to IPC', () => {
  for (const login of [undefined, { username: '', password: 'secret' }, { username: 'tester', password: '' }, { username: '   ', password: 'secret' }]) {
    assert.throws(() => validateStabilityOptions({ ...exploratoryOptions, login }), /探索测试必须填写自动登录账号和密码/);
  }
  assert.deepEqual(validateStabilityOptions(exploratoryOptions).login, exploratoryOptions.login);
  // The security runtime check reuses exploration without an app login.
  assert.equal(validateStabilityOptions({ ...options, exploratory: true }, false).login, undefined);
});

test('auto-login fills a WDA credential form before random exploration resumes', async () => {
  const loginPage = (account, password) => `<AppiumAUT><XCUIElementTypeApplication x="0" y="0" width="390" height="844"><XCUIElementTypeTextField name="account" label="账号" value="${account}" x="20" y="200" width="350" height="44" visible="true" enabled="true"/><XCUIElementTypeSecureTextField name="password" label="密码" value="${password}" x="20" y="260" width="350" height="44" visible="true" enabled="true"/><XCUIElementTypeButton name="login" label="登录" x="20" y="330" width="350" height="44" visible="true" enabled="true"/></XCUIElementTypeApplication></AppiumAUT>`;
  const homePage = '<AppiumAUT><XCUIElementTypeApplication x="0" y="0" width="390" height="844"><XCUIElementTypeButton name="Home" label="Home" x="30" y="200" width="330" height="50" visible="true" enabled="true"/></XCUIElementTypeApplication></AppiumAUT>';
  await fixture(async ({ runner, calls }) => {
    const session = runner.start(device, 'com.example.fixture', { ...exploratoryOptions, minutes: 0, maxEvents: 2 });
    await finish(runner);
    const result = runner.read(session.id);
    assert.equal(result.status, 'completed', result.error);
    assert.equal(result.steps, 2);
    assert.equal(result.loginResult?.status, 'submitted');
    const values = calls.filter(call => call.url.endsWith('/value')).map(call => call.body.value.join(''));
    assert(values.includes('tester')); assert(values.includes('secret'));
    assert(calls.some(call => call.url.includes('/wda/keyboard/dismiss')));
  }, {
    activeElement: true,
    source: calls => {
      const written = needle => calls.some(call => call.url.endsWith('/value') && (call.body?.value || []).join('').includes(needle));
      if (calls.some(call => call.url.includes('/wda/keyboard/dismiss'))) return homePage;
      return loginPage(written('tester') ? 'tester' : '', written('secret') ? '••••••' : '');
    },
  });
});

test('event limit, mutex, trace and disabled screenshots work through real HTTP WDA protocol', async () => fixture(async ({ runner, dataPath, calls, captures }) => {
  const session = runner.start(device, 'com.example.fixture', options);
  assert.throws(() => runner.start(device, 'com.example.fixture', options), /已有/);
  await finish(runner);
  const result = runner.read(session.id); assert.equal(result.status, 'completed'); assert.equal(result.steps, 3); assert.equal(result.finishReason, '达到探索事件上限'); assert.equal(captures(), 0);
  const folder = path.join(dataPath, 'stability', session.id), html = fs.readFileSync(path.join(folder, 'index.html'), 'utf8');
  assert(html.includes('本次未开启逐步截图')); assert(html.includes('Property Checking Statistics')); assert(!html.includes('cdn.jsdelivr'));
  const events = fs.readFileSync(path.join(folder, 'steps.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(events.filter(event => event.type === 'explore' && event.outcome === 'observed').length, 3);
  assert.equal(calls.filter(call => call.method === 'DELETE').length, 1);
}));

test('enabled screenshots attach an image to every observed operation and appear in report timeline', async () => fixture(async ({ runner, dataPath, captures }) => {
  const session = runner.start(device, 'com.example.fixture', { ...options, takeScreenshots: true });
  await finish(runner);
  const folder = path.join(dataPath, 'stability', session.id);
  const events = fs.readFileSync(path.join(folder, 'steps.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  const operations = events.filter(event => event.type === 'explore' && event.outcome === 'observed');
  assert.equal(operations.length, 3); assert(operations.every(event => event.screenshot && fs.existsSync(path.join(folder, event.screenshot))));
  assert.equal(captures(), 8); // initial/final plus before/after each operation
  const html = fs.readFileSync(path.join(folder, 'index.html'), 'utf8'); assert(html.includes('screenshot-img')); assert(html.includes(operations[0].screenshot));
  assert(events.filter(event => event.phase === 'before').every(event => event.screenshot));
  assert(html.includes('<svg class="interaction-marker"'), 'coordinate markers belong to the pre-operation screenshot');
  assert.deepEqual(events.filter(event => event.phase === 'before').map(event => event.step), [1, 2, 3]);
  const details = fs.readFileSync(path.join(folder, 'details.html'), 'utf8'); assert(details.includes('step-image')); assert(details.includes(operations[0].screenshot));
}));

test('exploration without a timer stops after 100 events on a stable page', async () => fixture(async ({ runner }) => {
  const { id } = runner.start(device, 'com.example.fixture', { ...exploratoryOptions, minutes: 0, maxEvents: 0 });
  await finish(runner);
  const result = runner.read(id);
  assert.equal(result.status, 'completed');
  assert.equal(result.steps, 100);
  assert.equal(result.eventsWithoutNewScreen, 100);
  assert.equal(result.recoveryCount, 0);
  assert.equal(result.finishReason, '连续 100 个事件未发现新界面');
}));

test('Figma checklist matches an iOS hierarchy and writes report evidence even with step screenshots off', async t => {
  const design = await sharp({ create: { width: 195, height: 422, channels: 3, background: '#ffffff' } })
    .composite([{ input: Buffer.from('<svg width="195" height="422"><rect x="15" y="70" width="165" height="55" fill="#8245dc"/></svg>') }]).png().toBuffer();
  const fetch = globalThis.fetch;
  const secret = 'mock-figma-coverage-token';
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(input);
    if (url.hostname === '127.0.0.1') return fetch(input, init);
    if (url.hostname === 'figma-alpha-api.s3.us-west-2.amazonaws.com') {
      assert.equal(init.headers, undefined);
      return new Response(design);
    }
    assert.equal(init.headers['X-Figma-Token'], secret);
    if (url.pathname === '/v1/files/FixtureKey') return Response.json({ name: 'Fixture', document: {
      id: '0:0', type: 'DOCUMENT', children: [{ id: '0:1', type: 'CANVAS', children: [{
        id: '1:1', type: 'FRAME', name: 'Home', children: [{ id: '1:2', type: 'TEXT', characters: 'Home' }]
      }] }]
    } });
    assert.equal(url.pathname, '/v1/images/FixtureKey');
    return Response.json({ images: { '1:1': 'https://figma-alpha-api.s3.us-west-2.amazonaws.com/1.png' } });
  });
  await fixture(async ({ runner, captures }) => {
    const configuration = { ...exploratoryOptions, minutes: 0, figmaLink: 'https://www.figma.com/design/FixtureKey/Fixture?node-id=1-1' };
    assert.throws(() => runner.start(device, 'com.example.fixture', configuration), /访问令牌/);
    const session = runner.start(device, 'com.example.fixture', configuration, secret);
    await finish(runner);
    const result = runner.read(session.id);
    assert.equal(result.status, 'completed', result.error);
    assert.equal(result.finishReason, '已覆盖全部 Figma 设计目标');
    assert.equal(result.steps, 0);
    assert.equal(captures(), 1);
    assert.deepEqual(result.figmaCoverage, { total: 1, covered: 1, review: 0, pending: 0, unavailable: 0 });
    const folder = runner.folder(session.id);
    assert(fs.existsSync(path.join(folder, 'coverage/evidence/1.png')));
    assert.match(fs.readFileSync(path.join(folder, 'details.html'), 'utf8'), /Figma 覆盖清单/);
    assert.doesNotMatch(fs.readFileSync(path.join(folder, 'session.json'), 'utf8'), new RegExp(secret));
  }, { screenshot: design });
});

test('source failures are failures with details, never a successful zero-event exploration', async () => fixture(async ({ runner }) => {
  const session = runner.start(device, 'com.example.fixture', options); await finish(runner);
  const result = runner.read(session.id); assert.equal(result.status, 'failed'); assert.match(result.error, /source unavailable/); assert.equal(result.steps, 0); assert(result.reportReady);
}, { sourceError: true }));

test('rule failures remain distinguishable from execution errors and untriggered rules', async () => fixture(async ({ runner, dataPath }) => {
  const rules = [{ name: 'business <script>alert(1)</script>', actions: [], expect: [{ label: 'Home', present: false }] }, { name: 'invariant', kind: 'invariant', actions: [], expect: [{ label: 'Home', present: true }] }];
  const session = runner.start(device, 'com.example.fixture', { ...options, maxEvents: 1, script: { name: 'rules.json', content: JSON.stringify(rules) } });
  await finish(runner); const result = runner.read(session.id);
  assert.equal(result.ruleFailures, 1); assert.equal(result.ruleErrors, 0); assert.equal(result.ruleExecutions, 3);
  const folder = path.join(dataPath, 'stability', session.id), html = fs.readFileSync(path.join(folder, 'index.html'), 'utf8');
  assert(!html.includes('<script>alert(1)</script>')); assert(html.includes('&lt;script&gt;'));
  const stats = JSON.parse(fs.readFileSync(path.join(folder, 'rules-statistics.json'))); assert.equal(stats[1].kind, 'invariant'); assert.equal(stats[1].passes, 2);
}));

test('stopping an in-flight rule interrupts wait promptly and cannot mark it passed', async () => fixture(async ({ runner, dataPath }) => {
  const session = runner.start(device, 'com.example.fixture', { ...options, script: { name: 'wait.json', content: JSON.stringify([{ name: 'wait', actions: [{ type: 'wait', ms: 10000 }], expect: [{ label: 'Home', present: true }] }]) } });
  const deadline = Date.now() + 1000;
  while (!runner.state().sessions[0].ruleExecutions && Date.now() < deadline) await delay(5);
  assert.equal(runner.state().sessions[0].ruleExecutions, 1);
  const started = Date.now(); const result = await runner.stop(session.id);
  assert(Date.now() - started < 1000); assert.equal(result.status, 'stopped');
  const stats = JSON.parse(fs.readFileSync(path.join(dataPath, 'stability', session.id, 'rules-statistics.json')));
  assert.equal(stats[0].passes, 0); assert.equal(stats[0].interrupted, 1);
}));

test('repeated unexpected exits have a finite recovery budget', async () => fixture(async ({ runner, calls }) => {
  const session = runner.start(device, 'com.example.fixture', options); await finish(runner);
  const result = runner.read(session.id); assert.equal(result.status, 'failed'); assert.equal(result.recoveryCount, 2); assert.equal(result.crashCount, 3); assert.match(result.error, /恢复次数上限/);
  assert.equal(calls.filter(call => call.url.endsWith('/wda/apps/terminate')).length, 2);
}, { state: calls => calls.filter(call => call.url.endsWith('/actions')).length >= calls.filter(call => call.url.endsWith('/wda/apps/launch')).length ? 1 : 4 }));

test('an exit caused by the final allowed action is retained even though no next iteration runs', async () => fixture(async ({ runner, calls, dataPath }) => {
  const session = runner.start(device, 'com.example.fixture', { ...options, maxEvents: 1 }); await finish(runner);
  const result = runner.read(session.id); assert.equal(result.status, 'completed'); assert.equal(result.steps, 1); assert.equal(result.crashCount, 1); assert.equal(result.recoveryCount, 0);
  const events = fs.readFileSync(path.join(dataPath, 'stability', session.id, 'steps.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert(events.some(event => event.type === 'app-exit' && event.step === 1));
  assert(!calls.some(call => call.url.endsWith('/wda/apps/terminate')), 'an already finished run must not relaunch the app');
}, { state: calls => calls.some(call => call.url.endsWith('/actions')) ? 1 : 4 }));

test('an exit during a property is recorded before an assertion can mistake the system UI for the app', async () => fixture(async ({ runner, dataPath }) => {
  const session = runner.start(device, 'com.example.fixture', { ...options, maxEvents: 1, script: { name: 'exit.json', content: JSON.stringify([{ name: 'trigger exit', actions: [{ type: 'tap', label: 'Home' }], expect: [{ label: 'Home', present: true }] }]) } });
  await finish(runner); const result = runner.read(session.id);
  assert.equal(result.status, 'failed'); assert.equal(result.crashCount, 1); assert.equal(result.ruleErrors, 1); assert.equal(result.ruleFailures, 0);
  const stats = JSON.parse(fs.readFileSync(path.join(dataPath, 'stability', session.id, 'rules-statistics.json'))); assert.equal(stats[0].passes, 0);
}, { state: calls => calls.some(call => call.url.endsWith('/click')) ? 1 : 4 }));

test('properties preserve their resulting page, then check invariants and newly eligible rules before exploring again', async () => fixture(async ({ runner, calls, dataPath }) => {
  const rules = [
    { name: 'open', when: 'Home', actions: [{ type: 'tap', label: 'Home' }], expect: [{ label: 'Done', present: true }] },
    { name: 'result', when: 'Done', maxTries: 1, actions: [], expect: [{ label: 'Done', present: true }] },
    { name: 'always', kind: 'invariant', actions: [], expect: [{ label: 'Fatal', present: false }] },
  ];
  const session = runner.start(device, 'com.example.fixture', { ...options, maxEvents: 1, takeScreenshots: true, script: { name: 'rules.json', content: JSON.stringify(rules) } });
  await finish(runner); const result = runner.read(session.id); assert.equal(result.status, 'completed'); assert(result.ruleFailures > 0);
  const folder = path.join(dataPath, 'stability', session.id);
  const stats = JSON.parse(fs.readFileSync(path.join(folder, 'rules-statistics.json')));
  assert.equal(stats[0].passes, 1); assert.equal(stats[1].passes, 1); assert.equal(stats[2].passes, 1); assert(stats[2].fails >= 1);
  const events = fs.readFileSync(path.join(folder, 'steps.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  const start = events.find(event => event.ruleName === 'open' && event.title.startsWith('规则开始'));
  const end = events.find(event => event.ruleName === 'open' && event.outcome === 'passed');
  assert.equal(end.startSequence, start.sequence); assert.equal(end.executionId, start.executionId); assert(start.screenshot);
  assert.equal(calls.filter(call => call.url.endsWith('/actions')).length, 1, 'no exploration event between chained properties');
  assert.equal(calls.filter(call => call.url.endsWith('/elements')).length, 1, 'assertions and guards must use snapshots, not live element queries');
}, { source: calls => {
  const changed = calls.some(call => call.url.endsWith('/click'));
  return `<AppiumAUT><XCUIElementTypeApplication x="0" y="0" width="390" height="844"><XCUIElementTypeButton label="${changed ? 'Done' : 'Home'}" x="30" y="200" width="330" height="50" visible="true" enabled="true"/>${changed ? '<XCUIElementTypeStaticText label="Fatal" x="30" y="300" width="330" height="50" visible="true"/>' : ''}</XCUIElementTypeApplication></AppiumAUT>`;
} }));
