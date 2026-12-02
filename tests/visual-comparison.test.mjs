import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { build } from 'esbuild';
import sharp from 'sharp';

fs.mkdirSync('.test-data', { recursive: true });
const directory = fs.mkdtempSync(path.resolve('.test-data', 'visual-comparison-'));
const file = path.join(directory, 'visual.mjs');
await build({ entryPoints: ['src/main/visual-comparison.ts'], outfile: file, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
const { VisualComparisons, imageDifference } = await import(pathToFileURL(file).href);

const fixtureImage = background => sharp({ create: { width: 100, height: 200, channels: 3, background } }).png().toBuffer();

test('Figma comparison stores all three images and restores history independently of the case report', async t => {
  const expected = await fixtureImage('#ffffff'), actual = await fixtureImage('#112233');
  assert.equal((await imageDifference(expected, expected)).differencePercent, 0);
  const screenshot = path.join(directory, 'case.png');
  fs.writeFileSync(screenshot, actual);
  const device = { id: '8818a1aa-1234-4567-abcd-0123456789ab', label: 'iPhone fixture' };
  const testCase = { id: 1, name: '查看首页' };
  const run = { id: 'fixture-run', status: 'completed', results: [{ screenshot, status: 'passed' }] };
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    if (url.hostname === 'api.figma.com') {
      assert.equal(options.headers['X-Figma-Token'], 'visual-api-fixture-token');
      assert.equal(url.pathname, '/v1/images/FixtureKey');
      assert.equal(url.searchParams.get('ids'), '1:2');
      return Response.json({ images: { '1:2': 'https://figma-alpha-api.s3.us-west-2.amazonaws.com/fixture.png' } });
    }
    assert.equal(url.hostname, 'figma-alpha-api.s3.us-west-2.amazonaws.com');
    assert.equal(options.headers, undefined);
    return new Response(expected);
  });
  const comparisons = new VisualComparisons(directory, value => value);
  const start = comparisons.start('https://www.figma.com/design/FixtureKey/Demo?node-id=1-2', testCase, device, 'visual-api-fixture-token',
    () => ({ run, done: Promise.resolve(), stop: async () => {} }));
  const deadline = Date.now() + 5000;
  while (comparisons.activeId && Date.now() < deadline) await delay(10);
  const [result] = comparisons.list();
  assert.equal(result.status, 'completed', result.error);
  assert.equal(result.differencePercent, 100);
  fs.rmSync(screenshot);
  const restored = new VisualComparisons(directory, () => { throw new Error('Archived run should not be read'); });
  assert.equal(restored.list()[0].id, start.id);
  for (const image of ['design', 'screenshot', 'difference']) assert.match(await restored.image(start.id, image), /^data:image\/png;base64,/);
});
