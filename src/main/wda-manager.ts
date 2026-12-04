import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { command, requireMac, xcrun } from './native';
import { connectDevice, listDevices, validateSimulatorId } from './ios';
import { WdaClient } from './wda';

function lastBuildMessage(file: string, attemptStart: number) {
  const fd = fs.openSync(file, 'r');
  try {
    const end = fs.fstatSync(fd).size;
    const start = Math.min(end, Math.max(attemptStart, end - 8192));
    const buffer = Buffer.alloc(end - start);
    const read = fs.readSync(fd, buffer, 0, buffer.length, start);
    const lines = buffer.toString('utf8', 0, read).trim().split(/\r?\n/);
    return (lines.find(line => /\berror:/i.test(line)) || lines.at(-1))?.slice(0, 1200);
  } finally { fs.closeSync(fd); }
}

export class WdaManager {
  private children = new Map<string, ReturnType<typeof spawn>>();
  private stopping = new Map<string, Promise<void>>();
  private starting = new Map<string, { controller: AbortController; promise: ReturnType<typeof connectDevice> }>();
  private closing = new AbortController();
  private allocating: Promise<void> = Promise.resolve();
  constructor(private dataPath: string, private projectPath: string) {}
  get busy() { return this.starting.size > 0; }
  start(id: string) {
    validateSimulatorId(id); requireMac();
    this.closing.signal.throwIfAborted();
    const key = id.toLowerCase();
    const pending = this.starting.get(key);
    if (pending) return pending.promise;
    const controller = new AbortController();
    const promise = this.launch(id, AbortSignal.any([controller.signal, this.closing.signal])).finally(() => this.starting.delete(key));
    this.starting.set(key, { controller, promise });
    return promise;
  }
  private async reservePort(id: string) {
    const previous = this.allocating; let release!: () => void;
    this.allocating = new Promise<void>(resolve => { release = resolve; });
    await previous;
    try {
      const portFile = path.join(this.dataPath, 'wda-ports.json');
      const reserved: Record<string, number> = fs.existsSync(portFile) ? JSON.parse(fs.readFileSync(portFile, 'utf8')) : {};
      const saved = fs.existsSync(path.join(this.dataPath, 'simulators.json')) ? JSON.parse(fs.readFileSync(path.join(this.dataPath, 'simulators.json'), 'utf8')) : [];
      const used = new Set<number>([...saved.filter((item: any) => item.id !== id).map((item: any) => Number(new URL(item.wdaUrl).port)), ...Object.entries(reserved).filter(([key]) => key !== id).map(([, value]) => value)].flatMap(value => [value, value + 1]));
      let port = reserved[id] || 8100;
      const available = (port: number) => new Promise<boolean>(resolve => {
        const server = net.createServer();
        server.once('error', () => resolve(false));
        server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
      });
      while (used.has(port) || used.has(port + 1) || !await available(port) || !await available(port + 1)) {
        port += 2; if (port > 65000) throw new Error('没有可用的 WDA 端口。');
      }
      reserved[id] = port;
      fs.mkdirSync(this.dataPath, { recursive: true }); fs.writeFileSync(portFile, JSON.stringify(reserved));
      return port;
    } finally { release(); }
  }
  private async launch(id: string, signal: AbortSignal) {
    await xcrun(['simctl', 'bootstatus', id], 600000, signal);
    const devices = await listDevices(this.dataPath);
    if (devices.some(device => device.id.toLowerCase() === id.toLowerCase() && device.state === 'device')) return devices;
    // A previous Ioser may have exited between reserving a port and saving the connection.
    const portFile = path.join(this.dataPath, 'wda-ports.json');
    const lastPort = fs.existsSync(portFile) && JSON.parse(fs.readFileSync(portFile, 'utf8'))[id];
    if (Number.isInteger(lastPort) && lastPort > 0 && lastPort < 65536) {
      const address = `http://127.0.0.1:${lastPort}`;
      try {
        await new WdaClient(address, signal, 1500).request('/status');
        return await connectDevice(this.dataPath, address, id, true);
      } catch { /* Only reuse a server whose simulator identity can be verified. */ }
    }
    signal.throwIfAborted();
    await this.stopBuild(id);
    const port = await this.reservePort(id), baseUrl = `http://127.0.0.1:${port}`;
    signal.throwIfAborted();
    const directory = path.join(this.dataPath, 'wda', id);
    fs.mkdirSync(directory, { recursive: true });
    let exitReason = '';
    const version = JSON.parse(fs.readFileSync(path.join(path.dirname(this.projectPath), 'package.json'), 'utf8')).version;
    if (typeof version !== 'string' || !/^[\w.-]+$/.test(version)) throw new Error('WDA 版本格式无效。');
    const sourceCopy = path.join(directory, `source-${version}-ioser2-${process.arch}`);
    if (!fs.existsSync(path.join(sourceCopy, 'WebDriverAgent.xcodeproj'))) fs.cpSync(path.dirname(this.projectPath), sourceCopy, { recursive: true, filter: source => !['node_modules', 'build', 'lib'].includes(path.basename(source)) });
    // The stock WDA vendor UUID is not a Simulator UDID. Return the runtime's
    // actual identity so stale port bindings cannot target another Simulator.
    const infoFile = path.join(sourceCopy, 'WebDriverAgentLib', 'Commands', 'FBCustomCommands.m');
    const infoSource = fs.readFileSync(infoFile, 'utf8');
    if (!infoSource.includes('@"simulatorUDID"')) {
      const anchor = '@"isSimulator": @(YES),';
      if (!infoSource.includes(anchor)) throw new Error('当前 WDA 源码不支持模拟器身份适配，请检查内置 WDA 版本。');
      fs.writeFileSync(infoFile, infoSource.replace(anchor, anchor + '\n    @"simulatorUDID": NSProcessInfo.processInfo.environment[@"SIMULATOR_UDID"] ?: @"unknown",'));
    }
    const logFile = path.join(directory, 'xcodebuild.log');
    const logFd = fs.openSync(logFile, 'a');
    let child: ReturnType<typeof spawn>, attemptStart: number;
    try {
      fs.writeSync(logFd, `\n[Ioser] ${new Date().toISOString()} 启动 WDA · ${id} · ${baseUrl}\n`);
      attemptStart = fs.fstatSync(logFd).size;
      child = spawn('/usr/bin/xcodebuild', [
        'test', '-project', path.join(sourceCopy, 'WebDriverAgent.xcodeproj'),
        '-scheme', 'WebDriverAgentRunner', '-destination', `platform=iOS Simulator,id=${id}`, '-parallel-testing-enabled', 'NO',
        '-derivedDataPath', path.join(directory, 'DerivedData'), 'CODE_SIGNING_ALLOWED=NO',
        // Xcode 15 embeds the Simulator XCTest frameworks itself, just like Xcode 16.
        'WDA_XCTEST_EXCLUDED_1500=$(WDA_XCTEST_EXCLUDED_1600)',
      ], {
        cwd: sourceCopy, detached: true, stdio: ['ignore', logFd, logFd], env: { ...process.env, USE_PORT: String(port), USE_IP: '127.0.0.1', MJPEG_SERVER_PORT: String(port + 1) },
      });
    } finally { fs.closeSync(logFd); }
    this.children.set(id, child);
    child.once('error', error => { exitReason = error.message; });
    const forgetChild = () => { if (this.children.get(id) === child) this.children.delete(id); };
    child.once('exit', (code, signal) => {
      exitReason ||= `xcodebuild 退出（${signal || code}）`;
      forgetChild();
    });
    child.once('close', forgetChild);
    try {
      const deadline = Date.now() + 240000;
      while (Date.now() < deadline) {
        signal.throwIfAborted();
        if (exitReason) throw new Error(exitReason);
        try { await new WdaClient(baseUrl, signal, 1500).request('/status'); }
        catch { await delay(1000, undefined, { signal }); continue; }
        return await connectDevice(this.dataPath, baseUrl, id, true);
      }
      throw new Error(`等待 ${baseUrl} 响应超过 240 秒`);
    } catch (error) {
      let detail: string | undefined;
      try { detail = lastBuildMessage(logFile, attemptStart); } catch { /* Preserve the startup error if the log is unavailable. */ }
      await this.stopBuild(id).catch(() => undefined);
      throw new Error([error instanceof Error ? error.message : String(error), detail, logFile].filter(Boolean).join('\n'));
    }
  }
  isStarting(id: string) { return this.starting.has(id.toLowerCase()); }
  private async findBuildPids(id: string) {
    const directory = path.join(this.dataPath, 'wda', id);
    const listing = await command('/bin/ps', ['-x', '-U', String(process.getuid!()), '-ww', '-o', 'pid=,pgid=,stat=,ucomm=,command=']);
    const child = this.children.get(id);
    return listing.split('\n').flatMap(line => {
      const row = line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.+)$/);
      if (!row || row[1] !== row[2] || row[3].includes('Z')) return [];
      const pid = Number(row[1]);
      if (child?.pid === pid && child.exitCode === null && child.signalCode === null) return [pid];
      const args = row[5] + ' ';
      // Only Ioser's detached xcodebuild for this workspace and UDID, including older versions.
      return row[4] === 'xcodebuild' && /^(?:\/.*?\/)?xcodebuild test /.test(args) &&
        args.includes(` -project ${directory}${path.sep}source-`) && args.includes('WebDriverAgent.xcodeproj -scheme WebDriverAgentRunner ') &&
        args.includes(` -destination platform=iOS Simulator,id=${id} `) && args.includes(` -derivedDataPath ${path.join(directory, 'DerivedData')} `)
        ? [pid] : [];
    });
  }
  private async terminateBuilds(id: string) {
    let builds = await this.findBuildPids(id);
    for (const signal of ['SIGINT', 'SIGKILL'] as const) {
      if (!builds.length) return;
      if (signal === 'SIGKILL') {
        // An unresponsive XCTest session may only release the build when its runner exits.
        await xcrun(['simctl', 'terminate', id, 'com.facebook.WebDriverAgentRunner.xctrunner'], 5000).catch(() => undefined);
        builds = await this.findBuildPids(id);
      }
      for (const pid of builds) {
        try { process.kill(-pid, signal); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
      }
      const deadline = Date.now() + 5000;
      do {
        await delay(250);
        builds = await this.findBuildPids(id);
      } while (builds.length && Date.now() < deadline);
    }
    if (builds.length) throw new Error(`此模拟器的 xcodebuild 进程仍在运行（PID ${builds.join(', ')}）。请查看活动监视器和 ${path.join(this.dataPath, 'wda', id, 'xcodebuild.log')}。`);
  }
  private stopBuild(id: string) {
    const key = validateSimulatorId(id).toLowerCase();
    const pending = this.stopping.get(key);
    if (pending) return pending;
    const stopped = this.terminateBuilds(id).finally(() => this.stopping.delete(key));
    this.stopping.set(key, stopped);
    return stopped;
  }
  async stop(id: string) {
    const pending = this.starting.get(id.toLowerCase());
    if (pending) {
      pending.controller.abort();
      await pending.promise.catch(() => undefined);
    }
    await this.stopBuild(id);
  }
  async close() {
    this.closing.abort();
    await Promise.allSettled([...this.children.keys()].map(id => this.stopBuild(id)).concat([...this.stopping.values()]));
  }
}
