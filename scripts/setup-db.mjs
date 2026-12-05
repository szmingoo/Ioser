import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

export function ensureDatabaseEnvironment(file) {
  const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const current = existing.match(/^\s*APPAUTO_DB_PASSWORD\s*=([^\r\n]*)/m);
  if (current) { if (!current[1].trim()) throw new Error('APPAUTO_DB_PASSWORD 不能为空，请修正本地 .env。'); return; }
  fs.appendFileSync(file, `${existing && !existing.endsWith('\n') ? '\n' : ''}APPAUTO_DB_PASSWORD=${randomBytes(24).toString('hex')}\n`, { mode: 0o600 });
}
function docker(args, options = {}) {
  const result = spawnSync('docker', args, { encoding: 'utf8', windowsHide: true, shell: false, ...options });
  if (result.error) throw result.error;
  return result;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const directory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  ensureDatabaseEnvironment(path.join(directory, '.env'));
  const composeFile = path.join(directory, 'docker-compose.yml');
  const composed = docker(['compose', '--project-directory', directory, '-f', composeFile, 'config', '--format', 'json']);
  if (composed.status !== 0) throw new Error('无法读取 PostgreSQL Compose 配置。请检查 Docker 和本机 .env。');
  const config = JSON.parse(composed.stdout);
  const volume = config.volumes['appauto-postgres-data']?.name;
  if (volume !== 'appauto-postgres16-data') throw new Error('检测到旧 PostgreSQL 数据卷配置。请先迁移数据库，再使用 PostgreSQL 16 数据卷。');
  const existing = docker(['container', 'inspect', '--format', '{{.Config.Image}}', config.services.postgres.container_name]);
  if (existing.status === 0 && existing.stdout.trim() !== 'postgres:16-alpine') {
    throw new Error('现有 Code-scan PostgreSQL 容器使用旧镜像。请先迁移数据库，再部署 PostgreSQL 16。');
  }
  if (existing.status !== 0 && !/no such (?:container|object)/i.test(existing.stderr)) throw new Error('无法检查现有 PostgreSQL 容器。');
  const result = spawnSync('docker', ['compose', '--project-directory', directory, '-f', composeFile, 'up', '-d', '--wait'], { stdio: 'inherit', windowsHide: true, shell: false });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
  if (result.status === 0) console.log('Code-scan PostgreSQL 已就绪：数据库和用户名 appauto，镜像 postgres:16-alpine，数据卷 appauto-postgres16-data，端口默认 15432（可由 APPAUTO_DB_PORT 修改）；密码保存在本项目 .env。');
}
