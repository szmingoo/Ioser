import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { requireMac, xcrun } from './native';
import { bootSimulator, connectDevice, listDevices, validateSimulatorId } from './ios';
import { WdaClient } from './wda';

export class WdaManager {
  private children = new Map<string, ChildProcess>();
  private stopping = new WeakMap<ChildProcess, Promise<void>>();
  private starting = new Map<string, Promise<Awaited<ReturnType<typeof connectDevice>>>>();
  private allocating: Promise<void> = Promise.resolve();
  constructor(private dataPath: string, private projectPath: string) {}
  get busy() { return this.starting.size > 0; }
  start(id: string, allowBoot: boolean) {
    validateSimulatorId(id); requireMac();
    const key = id.toLowerCase();
    const pending = this.starting.get(key);
    if (pending) return pending;
    const promise = this.launch(id, allowBoot).finally(() => this.starting.delete(key));
    this.starting.set(key, promise);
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
  private async launch(id: string, allowBoot: boolean) {
    const key = id.toLowerCase();
    const existing = this.children.get(key);
    if (existing) {
      if (!this.stopping.has(existing)) {
        const devices = await listDevices(this.dataPath);
        if (this.children.get(key) === existing && !this.stopping.has(existing) &&
            devices.some(device => device.id.toLowerCase() === key && device.state === 'device')) return devices;
      }
      await this.stopChild(existing);
    }
    await bootSimulator(id, allowBoot);
    const port = await this.reservePort(id), baseUrl = `http://127.0.0.1:${port}`;
    const directory = path.join(this.dataPath, 'wda', id);
    fs.mkdirSync(directory, { recursive: true });
    let tail = '', exited = false;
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
    const output = fs.createWriteStream(path.join(directory, 'xcodebuild.log'), { flags: 'a' });
    const child = spawn('/usr/bin/xcodebuild', [
      'test', '-project', path.join(sourceCopy, 'WebDriverAgent.xcodeproj'),
      '-scheme', 'WebDriverAgentRunner', '-destination', `platform=iOS Simulator,id=${id}`,
      '-derivedDataPath', path.join(directory, 'DerivedData'), 'CODE_SIGNING_ALLOWED=NO',
      // Xcode 15 embeds the Simulator XCTest frameworks itself, just like Xcode 16.
      'WDA_XCTEST_EXCLUDED_1500=$(WDA_XCTEST_EXCLUDED_1600)',
    ], {
      cwd: sourceCopy, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, USE_PORT: String(port), USE_IP: '127.0.0.1', MJPEG_SERVER_PORT: String(port + 1) },
    });
    this.children.set(key, child);
    output.once('error', error => { tail += `\n无法写入 WDA 日志：${error.message}`; exited = true; void this.stopChild(child).catch(() => undefined); });
    const append = (chunk: Buffer) => { output.write(chunk); tail = (tail + chunk.toString()).slice(-5000); };
    child.stdout?.on('data', append); child.stderr?.on('data', append);
    child.once('error', error => { tail += error.message; exited = true; });
    const forgetChild = () => { exited = true; if (this.children.get(key) === child) this.children.delete(key); };
    child.once('exit', forgetChild);
    child.once('close', () => { forgetChild(); output.end(); });
    try {
      const deadline = Date.now() + 240000;
      while (Date.now() < deadline) {
        if (exited) throw new Error(`WDA 启动失败：${tail.slice(-2200)}`);
        try {
          await new WdaClient(baseUrl, undefined, 1000).request('/status');
          await xcrun(['simctl', 'spawn', id, 'launchctl', 'setenv', 'IOSER_WDA_URL', baseUrl]);
          return await connectDevice(this.dataPath, baseUrl, id);
        } catch (error) { if (Date.now() >= deadline) throw error; }
        await delay(1000);
      }
      throw new Error('WDA 启动超过 240 秒。请检查数据目录 wda 下的 xcodebuild.log、Xcode 及 iOS Runtime。');
    } catch (error) { await this.stopChild(child).catch(() => undefined); throw error; }
  }
  private stopChild(child: ChildProcess) {
    const pending = this.stopping.get(child);
    if (pending) return pending;
    const stopped = this.terminateChild(child).finally(() => this.stopping.delete(child));
    this.stopping.set(child, stopped);
    return stopped;
  }
  private async terminateChild(child: ChildProcess) {
    if (!await this.waitForChildExit(child, 'SIGTERM') && !await this.waitForChildExit(child, 'SIGKILL')) {
      throw new Error('旧的 WDA 进程仍未退出，请退出 Ioser 后重新打开并重试。');
    }
    // A descendant can still hold the inherited pipes after xcodebuild exits.
    child.stdout?.destroy();
    child.stderr?.destroy();
  }
  private async waitForChildExit(child: ChildProcess, signal: NodeJS.Signals) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return true;
    const exited = once(child, 'exit', { signal: AbortSignal.timeout(5000) }).then(() => true, () => false);
    // xcodebuild is spawned in its own process group for the selected simulator.
    try { process.kill(-child.pid, signal); }
    catch { try { child.kill(signal); } catch { /* A failed signal is handled by the exit timeout. */ } }
    return exited;
  }
  isStarting(id: string) { return this.starting.has(id.toLowerCase()); }
  async stop(id: string) {
    const child = this.children.get(id.toLowerCase());
    if (child) await this.stopChild(child);
  }
  stopAll() { for (const id of this.children.keys()) void this.stop(id).catch(() => undefined); }
}
