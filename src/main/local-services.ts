import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { safeStorage } from 'electron';
import type { LocalService } from '../shared/types';

const exec = promisify(execFile);
const postgresImage = 'postgres:16-alpine';
const postgresInitMount = '/docker-entrypoint-initdb.d/001-ioser.sql';
const services = {
  postgres: { title: 'PostgreSQL', project: 'ioser', compose: 'docker-compose.yml', containerPort: 5432, port: 15432, volume: 'ioser-postgres16-data', destination: '/var/lib/postgresql/data', variable: 'IOSER_DB_PASSWORD' },
  mobsf: { title: 'MobSF', project: 'ioser-security', compose: 'docker-compose.mobsf.yml', containerPort: 8000, port: 18001, volume: 'ioser-security_ioser-mobsf-data', destination: '/home/mobsf/.MobSF', variable: 'IOSER_MOBSF_API_KEY' },
  zap: { title: 'ZAP', project: 'ioser-zap', compose: 'docker-compose.zap.yml', containerPort: 18082, port: 18082, volume: 'ioser-zap_ioser-zap-data', destination: '/home/zap/.ZAP', variable: 'IOSER_ZAP_API_KEY' },
  minio: { title: 'MinIO', project: 'ioser-storage', compose: 'docker-compose.minio.yml', containerPort: 9000, port: 19093, volume: 'ioser-minio-data', destination: '/data', variable: 'IOSER_MINIO_SECRET' }
} as const;

export const localServiceHost = '127.0.0.1';
export const localServiceUrl = (service: 'mobsf' | 'zap' | 'minio') => `http://${localServiceHost}:${services[service].port}`;

type Binding = { HostIp: string; HostPort: string };
type Container = {
  Id: string;
  Config: { Image: string; Labels: Record<string, string> | null; Env: string[] | null; Cmd: string[] | null };
  HostConfig: { PortBindings: Record<string, Binding[]> | null };
  Mounts: { Type: string; Name?: string; Source?: string; Destination: string }[];
  State: { Running: boolean; Health?: { Status: string } };
};
type Provision = { secret: string; volume: string; requiresVolume?: true };
const varValue = (list: string[] | null, name: string) => list?.find(value => value.startsWith(`${name}=`))?.slice(name.length + 1);
const noSuch = (error: unknown, resource: string) => new RegExp(`\\bno such ${resource}\\b`, 'i').test((error as { stderr?: string })?.stderr || '');

function failedPostgresInitMount(container: Container, error: unknown) {
  const stderr = ((error as { stderr?: string })?.stderr || '').replaceAll('\\', '/');
  if (!/error mounting|error while creating mount source path|invalid mount config|bind source path does not exist|failed to fulfill? mount request/i.test(stderr)) return false;
  if (!/does not exist|no such file|not a directory|is a directory|file exists/i.test(stderr)) return false;
  const bind = container.Mounts.find(mount => mount.Type === 'bind' && mount.Destination === postgresInitMount);
  if (!bind) return false;
  if (stderr.includes(postgresInitMount)) return true;
  const source = bind.Source?.replaceAll('\\', '/');
  if (!source?.endsWith('/init.sql')) return false;
  if (stderr.includes(source)) return true;

  // Docker Desktop can show the host path in inspect and the VM path in the daemon error.
  const hostError = stderr.replace(/(?:\/run\/desktop\/mnt\/host|\/host_mnt|\/mnt\/host)(?=\/)/g, '');
  if (/^[a-z]:\//i.test(source)) return hostError.toLowerCase().includes('/' + source.replace(':', '').toLowerCase());
  return hostError.includes(source);
}

async function localDocker() {
  const environment = { ...process.env };
  // Compose uses the supplied project and credentials even when the app was launched from another repo.
  for (const key of Object.keys(environment)) if (/^COMPOSE_/i.test(key)) delete environment[key];
  environment.COMPOSE_DISABLE_ENV_FILE = '1';
  const options = { windowsHide: true, maxBuffer: 1024 * 1024, timeout: 20000, env: environment };
  const fallbacks = process.platform === 'darwin' ? [
    path.join(homedir(), '.docker', 'bin', 'docker'),
    '/usr/local/bin/docker',
    '/Applications/Docker.app/Contents/Resources/bin/docker'
  ] : [];
  let binary = 'docker';
  const invoke = async (args: string[], extra?: Partial<typeof options>) => (await exec(binary, args, { ...options, ...extra })).stdout.trim();
  let found = false;
  for (const candidate of ['docker', ...fallbacks]) {
    binary = candidate;
    try { await invoke(['--version']); found = true; break; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('无法运行 Docker 命令，请检查 Docker Desktop 安装。'); }
  }
  if (!found) throw new Error('未找到 Docker。请安装并启动 Docker Desktop 后重试。');

  let host = environment.DOCKER_CONTEXT ? undefined : environment.DOCKER_HOST;
  try { host ||= await invoke(['context', 'inspect', '--format', '{{(index .Endpoints "docker").Host}}']); }
  catch { throw new Error('无法读取 Docker 连接设置，请在 Docker Desktop 中选择本机 Linux 容器后重试。'); }
  if (!/^(?:npipe:\/\/\/\/\.\/pipe\/[^\s]+|unix:\/\/\/[^\s]+)$/i.test(host)) throw new Error('当前 Docker 连接指向远程服务。请选择本机 Docker Desktop 的 Linux 容器后重试。');
  for (const key of Object.keys(environment)) if (/^DOCKER_(?:CONTEXT|HOST|TLS|TLS_VERIFY|CERT_PATH)$/i.test(key)) delete environment[key];
  const endpoint = host;
  const docker = (args: string[], extra?: { variables: Record<string, string>; timeout: number }) => invoke(['--host', endpoint, ...args], extra && { env: { ...environment, ...extra.variables }, timeout: extra.timeout });

  let os: string;
  try { os = await docker(['version', '--format', '{{.Server.Os}}']); }
  catch { throw new Error('Docker 已安装，但引擎未运行或当前用户无法访问。请打开 Docker Desktop，等引擎启动后重试。'); }
  if (os !== 'linux') throw new Error('本机 Docker 需要使用 Linux 容器。');
  try { await docker(['compose', 'version']); }
  catch { throw new Error('Docker Compose 不可用。请修复或升级 Docker Desktop 后重试。'); }
  return docker;
}

async function provisionedSecret(file: string): Promise<Provision | undefined> {
  try {
    const { result } = await safeStorage.decryptStringAsync(await fs.readFile(file));
    const provision = JSON.parse(result);
    if (typeof provision?.secret !== 'string' || !provision.secret || typeof provision.volume !== 'string' || !/^[a-z\d][\w.-]*$/i.test(provision.volume)) throw new Error('无效的本机服务凭据。');
    return provision;
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw new Error('无法读取此前部署的本机凭据。请检查当前用户和系统凭据加密状态。');
  }
}

async function remember(file: string, provision: Provision) {
  const encrypted = await safeStorage.encryptStringAsync(JSON.stringify(provision));
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    await fs.writeFile(temporary, encrypted, { mode: 0o600 });
    await fs.rename(temporary, file);
  } finally { await fs.rm(temporary, { force: true }); }
}

export async function deployLocalService(service: LocalService, options: {
  resources: string;
  directory: string;
  sqlPath?: string;
  savedSecret?: string;
  probe: (secret: string) => Promise<unknown>;
}) {
  const spec = services[service];
  const docker = await localDocker();
  if (!await safeStorage.isAsyncEncryptionAvailable()) throw new Error('系统凭据加密不可用，无法保存本机服务连接信息。');
  const dockerName = `ioser-${service}`;
  const inspect = async (): Promise<Container | undefined> => {
    try { return JSON.parse(await docker(['inspect', '--type', 'container', '--format', '{{json .}}', dockerName])); }
    catch (error) {
      if (noSuch(error, 'container') || noSuch(error, 'object')) return;
      throw new Error(`无法读取 Docker 容器 ${dockerName} 的状态。请检查 Docker Desktop 后重试。`);
    }
  };
  const volumeExists = async (name: string) => {
    try { await docker(['inspect', '--type', 'volume', name]); return true; }
    catch (error) {
      if (noSuch(error, 'volume')) return false;
      throw new Error(`无法读取 ${spec.title} 的 Docker 数据卷，请检查 Docker Desktop 后重试。`);
    }
  };
  const commandError = (error: unknown) => {
    const { stderr = '', killed } = error as { stderr?: string; killed?: boolean };
    if (/port is already allocated|address already in use|ports are not available/i.test(stderr)) return new Error(`本机端口 ${spec.port} 已被占用。请释放端口后重试，或手动填写可用的服务地址。`);
    if (/pull access denied|failed to (?:pull|resolve|fetch)|toomanyrequests|registry|manifest unknown/i.test(stderr)) return new Error(`无法拉取 ${spec.title} 镜像。请检查 Docker 的网络、镜像源或代理设置后重试。`);
    if (killed) return new Error(`${spec.title} 部署超时。请在 Docker Desktop 中查看镜像下载或容器启动状态后重试。`);
    return new Error(`Docker 无法启动 ${spec.title}。请在 Docker Desktop 中查看 ${dockerName} 的状态和日志。`);
  };

  const file = path.join(options.directory, `${service}.credentials`);
  await fs.mkdir(options.directory, { recursive: true });
  const stageCompose = async () => {
    const composeDirectory = service === 'postgres' ? path.join(options.directory, 'postgres') : options.directory;
    await fs.mkdir(composeDirectory, { recursive: true });
    const compose = path.join(composeDirectory, spec.compose);
    await fs.copyFile(path.join(options.resources, spec.compose), compose);
    if (service === 'postgres') {
      if (!options.sqlPath) throw new Error('缺少 PostgreSQL 初始化 SQL，无法部署本机数据库。');
      const directory = path.join(composeDirectory, 'database');
      await fs.mkdir(directory, { recursive: true });
      try { await fs.copyFile(options.sqlPath, path.join(directory, 'init.sql')); }
      catch { throw new Error('无法保存 PostgreSQL 初始化 SQL，请检查部署目录和 init.sql 文件。'); }
    }
    return compose;
  };
  const composeUp = async (compose: string, provision: Provision, recreate = false) => {
    const variables: Record<string, string> = { [spec.variable]: provision.secret };
    if (service === 'postgres') {
      variables.IOSER_DB_PORT = String(spec.port);
      variables.IOSER_DB_VOLUME_EXTERNAL = String(provision.requiresVolume === true);
    }
    const mode = recreate ? '--force-recreate' : '--no-recreate';
    try {
      await docker(['compose', '--project-name', spec.project, '-f', compose, 'up', '-d', '--no-deps', mode, service], { variables, timeout: 20 * 60 * 1000 });
    } catch (error) { throw commandError(error); }
  };

  let container = await inspect();
  const previous = await provisionedSecret(file).catch(error => { if (!container) throw error; });
  let expected: Provision | undefined;
  if (!container) {
    const volume = spec.volume;
    const hasVolume = await volumeExists(volume);
    if (previous && previous.volume !== volume) throw new Error(`${spec.title} 此前使用了其他数据卷。请先迁移数据库到 PostgreSQL 16 数据卷，再部署环境。`);
    if (previous?.requiresVolume && !hasVolume) throw new Error('PostgreSQL 原有数据卷不存在，请在 Docker Desktop 中检查数据卷。');
    const secret = previous?.secret || (hasVolume ? options.savedSecret : randomBytes(32).toString('hex'));
    if (!secret) throw new Error(`发现 ${spec.title} 的数据卷，但缺少原有连接凭据。请填写并保存原凭据后重试。`);
    expected = { ...previous, secret, volume };
    const compose = await stageCompose();
    await remember(file, expected);
    await composeUp(compose, expected);
    container = await inspect();
    if (!container) throw new Error(`Docker 未创建 ${dockerName}，请在 Docker Desktop 中检查部署状态。`);
  }

  const labels = container.Config.Labels;
  if (service === 'postgres' && labels?.['com.docker.compose.project'] === spec.project && labels?.['com.docker.compose.service'] === 'postgres' && container.Config.Image !== postgresImage) {
    throw new Error('现有 Ioser PostgreSQL 容器使用旧镜像。请先迁移数据库到 PostgreSQL 16，再部署环境。');
  }
  const volume = container.Mounts.find(mount => mount.Type === 'volume' && mount.Destination === spec.destination)?.Name;
  const bindings = Object.values(container.HostConfig.PortBindings || {}).flat();
  const binding = container.HostConfig.PortBindings?.[`${spec.containerPort}/tcp`]?.[0];
  if (labels?.['com.docker.compose.project'] !== spec.project || labels?.['com.docker.compose.service'] !== service || volume !== spec.volume ||
    bindings.length !== 1 || binding?.HostIp !== localServiceHost || binding.HostPort !== String(spec.port)) {
    throw new Error(`Docker 已有同名容器 ${dockerName}，但它的项目、端口或数据卷与 Ioser 配置不同。请手动配置连接。`);
  }
  if (service === 'postgres' && (varValue(container.Config.Env, 'POSTGRES_DB') !== 'ioser' || varValue(container.Config.Env, 'POSTGRES_USER') !== 'ioser')) {
    throw new Error('已有 PostgreSQL 容器使用其他数据库名称或用户名，请手动配置连接。');
  }
  if (service === 'minio' && varValue(container.Config.Env, 'MINIO_ROOT_USER') !== 'ioser') throw new Error('现有 MinIO 容器使用其他用户名，请手动配置连接。');
  const containerSecret = service === 'zap' ? varValue(container.Config.Cmd, 'api.key') : varValue(container.Config.Env, service === 'postgres' ? 'POSTGRES_PASSWORD' : service === 'minio' ? 'MINIO_ROOT_PASSWORD' : 'MOBSF_API_KEY');
  // ZAP's version endpoint may allow requests without authentication. Use the
  // verified container's configured key before any previously saved candidate.
  const secrets = [...new Set([containerSecret, expected?.secret, previous?.volume === volume ? previous.secret : undefined, options.savedSecret].filter((value): value is string => Boolean(value)))];
  if (service === 'zap' && !containerSecret) throw new Error('无法从本机 ZAP 容器确认其 API Key，请手动配置连接。');
  if (!secrets.length) throw new Error(`无法从 ${dockerName} 读取连接凭据，请手动配置连接。`);
  let requiresVolume = previous?.volume === volume && previous.requiresVolume === true;
  if (!container.State.Running) {
    try { await docker(['start', container.Id]); }
    catch (error) {
      if (service !== 'postgres' || !failedPostgresInitMount(container, error)) throw commandError(error);
      if (container.Config.Image !== postgresImage || container.Mounts.length !== 2 || !options.sqlPath) {
        throw new Error('PostgreSQL 初始化 SQL 挂载已失效。请恢复原挂载文件后重试。');
      }
      if (!await volumeExists(volume)) throw new Error('PostgreSQL 原有数据卷不存在，请在 Docker Desktop 中检查数据卷。');
      if (await docker(['ps', '--quiet', '--filter', `volume=${volume}`])) {
        throw new Error('PostgreSQL 数据卷正在被其他容器使用，请检查 Docker Desktop 后重试。');
      }
      const compose = await stageCompose();
      const recovery = { secret: previous?.volume === volume ? previous.secret : secrets[0], volume, requiresVolume: true as const };
      await remember(file, recovery);
      const current = await inspect();
      if (!current || current.Id !== container.Id || current.State.Running) {
        throw new Error('PostgreSQL 容器状态已变化，请重新点击部署环境。');
      }
      await composeUp(compose, recovery, true);
      requiresVolume = true;
    }
  }

  const deadline = Date.now() + 150000;
  while (Date.now() < deadline) {
    const current = await inspect();
    if (!current?.State.Running) throw new Error(`${spec.title} 容器已停止，请在 Docker Desktop 中查看 ${dockerName} 的日志。`);
    // Older Ioser ZAP containers used the image's default health-check port.
    // A successful probe on the mapped port lets those containers stay in place.
    const legacyZapHealth = service === 'zap' && varValue(current.Config.Env, 'ZAP_PORT') !== String(spec.containerPort);
    if (legacyZapHealth || !current.State.Health || current.State.Health.Status === 'healthy') {
      for (const secret of secrets) {
        try { await options.probe(secret); } catch { continue; }
        await remember(file, { secret, volume, ...(requiresVolume ? { requiresVolume: true } : {}) });
        return secret;
      }
    }
    await delay(2000);
  }
  throw new Error(`${spec.title} 未能在规定时间内通过连接验证。请检查 Docker Desktop 中的容器状态、日志和原有连接凭据。`);
}
