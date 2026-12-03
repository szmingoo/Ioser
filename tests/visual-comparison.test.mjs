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
await build({
  stdin: { contents: "export * from './src/main/visual-comparison.ts'; export { comparePixels } from './src/main/visual-analysis.ts'; export { parseVisualSnapshot } from './src/main/visual-window.ts';", resolveDir: process.cwd() },
  outfile: file, bundle: true, platform: 'node', format: 'esm', packages: 'external'
});
const { VisualComparisons, comparePixels, parseVisualSnapshot } = await import(pathToFileURL(file).href);

const fixtureImage = background => sharp({ create: { width: 100, height: 200, channels: 3, background } }).png().toBuffer();
const link = 'https://www.figma.com/design/FixtureKey/Demo?node-id=1-2';
const device = { id: '8818a1aa-1234-4567-abcd-0123456789ab', label: 'iPhone fixture' };
const testCase = { id: 1, name: '查看首页' };

async function finished(comparisons) {
  const deadline = Date.now() + 5000;
  while (comparisons.activeId && Date.now() < deadline) await delay(10);
  assert.equal(comparisons.activeId, undefined);
  return comparisons.list()[0];
}

test('UI comparison uses the final iOS view, runs visual analysis and restores an offline report', async t => {
  const expected = await fixtureImage('#ffffff'), actual = await fixtureImage('#112233');
  const screenshot = path.join(directory, 'case.png');
  fs.writeFileSync(screenshot, actual);
  const run = { id: 'fixture-run', status: 'completed', results: [{ screenshot, status: 'passed' }] };
  const model = { baseUrl: 'http://127.0.0.1:9981/v1', model: 'fixture-vision', apiKey: 'visual-fixture-key' };
  const formats = [];
  let modelUnavailable = false;
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    if (url.hostname === 'api.figma.com') {
      assert.equal(options.headers['X-Figma-Token'], 'visual-api-fixture-token');
      assert.equal(url.searchParams.get('ids'), '1:2');
      if (url.pathname === '/v1/files/FixtureKey/nodes') return Response.json({ version: 'fixture', nodes: { '1:2': { document: {
        id: '1:2', name: '首页', type: 'FRAME', absoluteBoundingBox: { x: 20, y: 30, width: 100, height: 200 },
        children: [{ id: '1:3', name: '标题', type: 'TEXT', characters: '欢迎', absoluteBoundingBox: { x: 30, y: 50, width: 50, height: 20 } }]
      } } } });
      assert.equal(url.pathname, '/v1/images/FixtureKey');
      assert.equal(url.searchParams.get('version'), 'fixture');
      assert.equal(url.searchParams.get('use_absolute_bounds'), 'true');
      return Response.json({ images: { '1:2': 'https://figma-alpha-api.s3.us-west-2.amazonaws.com/fixture.png' } });
    }
    if (url.hostname === '127.0.0.1') {
      assert.equal(url.pathname, '/v1/chat/completions');
      assert.equal(options.headers.Authorization, 'Bearer visual-fixture-key');
      if (modelUnavailable) return new Response('model offline visual-fixture-key', { status: 503 });
      const body = JSON.parse(options.body);
      formats.push(body.response_format.type);
      assert.equal(body.model, 'fixture-vision');
      assert.match(body.messages[0].content, /iOS/);
      assert.equal(body.messages[1].content.filter(item => item.type === 'image_url').length, 2);
      assert.match(body.messages[1].content[0].text, /XCUIElementTypeStaticText/);
      if (body.response_format.type === 'json_schema') return new Response('json_schema response_format is unsupported', { status: 400 });
      return Response.json({ choices: [{ message: { content: JSON.stringify({
        comparable: true, summary: '标题层级需要调整。', warnings: [],
        issues: [{ category: '<fixture>', severity: 'medium', title: '背景颜色不同', design_region: { x: 2, y: 3, width: 20, height: 30 } }]
      }) } }] });
    }
    assert.equal(url.hostname, 'figma-alpha-api.s3.us-west-2.amazonaws.com');
    assert.equal(options.headers, undefined);
    return new Response(expected);
  });
  const comparisons = new VisualComparisons(directory, value => value);
  const start = comparisons.start(link, testCase, device, 'visual-api-fixture-token',
    () => ({
      run, model, done: Promise.resolve(), stop: async () => {},
      view: () => ({ nodes: [{ id: 1, kind: 'XCUIElementTypeStaticText', resource: 'welcome', text: '欢迎', description: '欢迎', box: [100, 100, 600, 200] }] })
    }));
  const result = await finished(comparisons);
  assert.equal(result.status, 'completed', result.error);
  assert.equal(result.modelStatus, 'completed');
  assert.equal(result.differencePercent, 100);
  assert.deepEqual(formats, ['json_schema', 'json_object']);
  assert.equal(result.result.measurements.length, 5);
  assert(result.result.measurements.every(item => item.passed));
  assert.equal(result.result.issues[0].title, '背景颜色不同');
  assert.equal(result.result.pixel.diffPercent, 100);
  const luminance = 0.299 * 17 + 0.587 * 34 + 0.114 * 51;
  const c1 = (0.01 * 255) ** 2;
  const expectedSsim = (2 * 255 * luminance + c1) / (255 ** 2 + luminance ** 2 + c1);
  assert(Math.abs(result.result.pixel.ssim - expectedSsim) < 1e-8);
  assert.deepEqual(result.result.pixel.regions.map(item => item.kind), ['component', ...Array(16).fill('grid')]);
  fs.rmSync(screenshot);
  const restored = new VisualComparisons(directory, () => { throw new Error('Archived run should not be read'); });
  assert.deepEqual(restored.list()[0], result);
  for (const image of ['design', 'screenshot', 'heatmap']) assert.match(await restored.image(start.id, image), /^data:image\/png;base64,/);
  assert.equal(await restored.image(start.id, 'difference'), null);
  const html = fs.readFileSync(await restored.reportFile(start.id), 'utf8');
  assert.equal(html.match(/src="data:image\/png;base64,/g).length, 3);
  assert.match(html, /视图层级实测明细/);
  assert.match(html, /class="mark"/);
  assert.match(html, /&lt;fixture&gt;/);
  assert.doesNotMatch(html, /<fixture>|visual-fixture-key|visual-api-fixture-token/);

  fs.writeFileSync(screenshot, actual);
  modelUnavailable = true;
  const modelFailure = new VisualComparisons(path.join(directory, 'model-failure'), value => value);
  const execute = bundleId => () => ({ run, model, done: Promise.resolve(), stop: async () => {}, view: () => ({ nodes: [], foregroundBundleId: bundleId }) });
  modelFailure.start(link, testCase, device, 'visual-api-fixture-token', execute('dev.fixture.ios'), 'dev.fixture.ios');
  const partial = await finished(modelFailure);
  assert.equal(partial.status, 'completed', partial.error);
  assert.equal(partial.modelStatus, 'failed');
  assert.equal(partial.result.pixel.diffPercent, 100);
  const partialHtml = fs.readFileSync(await modelFailure.reportFile(partial.id), 'utf8');
  assert.match(partialHtml, /模型分析失败，已保留实测结果/);
  assert.doesNotMatch(partialHtml, /visual-fixture-key/);

  const wrongApp = new VisualComparisons(path.join(directory, 'wrong-app'), value => value);
  wrongApp.start(link, testCase, device, 'visual-api-fixture-token', execute('com.apple.springboard'), 'dev.fixture.ios');
  const skipped = await finished(wrongApp);
  assert.equal(skipped.modelStatus, 'skipped');
  assert.equal(skipped.result.pixel.alignment.mode, 'unavailable');
  assert.equal(skipped.differencePercent, undefined);
});

test('pixel analysis aligns equal-width frames, supports WDA window crops and skips an aspect mismatch', async () => {
  const png = (width, height) => sharp({ create: { width, height, channels: 3, background: '#ffffff' } }).png().toBuffer();
  const info = { width: 100, height: 200, nodes: [] };
  const design = await png(100, 200);
  const result = await comparePixels(design, await png(200, 402), info);
  assert.equal(result.comparedPixels, 20000);
  assert.equal(result.diffPercent, 0);
  assert.equal(result.ssim, 1);
  assert(result.alignment.screenshotCoverage < 100);
  const framed = await sharp(design).extend({ top: 10, bottom: 10, left: 0, right: 0, background: '#000' }).png().toBuffer();
  const xml = `<AppiumAUT><XCUIElementTypeApplication x="0" y="0" width="100" height="220"><XCUIElementTypeWindow x="0" y="10" width="100" height="200"/></XCUIElementTypeApplication></AppiumAUT>`;
  const { window } = parseVisualSnapshot(xml);
  assert.deepEqual(window, { appBounds: [0, 10, 100, 210], width: 100, height: 220 });
  const ambiguous = xml.replace('</XCUIElementTypeApplication>', '<XCUIElementTypeWindow x="0" y="0" width="100" height="220"/></XCUIElementTypeApplication>');
  assert.equal(parseVisualSnapshot(ambiguous).window, undefined);
  const cropped = await comparePixels(design, framed, info, { appBounds: window.appBounds });
  assert.equal(cropped.alignment.mode, 'app-window');
  assert.equal(cropped.diffPercent, 0);
  assert.equal(cropped.ssim, 1);
  const mismatched = await comparePixels(design, framed, info);
  assert.equal(mismatched.alignment.mode, 'unavailable');
  assert.equal(mismatched.comparedPixels, 0);
  assert.equal(mismatched.ssim, null);
  assert.equal(mismatched.image, undefined);
  const tooSmall = await comparePixels(await png(6, 8), await png(6, 8), info);
  assert.equal(tooSmall.ssim, null);
  assert.equal(tooSmall.diffPercent, 0);
});

test('old visual records preserve original images and hide incompatible scores and reports', async () => {
  const root = path.join(directory, 'legacy');
  const id = '12345678-1234-4321-abcd-123456789abc';
  const folder = path.join(root, 'visual-comparisons', id);
  const record = { id, status: 'completed', startedAt: new Date().toISOString(), differencePercent: 20, designSize: '100 × 200', screenshotSize: '120 × 200' };
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'comparison.json'), JSON.stringify(record));
  const comparisons = new VisualComparisons(root, value => value);
  assert.deepEqual(comparisons.list(), [record]);
  for (const name of ['design', 'screenshot', 'heatmap', 'difference']) fs.writeFileSync(path.join(folder, name + '.png'), await fixtureImage('#111'));
  assert.match(await comparisons.image(id, 'design'), /^data:image\/png;base64,/);
  assert.match(await comparisons.image(id, 'screenshot'), /^data:image\/png;base64,/);
  assert.equal(await comparisons.image(id, 'heatmap'), null);
  assert.equal(await comparisons.image(id, 'difference'), null);
  await assert.rejects(comparisons.reportFile(id), /报告尚未生成/);
  fs.writeFileSync(path.join(folder, 'report.html'), '<p>旧版评分 20%</p>');
  const html = fs.readFileSync(await comparisons.reportFile(id), 'utf8');
  assert.match(html, /旧版像素差异图和评分已隐藏/);
  assert.doesNotMatch(html, /20%/);
  assert.equal(html.match(/src="data:image\/png;base64,/g).length, 2);
});

test('stopping during the Figma lookup cancels both requests and skips the case', async t => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', (_input, { signal }) => new Promise((_resolve, reject) => {
    requests.push(signal);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  const comparisons = new VisualComparisons(path.join(directory, 'stopped'), value => value);
  let ranCase = false;
  const record = comparisons.start(link, testCase, device, 'fixture-token', () => { ranCase = true; });
  await comparisons.stop(record.id);
  assert.equal(requests.length, 1);
  assert(requests.every(signal => signal.aborted));
  assert.equal(ranCase, false);
  assert.equal(comparisons.list()[0].status, 'stopped');
});
