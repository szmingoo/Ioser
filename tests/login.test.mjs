import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

fs.mkdirSync('.test-data', { recursive: true });
const directory = fs.mkdtempSync(path.resolve('.test-data', 'login-'));
const file = path.join(directory, 'login-guide.mjs');
await build({ entryPoints: ['src/main/login-guide.ts'], outfile: file, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
const { LoginScreen, LoginGuide } = await import(pathToFileURL(file).href);

const field = (kind, label, value = '') => ({ kind, label, description: label, resource: label.replace(/\s/g, ''), text: value || label, box: [20, 200, 800, 260], clickable: true, enabled: true });
const button = label => ({ kind: 'XCUIElementTypeButton', text: label, description: label, resource: label, box: [20, 330, 800, 390], clickable: true, enabled: true });
const text = value => ({ kind: 'XCUIElementTypeStaticText', text: value, description: '', resource: 'hint', box: [20, 100, 800, 150], clickable: false, enabled: true });
const page = (...nodes) => ({ nodes });
const loginPage = (account = '', password = '') => page(
  field('XCUIElementTypeTextField', '账号', account),
  field('XCUIElementTypeSecureTextField', '密码', password),
  button('登录'),
);

function fakeClient() {
  const calls = [];
  return { calls, session: async (route, method = 'GET', body) => {
    calls.push({ route, method, body });
    if (route.endsWith('/window/size')) return { width: 390, height: 844 };
    if (route.endsWith('/element/active')) return { ELEMENT: 'focus' };
    if (route.endsWith('/attribute/type')) return 'XCUIElementTypeTextField';
    return null;
  } };
}
const written = (client, value) => client.calls.filter(call => call.route.endsWith('/value')).map(call => call.body.value.join('')).includes(value);

test('WDA accessibility labels identify native and in-app credential forms', () => {
  assert(new LoginScreen(loginPage()).isLoginPage());
  assert(new LoginScreen(page(field('XCUIElementTypeTextField', '用户名'), button('提交'))).isLoginPage());
  assert(!new LoginScreen(page(field('XCUIElementTypeTextField', '账号'), button('取消'))).isLoginPage());
  assert(!new LoginScreen(page(button('Home'))).isLoginPage());
  const screen = new LoginScreen(loginPage('账号', '••••'));
  assert.equal(screen.valueOf(screen.accountFields[0]), ''); // placeholder echoed into text
  assert.equal(screen.valueOf(screen.passwordFields[0]), '••••'); // masked value is already filled
});

test('login guide fills both fields, submits, and skips a splash screen after a grace period', async t => {
  const client = fakeClient(), reports = [];
  const guide = new LoginGuide('tester', 'secret', detail => reports.push(detail));
  assert(await guide.bootstrap(loginPage(), client));
  assert.equal(guide.phase, 'fill_account');
  assert(written(client, 'tester'));

  assert(await guide.advance(loginPage('tester'), client));
  assert.equal(guide.phase, 'submit');
  assert(written(client, 'secret'));
  assert(written(client, 'tester'), 'an already filled account is not overwritten');

  assert(await guide.advance(loginPage('tester', '••••••'), client));
  assert.equal(guide.phase, 'verify');
  assert(client.calls.some(call => call.route.includes('/wda/keyboard/dismiss')));
  assert(client.calls.some(call => call.route.endsWith('/actions')), 'submit taps the button');

  assert.equal(await guide.advance(page(button('Home')), client), false);
  assert.equal(guide.status, 'submitted');
  assert.deepEqual(guide.result, { status: 'submitted' });
  assert.equal(reports.length, 1);

  const skipped = new LoginGuide('tester', 'secret');
  for (let i = 0; i < 4; i++) skipped.noteReady();
  assert(!skipped.done);
  skipped.noteReady();
  assert.equal(skipped.status, 'skipped');
});

test('a credential form reappearing after logout is guided again; errors and stalls fail bounded', async () => {
  const client = fakeClient(), reports = [];
  const guide = new LoginGuide('tester', 'secret', detail => reports.push(detail));
  guide.noteReady(); guide.noteReady(); guide.noteReady(); guide.noteReady(); guide.noteReady();
  assert.equal(guide.status, 'skipped');
  assert(guide.rearm(loginPage()), 'session expiry restores the guide');
  assert.equal(guide.done, false);
  assert.equal(guide.phase, 'fill_account');

  const failed = new LoginGuide('tester', 'secret', detail => reports.push(detail));
  await failed.bootstrap(page(field('XCUIElementTypeTextField', '账号'), field('XCUIElementTypeSecureTextField', '密码'), text('密码错误'), button('登录')), client);
  assert.equal(failed.status, 'failed');
  assert.match(failed.reason, /登录失败/);

  const stalled = new LoginGuide('tester', 'secret');
  await stalled.bootstrap(loginPage('tester', '••••'), client);
  assert.equal(stalled.phase, 'submit');
  await stalled.advance(loginPage('tester', '••••'), client);
  assert.equal(stalled.phase, 'verify');
  for (let i = 0; i < 8; i++) await stalled.advance(loginPage('tester', '••••'), client);
  assert.equal(stalled.status, 'failed');
  assert.match(stalled.reason, /提交后仍停留在登录页/);
});
