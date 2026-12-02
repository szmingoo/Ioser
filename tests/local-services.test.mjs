import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

fs.mkdirSync('.test-data', { recursive: true });
const root = fs.mkdtempSync(path.resolve('.test-data', 'local-services-'));
const bundle = path.join(root, 'deployment.mjs');
await build({
  entryPoints: ['src/main/local-services.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'esm',
  plugins: [{ name: 'deployment-fixture', setup(builder) {
    builder.onResolve({ filter: /^(electron|node:child_process)$/ }, args => ({ path: args.path, namespace: 'fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path: module }) => ({ contents: module === 'electron' ? `
      export const safeStorage = {
        isAsyncEncryptionAvailable: async () => true,
        encryptStringAsync: async value => Buffer.from(Buffer.from(value).toString('base64')),
        decryptStringAsync: async bytes => ({ result: Buffer.from(bytes.toString(), 'base64').toString() })
      };` : `
      import { promisify } from 'node:util';
      export function execFile() {}
      execFile[promisify.custom] = async (...args) => ({ stdout: await globalThis.ioserTestDocker(...args) });`
    }));
  } }]
});
const { deployLocalService } = await import(pathToFileURL(bundle).href);

const definitions = {
  postgres: { project: 'ioser', volume: 'ioser-postgres16-data', destination: '/var/lib/postgresql/data', port: '15432', target: '5432', variable: 'IOSER_DB_PASSWORD', env: 'POSTGRES_PASSWORD' },
  mobsf: { project: 'ioser-security', volume: 'ioser-security_ioser-mobsf-data', destination: '/home/mobsf/.MobSF', port: '18001', target: '8000', variable: 'IOSER_MOBSF_API_KEY', env: 'MOBSF_API_KEY' },
  zap: { project: 'ioser-zap', volume: 'ioser-zap_ioser-zap-data', destination: '/home/zap/.ZAP', port: '18082', target: '18082', variable: 'IOSER_ZAP_API_KEY' }
};
const missing = resource => Object.assign(new Error(`Missing ${resource}`), { stderr: `no such ${resource}` });

const initMount = '/docker-entrypoint-initdb.d/001-ioser.sql';
const oldSqlSource = 'C:\\old app\\database\\init.sql';
const missingSqlError = 'failed to fulfil mount request: open /run/desktop/mnt/host/c/old app/database/init.sql: not a directory';
function fixture(service, { host = 'unix:///fixture/docker.sock', existing = false, binding = '127.0.0.1', health = 'healthy', repair = false, startError, hasVolume = repair, inUse = false, changed = false } = {}) {
  const spec = definitions[service];
  const calls = [];
  let secret = existing ? 'existing-local-credential' : undefined, running = false, id = 'a'.repeat(64), startingFailed = false;
  const command = async (_file, args, options) => {
    calls.push(args);
    if (args[0] === '--version') return 'Docker version fixture';
    if (args[0] === 'context') return host;
    assert.deepEqual(args.slice(0, 2), ['--host', host]);
    const [name, ...tail] = args.slice(2);
    if (name === 'version') return 'linux';
    if (name === 'compose' && tail[0] === 'version') return 'Docker Compose version fixture';
    if (name === 'inspect' && tail[1] === 'volume') {
      assert.equal(tail[2], spec.volume);
      if (hasVolume) return '[]';
      throw missing('volume');
    }
    if (name === 'inspect') {
      if (!secret) throw missing('container');
      return JSON.stringify({
        Id: startingFailed && changed ? 'c'.repeat(64) : id,
        Config: { Image: service === 'postgres' ? 'postgres:16-alpine' : 'fixture', Labels: { 'com.docker.compose.project': spec.project, 'com.docker.compose.service': service }, Env: ['POSTGRES_DB=ioser', 'POSTGRES_USER=ioser', `${spec.env}=${secret}`], Cmd: [`api.key=${secret}`] },
        HostConfig: { PortBindings: { [`${spec.target}/tcp`]: [{ HostIp: binding, HostPort: spec.port }] } },
        Mounts: [{ Type: 'volume', Name: spec.volume, Destination: spec.destination }, ...(service === 'postgres' ? [{ Type: 'bind', Source: oldSqlSource, Destination: initMount }] : [])],
        State: { Running: running, Health: { Status: health } }
      });
    }
    if (name === 'compose') {
      assert.equal(tail[1], spec.project);
      assert.equal(tail.at(-1), service);
      if (service === 'postgres') assert.equal(options.env.IOSER_DB_PORT, '15432');
      if (repair) {
        assert(tail.includes('--force-recreate'));
        assert(tail.includes('--no-deps'));
        assert.equal(options.env.IOSER_DB_VOLUME_EXTERNAL, 'true');
        assert.equal(options.env[spec.variable], secret);
        assert(fs.statSync(path.join(path.dirname(tail[3]), 'database', 'init.sql')).isFile());
        id = 'b'.repeat(64);
      } else {
        assert(tail.includes('--no-recreate'));
        assert.match(options.env[spec.variable], /^[a-f\d]{64}$/);
      }
      secret = options.env[spec.variable]; running = true; return '';
    }
    if (name === 'start') {
      assert.deepEqual(tail, [id]);
      if (repair || startError) {
        startingFailed = true;
        throw Object.assign(new Error('start failed'), { stderr: startError ?? missingSqlError });
      }
      running = true; return '';
    }
    if (name === 'ps') {
      assert(tail.includes(`volume=${spec.volume}`));
      return inUse ? 'existing-volume-user' : '';
    }
    throw new Error(`Unexpected command: ${name}`);
  };
  return { command, calls, get secret() { return secret; } };
}

test('each local service copies its compose resources and saves only the validated credential', async () => {
  for (const service of Object.keys(definitions)) {
    const docker = fixture(service);
    globalThis.ioserTestDocker = docker.command;
    const directory = path.join(root, service);
    const secret = await deployLocalService(service, {
      directory, resources: process.cwd(), sqlPath: service === 'postgres' ? 'database/init.sql' : undefined,
      probe: async candidate => assert.equal(candidate, docker.secret)
    });
    assert.equal(secret, docker.secret);
    assert(!fs.readFileSync(path.join(directory, `${service}.credentials`), 'utf8').includes(secret));
    if (service === 'postgres') assert.equal(fs.readFileSync(path.join(directory, 'postgres', 'database', 'init.sql'), 'utf8'), fs.readFileSync('database/init.sql', 'utf8'));
  }
});

test('reuse probes an older ZAP container despite its wrong health port and prefers the container key', async () => {
  const docker = fixture('zap', { existing: true, health: 'unhealthy' });
  globalThis.ioserTestDocker = docker.command;
  const candidates = [];
  const key = await deployLocalService('zap', { directory: path.join(root, 'reuse'), resources: process.cwd(), savedSecret: 'stale-key', probe: async candidate => { candidates.push(candidate); } });
  assert.equal(key, docker.secret);
  assert.deepEqual(candidates, [docker.secret]);
  assert(docker.calls.some(args => args.includes('start')));
  assert(!docker.calls.some(args => args.includes('up')));
});

test('remote Docker and containers exposed beyond loopback are rejected before mutation', async () => {
  for (const docker of [fixture('zap', { host: 'ssh://example.invalid' }), fixture('zap', { existing: true, binding: '0.0.0.0' })]) {
    globalThis.ioserTestDocker = docker.command;
    await assert.rejects(deployLocalService('zap', { directory: path.join(root, 'reject'), resources: process.cwd(), probe: async () => assert.fail('unexpected probe') }), /远程服务|项目、端口或数据卷/);
    assert(!docker.calls.some(args => args.includes('up') || args.includes('start')));
  }
});

test('a missing PostgreSQL init mount is repaired using the original volume and credential', async () => {
  const docker = fixture('postgres', { existing: true, repair: true });
  globalThis.ioserTestDocker = docker.command;
  const directory = path.join(root, 'repair-postgres');
  const key = await deployLocalService('postgres', {
    directory, resources: process.cwd(), sqlPath: 'database/init.sql',
    probe: async candidate => assert.equal(candidate, docker.secret)
  });
  assert.equal(key, 'existing-local-credential');
  assert.equal(docker.calls.filter(args => args.includes('--force-recreate')).length, 1);
  assert.equal(fs.readFileSync(path.join(directory, 'postgres', 'database', 'init.sql'), 'utf8'), fs.readFileSync('database/init.sql', 'utf8'));

  // A retry after removal of a container must not silently create an empty database
  // if its previously recovered volume is also missing.
  const removed = fixture('postgres');
  globalThis.ioserTestDocker = removed.command;
  await assert.rejects(deployLocalService('postgres', { directory, resources: process.cwd(), sqlPath: 'database/init.sql', probe: async () => assert.fail('unexpected probe') }), /原有数据卷不存在/);
  assert(!removed.calls.some(args => args.includes('up')));
});

test('unrelated start failures and unsafe PostgreSQL recovery conditions never recreate a container', async () => {
  for (const [scenario, error] of [
    [{ startError: 'port is already allocated' }, /端口 .*已被占用/],
    [{ startError: 'invalid mount config: bind source path does not exist: /host_mnt/c/unrelated/init.sql' }, /Docker 无法启动/],
    [{ repair: true, hasVolume: false }, /原有数据卷不存在/],
    [{ repair: true, inUse: true }, /其他容器使用/],
    [{ repair: true, changed: true }, /状态已变化/]
  ]) {
    const docker = fixture('postgres', { existing: true, ...scenario });
    globalThis.ioserTestDocker = docker.command;
    await assert.rejects(deployLocalService('postgres', { directory: path.join(root, 'refuse-repair'), resources: process.cwd(), sqlPath: 'database/init.sql', probe: async () => assert.fail('unexpected probe') }), error);
    assert(!docker.calls.some(args => args.includes('up')));
  }
});
