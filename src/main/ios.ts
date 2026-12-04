import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { command, xcrun } from './native';
import { WdaClient, validateWdaAddress } from './wda';
import type { Device, DeviceLogBuffer, DeviceLogSnapshot } from '../shared/types';

type Connection = { id: string; wdaUrl: string };
export function validateWdaSimulatorInfo(info: { isSimulator?: boolean; simulatorUDID?: string }, deviceId: string) {
  if (info?.isSimulator !== true) throw new Error('此 WDA 不属于 iOS Simulator；本项目不支持真机。');
  if (info.simulatorUDID?.toLowerCase() !== deviceId.toLowerCase()) throw new Error('WDA 返回的 Simulator UDID 与所选设备不一致。请在对应设备上重新启动 Ioser 管理的 WDA。');
}
export function validateSimulatorId(id: string) {
  if (typeof id !== 'string' || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id)) throw new Error('Simulator UDID 无效。');
  return id;
}
function connections(dataPath: string): Connection[] {
  const file = path.join(dataPath, 'simulators.json');
  if (!fs.existsSync(file)) return [];
  const value = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(value)) throw new Error('模拟器连接配置格式错误。');
  return value.map(item => ({ id: validateSimulatorId(item.id), wdaUrl: validateWdaAddress(item.wdaUrl) }));
}
export function deviceWdaUrl(dataPath: string, deviceId: string) {
  const connection = connections(dataPath).find(item => item.id === validateSimulatorId(deviceId));
  if (!connection) throw new Error('请在模拟器配置中为此 Simulator 绑定 WDA 地址。');
  return connection.wdaUrl;
}
export function parseSimulators(value: any): Device[] {
  if (!value?.devices || typeof value.devices !== 'object') throw new Error('Xcode 未返回有效模拟器列表。');
  const models = new Map<string, string>();
  if (Array.isArray(value.devicetypes)) {
    for (const { identifier, name } of value.devicetypes.filter(Boolean)) {
      if (typeof identifier === 'string' && typeof name === 'string' && name.trim()) models.set(identifier, name.trim());
    }
  }
  return Object.entries(value.devices).flatMap(([runtime, devices]) => {
    if (!runtime.includes('.iOS-') || !Array.isArray(devices)) return [];
    return devices.filter(item => item.isAvailable && typeof item.udid === 'string').map(item => {
      const modelIdentifier = typeof item.deviceTypeIdentifier === 'string' ? item.deviceTypeIdentifier.match(/^com\.apple\.CoreSimulator\.SimDeviceType\.([\w-]+)$/)?.[1] : undefined;
      const model = models.get(item.deviceTypeIdentifier) || modelIdentifier?.replaceAll('-', ' ');
      const name = typeof item.name === 'string' ? item.name.trim() : '';
      const label = [name !== model && name, model && `Apple ${model}`, `iOS ${runtime.split('.iOS-')[1].replace(/-/g, '.')}`].filter(Boolean).join(' · ');
      return {
        id: validateSimulatorId(item.udid), label,
        state: item.state === 'Booted' ? 'unconfigured' : 'shutdown', simulatorState: String(item.state),
        ...(modelIdentifier && { modelIdentifier })
      };
    });
  });
}
export async function listSimulators(): Promise<Device[]> {
  return parseSimulators(JSON.parse(await xcrun(['simctl', 'list', '--json'])));
}
export async function listDevices(dataPath: string): Promise<Device[]> {
  const devices = await listSimulators();
  const saved = connections(dataPath);
  await Promise.all(devices.map(async device => {
    const connection = saved.find(item => item.id === device.id);
    if (!connection) return;
    device.wdaUrl = connection.wdaUrl;
    if (device.simulatorState !== 'Booted') return;
    try {
      const client = new WdaClient(connection.wdaUrl, undefined, 2500);
      await client.request('/status');
      const info = await client.request<{ isSimulator: boolean; simulatorUDID: string }>('/wda/device/info');
      validateWdaSimulatorInfo(info, device.id);
      device.state = 'device';
    } catch { device.state = 'offline'; }
  }));
  return devices;
}
export async function connectDevice(dataPath: string, address: string, deviceId: string, managed = false) {
  validateSimulatorId(deviceId);
  const wdaUrl = validateWdaAddress(address);
  const devices = await listSimulators();
  if (!devices.some(item => item.id === deviceId && item.simulatorState === 'Booted')) throw new Error('请先启动所选 Simulator。');
  const client = new WdaClient(wdaUrl, undefined, 5000);
  await client.request('/status');
  const info = await client.request<{ isSimulator: boolean; simulatorUDID: string }>('/wda/device/info');
  validateWdaSimulatorInfo(info, deviceId);
  // Managed addresses come from Ioser's port reservation for this UDID.
  // Keep the legacy launchd check for a manually supplied, previously unbound URL.
  if (!managed && !connections(dataPath).some(item => item.id === deviceId && item.wdaUrl === wdaUrl)) {
    const identity = await xcrun(['simctl', 'getenv', deviceId, 'IOSER_WDA_URL']);
    if (identity.trim() !== wdaUrl) throw new Error('WDA 归属未验证。请在所选模拟器卡片上点击“启动 WDA”。');
  }
  const saved = connections(dataPath);
  if (saved.some(item => item.id !== deviceId && item.wdaUrl === wdaUrl)) throw new Error('此 WDA 地址已绑定其他 Simulator。每台模拟器需要独立端口。');
  fs.mkdirSync(dataPath, { recursive: true });
  const file = path.join(dataPath, 'simulators.json');
  fs.writeFileSync(file + '.tmp', JSON.stringify([...saved.filter(item => item.id !== deviceId), { id: deviceId, wdaUrl }]));
  fs.renameSync(file + '.tmp', file);
  return listDevices(dataPath);
}
export async function bootSimulator(deviceId: string) {
  validateSimulatorId(deviceId);
  await xcrun(['simctl', 'bootstatus', deviceId, '-b'], 600000);
}
export async function showSimulator(deviceId: string) {
  const developerDir = (await command('/usr/bin/xcode-select', ['-p'])).trim();
  await command('/usr/bin/open', ['-a', path.join(developerDir, 'Applications', 'Simulator.app'), '--args', '-CurrentDeviceUDID', validateSimulatorId(deviceId)]);
}
export async function shutdownSimulator(deviceId: string) {
  validateSimulatorId(deviceId);
  try { await xcrun(['simctl', 'shutdown', deviceId], 60000); }
  catch (error) {
    const devices = await listSimulators().catch(() => []);
    const device = devices.find(item => item.id.toLowerCase() === deviceId.toLowerCase());
    if (device?.simulatorState !== 'Shutdown' && device?.simulatorState !== 'Shutting Down') throw error;
  }
  const deadline = Date.now() + 60000;
  do {
    const device = (await listSimulators()).find(item => item.id.toLowerCase() === deviceId.toLowerCase());
    if (device?.simulatorState === 'Shutdown') return;
    await delay(500);
  } while (Date.now() < deadline);
  throw new Error('模拟器在 60 秒内未完成关机，请查看当前设备状态。');
}
export async function screenshot(_dataPath: string, deviceId: string) {
  validateSimulatorId(deviceId);
  // Native screenshots work even before WDA is configured.
  const directory = fs.mkdtempSync(path.join((await import('node:os')).tmpdir(), 'ioser-screen-'));
  try {
    const file = path.join(directory, 'screen.png');
    await xcrun(['simctl', 'io', deviceId, 'screenshot', file]);
    return fs.readFileSync(file);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}
export async function readDeviceLogs(_dataPath: string, deviceId: string, buffer: DeviceLogBuffer): Promise<DeviceLogSnapshot> {
  validateSimulatorId(deviceId);
  if (!['recent', 'crash'].includes(buffer)) throw new Error('日志类型无效。');
  const args = ['simctl', 'spawn', deviceId, 'log', 'show', '--style', 'compact', '--last', '2m'];
  if (buffer === 'crash') args.push('--predicate', 'messageType == fault OR process == "ReportCrash"');
  const output = await xcrun(args, 12000);
  const lines = output.split('\n');
  return { deviceId, buffer, text: lines.slice(-1000).join('\n').slice(-500000), capturedAt: new Date().toISOString(), truncated: lines.length > 1000 || output.length > 500000 };
}
