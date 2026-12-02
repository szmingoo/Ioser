import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

fs.mkdirSync('.test-data', { recursive: true });
const figmaLink = 'https://www.figma.com/design/abc123/Frame?node-id=1-2';

async function bundle(entry, outfile, plugins = []) {
  await build({ entryPoints: [entry], outfile, bundle: true, platform: 'node', format: 'esm', packages: 'external', plugins });
  return import(pathToFileURL(path.resolve(outfile)).href + `?t=${Date.now()}`);
}

const { ServiceConnections } = await bundle('src/main/service-connections.ts', path.join('.test-data', 'service-connections.mjs'));

function fixture({ apiKey = '', token = '', verificationLink = '' } = {}) {
  const security = { value: { baseUrl: 'http://127.0.0.1:18001', apiKey }, save(config) { this.value = config; } };
  const figma = { token, verificationLink, save(value, link) { this.token = value; this.verificationLink = link || ''; } };
  const scanner = { test: async () => {} };
  const verify = {
    mobsf: async config => { if (config.apiKey === 'bad') throw new Error('wrong key'); },
    figma: async value => { if (value === 'bad') throw new Error('forbidden for figma-token'); }
  };
  return { service: new ServiceConnections({ security, figma, scanner, verify }), security, figma };
}

test('configured services are verified from local settings without a database', async () => {
  const { service, security, figma } = fixture({ apiKey: 'mobsf-key', token: 'figma-token', verificationLink: figmaLink });
  const status = await service.sync();
  assert.equal(status.mobsf.configured, true);
  assert.equal(status.mobsf.connected, true);
  assert.equal(status.figma.configured, true);
  assert.equal(status.figma.connected, true);
  assert.deepEqual(service.status, status);
  assert.equal(security.value.apiKey, 'mobsf-key');
  assert.equal(figma.token, 'figma-token');
});

test('missing credentials and verification links stay local and are reported clearly', async () => {
  const empty = await fixture().service.sync();
  assert.deepEqual(empty, {
    mobsf: { configured: false, connected: false },
    figma: { configured: false, connected: false }
  });
  const partial = await fixture({ token: 'figma-token' }).service.sync();
  assert.equal(partial.figma.configured, true);
  assert.equal(partial.figma.connected, false);
  assert.match(partial.figma.message, /缺少验证画板链接/);
});

test('unavailable services do not expose secrets or modify saved settings', async () => {
  const { service, security, figma } = fixture({ apiKey: 'bad', token: 'bad', verificationLink: figmaLink });
  const status = await service.sync();
  assert.equal(status.mobsf.connected, false);
  assert.equal(status.figma.connected, false);
  assert.ok(!status.mobsf.message.includes('bad'));
  assert.ok(!status.figma.message.includes('bad'));
  assert.equal(security.value.apiKey, 'bad');
  assert.equal(figma.token, 'bad');
  assert.equal(figma.verificationLink, figmaLink);
});

test('a failed status refresh never clears local credentials', async () => {
  const { service } = fixture({ apiKey: 'mobsf-key', token: 'figma-token', verificationLink: figmaLink });
  service.sync = async () => { throw new Error('network unavailable'); };
  await service.refreshQuietly();
  assert.deepEqual(service.status, {});
});

test('Figma verification link persists and a successful test keeps the saved token', async () => {
  const directory = fs.mkdtempSync(path.resolve('.test-data', 'figma-config-'));
  const electronStub = {
    name: 'electron-stub',
    setup(builder) {
      builder.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'stub' }));
      builder.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
        contents: `export const safeStorage = {
          isEncryptionAvailable: () => true,
          encryptString: value => Buffer.from('enc:' + value),
          decryptString: payload => Buffer.from(payload).toString().replace(/^enc:/, '')
        };`,
        loader: 'js'
      }));
    }
  };
  const { FigmaConfiguration } = await bundle('src/main/figma-config.ts', path.join(directory, 'figma-config.mjs'), [electronStub]);
  const config = new FigmaConfiguration(directory);
  const saved = config.save('figma-token', figmaLink);
  assert.equal(saved.verificationLink, 'https://www.figma.com/design/abc123?node-id=1%3A2');
  const disk = JSON.parse(fs.readFileSync(path.join(directory, 'figma.json'), 'utf8'));
  assert.equal(disk.encryptedToken, Buffer.from('enc:figma-token').toString('base64'));
  assert(!JSON.stringify(disk).includes('figma-token'));
  const reloaded = new FigmaConfiguration(directory);
  assert.equal(reloaded.token, 'figma-token');
  assert.equal(reloaded.verificationLink, saved.verificationLink);
  reloaded.saveVerificationLink('https://www.figma.com/design/Other/Frame?node-id=3-4');
  const restored = new FigmaConfiguration(directory);
  assert.equal(restored.token, 'figma-token');
  assert.equal(restored.verificationLink, 'https://www.figma.com/design/Other?node-id=3%3A4');
});
