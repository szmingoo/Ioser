import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import pg from 'pg';

fs.mkdirSync('.test-data', { recursive: true });
const dataPath = fs.mkdtempSync(path.resolve('.test-data', 'database-workspace-'));
const bundle = path.join(dataPath, 'database.mjs');
await build({ entryPoints: ['src/main/database.ts'], outfile: bundle, bundle: true, packages: 'external', format: 'esm', platform: 'node',
  plugins: [{ name: 'electron-safe-storage', setup({ onResolve, onLoad }) {
    onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'mock' }));
    onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: 'export const safeStorage = { isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value) };' }));
  } }]
});
const { Database } = await import(pathToFileURL(bundle).href);
const password = randomBytes(24).toString('hex');
const image = process.env.IOSER_TEST_POSTGRES_IMAGE || 'postgres:16-alpine';
const docker = (args, env = process.env) => execFileSync('docker', args, { env, encoding: 'utf8' }).trim();
const container = docker(['run', '--pull', 'never', '--rm', '-d', '-p', '127.0.0.1::5432', '-e', 'POSTGRES_PASSWORD', image], { ...process.env, POSTGRES_PASSWORD: password });
let admin, database, config;
try {
  const port = Number(docker(['port', container, '5432/tcp']).split(':').at(-1));
  config = { host: '127.0.0.1', port, database: 'postgres', user: 'postgres', password, ssl: false, enabled: false };
  const deadline = Date.now() + 30000;
  for (;;) {
    admin = new pg.Client({ ...config, connectionTimeoutMillis: 2000 });
    try { await admin.connect(); break; }
    catch (error) { await admin.end(); if (Date.now() >= deadline) throw error; await delay(200); }
  }
  const sql = path.resolve('database/init.sql');
  database = new Database(dataPath, sql);
  await database.save(config);
  await admin.query('CREATE TABLE androider_workspace (id text PRIMARY KEY)');
  await assert.rejects(database.test({ ...config, database: 'missing_io' }), /不存在/);
  assert.match(await database.test(config), /数据库「postgres」存在.*缺少 Ioser 表/);
  await assert.rejects(database.connect(), /缺少 Ioser 表/);
  assert.equal((await admin.query("SELECT to_regclass('public.ioser_workspace') AS workspace")).rows[0].workspace, null);
  await database.initialize();
  assert.equal(database.config.enabled, false);
  assert.match(await database.test(config), /Schema「public」已找到 Ioser 表/);
  await admin.query('DROP TABLE ioser_latest_case');
  assert.match(await database.test(config), /缺少部分 Ioser 表/);
  await assert.rejects(database.connect(), /缺少 Ioser 表/);
  await database.initialize();
  await admin.query(`CREATE SCHEMA "Company workspace"; CREATE ROLE workspace_user LOGIN PASSWORD '${password}';
    GRANT USAGE ON SCHEMA "Company workspace" TO workspace_user;
    REVOKE USAGE ON SCHEMA public FROM PUBLIC;
    SET search_path TO "Company workspace"`);
  await admin.query(fs.readFileSync(sql, 'utf8'));
  await admin.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "Company workspace" TO workspace_user');
  const restricted = { ...config, user: 'workspace_user' };
  await database.save(restricted);
  assert.match(await database.test(restricted), /Schema「Company workspace」已找到 Ioser 表/);
  await database.connect();
  const [project, runs] = await Promise.all([database.loadProject(), database.loadRuns()]);
  assert.deepEqual(project.cases, []);
  assert.deepEqual(runs, []);
  await database.saveProject({ ...project, nextCaseId: 2, cases: [{ id: 1, name: 'Company case', steps: 'Open', expected: 'Displayed' }] });
  assert.equal((await admin.query('SELECT name FROM "Company workspace".ioser_test_cases')).rows[0].name, 'Company case');
  assert.equal((await admin.query('SELECT count(*)::int AS count FROM public.ioser_test_cases')).rows[0].count, 0);
  assert.equal((await admin.query("SELECT has_schema_privilege('workspace_user', 'Company workspace', 'CREATE') AS allowed")).rows[0].allowed, false);
  console.log('PostgreSQL workspace checks passed');
} finally {
  try { if (database) await database.save(config); await admin?.end(); }
  finally { docker(['stop', container]); }
}
