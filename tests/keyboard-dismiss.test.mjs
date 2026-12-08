import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const directory = path.join(process.cwd(), '.test-data', `keyboard-dismiss-${Date.now()}`);
fs.mkdirSync(directory, { recursive: true });
const bundle = path.join(directory, 'stability-engine.mjs');
await build({ entryPoints: ['src/main/stability-engine.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'esm' });
const { executeExploreAction } = await import(pathToFileURL(bundle).href);

test('exploratory input dismisses the keyboard after setting the value', async () => {
  const calls = [];
  const client = {
    session: async (route, method = 'GET', body) => {
      calls.push({ route, method, body });
      if (route === '/window/size') return { width: 1000, height: 1000 };
      if (route === '/element/active') return { ELEMENT: 'field-1' };
      if (route === '/element/field-1/attribute/type') return 'XCUIElementTypeTextField';
      return undefined;
    },
  };
  await executeExploreAction(client, {
    id: 'input-1', type: 'input', label: '备注', text: 'Ioser123',
    box: [100, 100, 200, 120], kind: 'XCUIElementTypeTextField',
  });
  const valueIndex = calls.findIndex(call => call.route === '/element/field-1/value' && call.method === 'POST');
  const dismissIndex = calls.findIndex(call => call.route === '/wda/keyboard/dismiss' && call.method === 'POST');
  assert.ok(valueIndex >= 0, 'value must be written to the focused field');
  assert.ok(dismissIndex > valueIndex, 'keyboard must be hidden before the next exploration step');
});

test('a failed keyboard dismissal does not abort a successful input', async () => {
  const client = {
    session: async (route, method = 'GET') => {
      if (route === '/window/size') return { width: 1000, height: 1000 };
      if (route === '/element/active') return { ELEMENT: 'field-1' };
      if (route === '/element/field-1/attribute/type') return 'XCUIElementTypeTextField';
      if (route === '/wda/keyboard/dismiss') throw new Error('no keyboard');
      return undefined;
    },
  };
  await assert.doesNotReject(executeExploreAction(client, {
    id: 'input-2', type: 'input', label: '备注', text: '自动化测试',
    box: [100, 100, 200, 120], kind: 'XCUIElementTypeTextField',
  }));
});
