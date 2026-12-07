import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import { stringify } from 'yaml';
import { screenshot, validateWdaSimulatorInfo } from './ios';
import { WdaClient } from './wda';
import { validateRegressionInput, type RegressionAction } from './regression-yaml';
import type { RegressionFrame, RegressionInput } from '../shared/regression';

// WDA's /screenshot captures only the app view layer: it omits the system keyboard and
// does not render SecureField contents, so the preview diverges from the actual simulator
// while typing passwords. Use the native `simctl io screenshot` instead so the preview
// always matches what the user sees on the simulator screen.
export async function captureRegressionImage(deviceId: string) {
  const png = await screenshot('', deviceId);
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const preview = await sharp(png).resize(900, 900, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer();
  return { width, height, image: 'data:image/jpeg;base64,' + preview.toString('base64') };
}

export async function regressionClient(url: string, deviceId: string, signal?: AbortSignal) {
  const client = new WdaClient(url, signal);
  validateWdaSimulatorInfo(await client.request('/wda/device/info'), deviceId);
  return client;
}

export async function regressionScreen(client: WdaClient) {
  const size = await client.session<{ width: number; height: number }>('/window/size');
  if (!Number.isSafeInteger(size?.width) || !Number.isSafeInteger(size?.height) || size.width < 1 || size.height < 1) {
    throw new Error('WDA 未返回有效的屏幕尺寸。');
  }
  return size;
}

export async function playRegressionAction(client: WdaClient, action: RegressionAction, landscape: boolean, signal?: AbortSignal) {
  if (action.type === 'wait') return delay(action.ms, undefined, { signal });
  if (action.type === 'key' && action.key === 'home') {
    await client.request('/wda/homescreen', 'POST', {});
    return;
  }
  if (action.type === 'text' || action.type === 'key') {
    const value = action.type === 'text' ? action.value : action.key === 'delete' ? '\b' : '\n';
    const keys = [...value];
    await client.session('/wda/keys', 'POST', { value: keys }, Math.max(15000, keys.length * 40));
    return;
  }
  const size = await regressionScreen(client);
  if ((size.width > size.height) !== landscape) throw new Error('模拟器屏幕方向与录制时不同。请切换屏幕方向后重试。');
  const move = ([x, y]: [number, number], duration: number) => ({
    type: 'pointerMove', duration,
    x: Math.round(x * (size.width - 1)), y: Math.round(y * (size.height - 1))
  });
  const start = move(action.start, 0);
  const end = move(action.end, Math.max(100, action.duration));
  const moved = Math.hypot(end.x - start.x, end.y - start.y) >= 5;
  const actions: object[] = [start, { type: 'pointerDown', button: 0 }];
  if (moved) actions.push(end);
  else if (action.duration >= 550) actions.push({ type: 'pause', duration: action.duration });
  actions.push({ type: 'pointerUp', button: 0 });
  await client.session('/actions', 'POST', { actions: [{ type: 'pointer', id: 'finger', parameters: { pointerType: 'touch' }, actions }] });
}

export class RegressionRecorder {
  private client?: WdaClient;
  private landscape?: boolean;
  private actions: RegressionAction[] = [];
  private lastActionAt?: number;
  private busy = false;
  private capture?: Promise<RegressionFrame>;

  constructor(private url: string, private deviceId: string) {}

  async launch(bundleId: string) {
    this.client = await regressionClient(this.url, this.deviceId);
    await this.client.connect(bundleId);
    const { width, height } = await regressionScreen(this.client);
    this.landscape = width > height;
  }

  frame() {
    if (!this.capture) {
      this.capture = captureRegressionImage(this.deviceId)
        .then(preview => ({ ...preview, actions: this.actions.filter(action => action.type !== 'wait').length }))
        .finally(() => { this.capture = undefined; });
    }
    return this.capture;
  }

  async input(value: RegressionInput) {
    this.assertIdle();
    const action = validateRegressionInput(value);
    if (this.actions.length >= 3999) throw new Error('录制已达到脚本步数上限，请停止并保存。');
    const wait = this.lastActionAt === undefined ? 0 : Math.max(0, Math.min(60000, Date.now() - this.lastActionAt));
    this.busy = true;
    try {
      await playRegressionAction(this.client!, action, this.landscape!);
      if (wait >= 250) this.actions.push({ type: 'wait', ms: wait });
      this.actions.push(action);
      this.lastActionAt = Date.now();
    } finally { this.busy = false; }
  }

  yaml(name: string, bundleId: string) {
    this.assertIdle();
    if (!this.actions.length) throw new Error('请先在模拟器画面上录制至少一个操作。');
    return stringify({ ios: { format: 'ioser-wda-v1', bundleId, landscape: this.landscape }, tasks: [{ name, flow: this.actions }] });
  }

  assertIdle() { if (this.busy) throw new Error('请等待当前模拟器操作完成。'); }
  async close() { await this.client?.destroy(); }
}
