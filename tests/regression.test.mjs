import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import sharp from 'sharp';

await fs.mkdir('.test-data', { recursive: true });
const directory = await fs.mkdtemp(path.resolve('.test-data', 'regression-'));
const bundle = path.join(directory, 'regression.cjs');
await build({
  stdin: { contents: "export { Regressions } from './src/main/regression'; export { validateRegressionYaml } from './src/main/regression-yaml'; export { listModels } from './src/main/models';", resolveDir: process.cwd() },
  outfile: bundle, bundle: true, platform: 'node', format: 'cjs', packages: 'external'
});
const { Regressions, validateRegressionYaml, listModels } = (await import(pathToFileURL(bundle).href)).default;

async function listen(t, handler) {
  const server = http.createServer(async (request, response) => {
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      await handler(request, response, Buffer.concat(chunks));
    } catch (error) { response.writeHead(500); response.end(String(error)); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  return 'http://127.0.0.1:' + server.address().port;
}

async function waitFor(read, expected) {
  for (let i = 0; i < 100; i++) {
    const actual = read();
    if (actual === expected) return;
    await delay(25);
  }
  assert.equal(read(), expected);
}

test('WDA records normalized gestures and text, synchronizes YAML, and replays on the selected simulator', async t => {
  const objects = new Map();
  const storage = await listen(t, (request, response, data) => {
    const url = new URL(request.url, 'http://local');
    if (url.searchParams.has('location')) return response.end('<LocationConstraint>us-east-1</LocationConstraint>');
    if (request.method === 'PUT') { objects.set(url.pathname, data); return response.end(); }
    if (request.method === 'GET' && objects.has(url.pathname)) return response.end(objects.get(url.pathname));
    response.writeHead(404).end('<Error><Code>NoSuchKey</Code></Error>');
  });
  const png = await sharp({ create: { width: 240, height: 400, channels: 3, background: '#123456' } }).png().toBuffer();
  const launches = [], gestures = [], text = [];
  async function simulator(deviceId, width, height) {
    return listen(t, (request, response, data) => {
      const body = data.length ? JSON.parse(data) : undefined;
      const send = value => response.end(JSON.stringify({ value }));
      if (request.url === '/wda/device/info') return send({ isSimulator: true, simulatorUDID: deviceId });
      if (request.url === '/session') { launches.push(body.capabilities.alwaysMatch.bundleId); return send({ sessionId: 'test' }); }
      if (request.url === '/session/test/window/size') return send({ width, height });
      if (request.url === '/screenshot') return send(png.toString('base64'));
      if (request.url === '/session/test/actions') { gestures.push(body.actions[0].actions[0]); return send(null); }
      if (request.url === '/session/test/wda/keys') { text.push(body.value.join('')); return send(null); }
      if (request.url === '/session/test' && request.method === 'DELETE') return send(null);
      response.writeHead(404); send({ error: 'unknown command' });
    });
  }
  const original = { id: '00000000-0000-0000-0000-000000000001' };
  const target = { id: '00000000-0000-0000-0000-000000000002' };
  const urls = { [original.id]: await simulator(original.id, 240, 400), [target.id]: await simulator(target.id, 360, 600) };
  const regressions = new Regressions(path.join(directory, 'workspace'), {
    deviceUrl: id => urls[id],
    storage: () => ({ endpoint: storage, bucket: 'ioser', prefix: 'regression', accessKey: 'test-key', secretKey: 'fixture-secret' }),
    settings: () => ({ caseTimeout: 5, model: {} }),
    notify: () => {}
  });
  t.after(() => regressions.close());
  const recording = await regressions.record(original, 'com.example.original');
  assert.equal((await regressions.frame(recording.id)).width, 240);
  await regressions.input(recording.id, { type: 'gesture', start: [.5, .5], end: [.5, .5], duration: 30 });
  await regressions.input(recording.id, { type: 'text', value: '输入文本' });
  await regressions.finishRecording(recording.id, '录制回放测试');
  const row = () => regressions.state().rows[0];
  await waitFor(() => row().status, 'ready');
  const { yaml, revision } = await regressions.yaml(row().id);
  assert.equal(validateRegressionYaml(yaml).bundleId, 'com.example.original');
  await assert.rejects(regressions.save(row().id, yaml.replace('type: text', 'type: shell'), revision), /无效的 iOS 录制操作/);
  const updated = await regressions.save(row().id, yaml.replace('输入文本', '回放文本'), revision);
  assert.notEqual(updated.revision, revision);
  await assert.rejects(regressions.save(row().id, yaml, revision), /版本已更新/);
  const run = regressions.run(row().id, target, 'com.example.replay');
  await waitFor(() => row().runs[0].status, 'passed');
  await waitFor(() => row().runs[0].report, true);
  const report = await fs.readFile(regressions.report(row().id, run), 'utf8');
  assert.match(report, /录制回放测试/);
  assert.deepEqual(launches, ['com.example.original', 'com.example.replay']);
  assert.deepEqual(gestures.map(({ x, y }) => [x, y]), [[120, 200], [180, 300]]);
  assert.deepEqual(text, ['输入文本', '回放文本']);

  const latest = await regressions.yaml(row().id);
  const withWait = latest.yaml.replace('      - type: gesture', '      - type: wait\n        ms: 10000\n      - type: gesture');
  const [{ flow }] = validateRegressionYaml(withWait).tasks;
  assert.equal(flow[0].type, 'wait');
  await regressions.save(row().id, withWait, latest.revision);
  const cancelled = regressions.run(row().id, target, 'com.example.replay');
  await waitFor(() => row().runs[0].message, `录制回放测试 · 1/${flow.length}`);
  await regressions.stop(cancelled);
  assert.equal(row().runs[0].status, 'cancelled');
  assert.equal(gestures.length, 2);
});

test('LM Studio lists only loaded LLMs and falls back to the compatible catalog', async t => {
  let lmStudio = true;
  const endpoint = await listen(t, (request, response) => {
    if (lmStudio && request.url === '/api/v1/models') {
      return response.end(JSON.stringify({ models: [
        { type: 'llm', loaded_instances: [{ id: 'loaded' }, { id: 'loaded' }] },
        { type: 'llm', loaded_instances: [] },
        { type: 'embedding', loaded_instances: [{ id: 'embedding' }] }
      ] }));
    }
    if (request.url === '/v1/models') return response.end(JSON.stringify({ data: ['z', { id: 'a' }, 'z'] }));
    response.writeHead(404).end('{}');
  });
  const config = { provider: 'local', baseUrl: endpoint + '/v1', apiKey: '', model: '' };
  assert.deepEqual(await listModels(config), { source: 'lm-studio', ids: ['loaded'] });
  lmStudio = false;
  assert.deepEqual(await listModels(config), { source: 'compatible', ids: ['a', 'z'] });
});
