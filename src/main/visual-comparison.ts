import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import type { Device, ModelConfig, Run, TestCase, VisualComparison as Record, VisualImage } from '../shared/types';
import { redact } from './domain';
import { figmaFrame, figmaPng } from './figma';
import { atomicWrite } from './atomic-write';
import type { UiSnapshot } from './ios-ui';
import { comparePixels, compareViews, compareWithModel, fetchDesignInfo, mergeReport } from './visual-analysis';
import { renderVisualReport } from './visual-report';

const activeStatuses = new Set<Record['status']>(['design', 'running', 'comparing']);
const imageNames: VisualImage[] = ['design', 'screenshot', 'difference', 'heatmap'];
const white = { r: 255, g: 255, b: 255 };
const imageOptions = { limitInputPixels: 32 * 1024 * 1024 };

export async function imageDifference(design: Buffer, screenshot: Buffer) {
  const [reference, actual] = await Promise.all([sharp(design, imageOptions).metadata(), sharp(screenshot, imageOptions).metadata()]);
  if (reference.format !== 'png' || actual.format !== 'png' || !reference.width || !reference.height || !actual.width || !actual.height) {
    throw new Error('画板或设备截图不是有效 PNG。');
  }
  const scale = Math.min(1, 1280 / Math.max(actual.width, actual.height));
  const width = Math.max(1, Math.round(actual.width * scale));
  const height = Math.max(1, Math.round(actual.height * scale));
  const normalize = (image: Buffer) => sharp(image, imageOptions).flatten({ background: white }).toColourspace('srgb')
    .resize(width, height, { fit: 'contain', background: white }).removeAlpha().raw().toBuffer();
  const [left, right] = await Promise.all([normalize(design), normalize(screenshot)]);
  const diff = Buffer.alloc(width * height * 3);
  let changed = 0;
  for (let i = 0; i < diff.length; i += 3) {
    const delta = Math.max(Math.abs(left[i] - right[i]), Math.abs(left[i + 1] - right[i + 1]), Math.abs(left[i + 2] - right[i + 2]));
    if (delta > 24) {
      changed++;
      diff[i] = 224; diff[i + 1] = 54; diff[i + 2] = 112;
    } else {
      const grey = Math.round(190 + (right[i] + right[i + 1] + right[i + 2]) / 12);
      diff[i] = grey; diff[i + 1] = grey; diff[i + 2] = grey;
    }
  }
  return {
    image: await sharp(diff, { raw: { width, height, channels: 3 } }).png().toBuffer(),
    differencePercent: changed * 100 / (width * height),
    designSize: `${reference.width} × ${reference.height}`,
    screenshotSize: `${actual.width} × ${actual.height}`
  };
}

type CaseExecution = {
  run: Run; done: Promise<void>; stop: () => Promise<void>;
  model: ModelConfig; view: () => UiSnapshot | undefined;
};
type Active = { record: Record; abort: AbortController; stopCase?: () => Promise<void>; done?: Promise<void> };

export class VisualComparisons {
  private directory: string;
  private records = new Map<string, Record>();
  private active?: Active;
  get activeId() { return this.active?.record.id; }

  constructor(dataPath: string, private screenshotFile: (file: string) => string) {
    this.directory = path.join(dataPath, 'visual-comparisons');
    fs.mkdirSync(this.directory, { recursive: true });
    for (const entry of fs.readdirSync(this.directory, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[a-f\d-]{36}$/.test(entry.name)) continue;
      try {
        const record = JSON.parse(fs.readFileSync(path.join(this.directory, entry.name, 'comparison.json'), 'utf8')) as Record;
        if (record.id !== entry.name) continue;
        if (activeStatuses.has(record.status)) {
          record.status = 'stopped';
          record.finishedAt = new Date().toISOString();
          record.error = '上次对比因工作台退出而中断。';
          this.save(record);
        }
        this.records.set(record.id, record);
      } catch { /* Other comparisons remain available if one record is unreadable. */ }
    }
  }
  list() { return [...this.records.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt)); }

  private save(record: Record) {
    const file = path.join(this.directory, record.id, 'comparison.json');
    atomicWrite(file, JSON.stringify(record));
  }

  start(link: string, testCase: TestCase, device: Device, token: string, execute: () => CaseExecution, packageName?: string) {
    if (this.active) throw new Error('已有 UI 对比正在运行。');
    if (!token) throw new Error('请先配置 Figma 访问令牌。');
    const frame = figmaFrame(link);
    const record: Record = {
      id: randomUUID(), figmaUrl: frame.link, caseId: testCase.id, caseName: testCase.name,
      deviceId: device.id, deviceLabel: device.label, ...(packageName && { packageName }),
      status: 'design', startedAt: new Date().toISOString()
    };
    fs.mkdirSync(path.join(this.directory, record.id));
    this.save(record);
    this.records.set(record.id, record);
    const active: Active = { record, abort: new AbortController() };
    this.active = active;
    active.done = this.compare(active, frame, token, execute);
    return { ...record };
  }

  private async compare(active: Active, frame: ReturnType<typeof figmaFrame>, token: string, execute: () => CaseExecution) {
    const { record, abort } = active;
    const directory = path.join(this.directory, record.id);
    let modelKey = '';
    try {
      const [design, info] = await Promise.all([
        figmaPng(frame, token, abort.signal),
        fetchDesignInfo(frame.fileKey, frame.nodeId, token, abort.signal)
      ]);
      abort.signal.throwIfAborted();
      await fs.promises.writeFile(path.join(directory, 'design.png'), design);
      abort.signal.throwIfAborted();
      const execution = execute();
      modelKey = execution.model.apiKey;
      active.stopCase = execution.stop;
      record.runId = execution.run.id;
      record.status = 'running';
      await execution.done;
      active.stopCase = undefined;
      abort.signal.throwIfAborted();
      const result = execution.run.results[0];
      if (!result) throw new Error('没有收到用例执行结果。');
      record.caseStatus = result.status;
      if (result.error) record.caseError = redact(result.error, [token, modelKey]);
      if (execution.run.status === 'cancelled') { record.status = 'stopped'; return; }
      if (!result.screenshot) throw new Error('用例未生成设备截图。');
      record.status = 'comparing';
      const screenshot = await fs.promises.readFile(this.screenshotFile(result.screenshot));
      await fs.promises.writeFile(path.join(directory, 'screenshot.png'), screenshot);
      const analysis = await imageDifference(design, screenshot);
      abort.signal.throwIfAborted();
      await fs.promises.writeFile(path.join(directory, 'difference.png'), analysis.image);
      abort.signal.throwIfAborted();
      record.differencePercent = analysis.differencePercent;
      record.designSize = analysis.designSize;
      record.screenshotSize = analysis.screenshotSize;
      const { image: heatmap, ...pixel } = await comparePixels(design, screenshot, info);
      abort.signal.throwIfAborted();
      await fs.promises.writeFile(path.join(directory, 'heatmap.png'), heatmap);
      abort.signal.throwIfAborted();
      const view = execution.view() ?? { nodes: [] };
      const measured = compareViews(info, view);
      const visual = await compareWithModel(design, screenshot, info, view, measured.measurements, execution.model, abort.signal);
      abort.signal.throwIfAborted();
      const report = mergeReport(visual, measured, pixel, execution.model.model);
      if (info.truncated) report.warnings.push('设计节点超过 600 个，本次仅分析前 600 个节点。');
      record.finishedAt = new Date().toISOString();
      atomicWrite(path.join(directory, 'report.html'), renderVisualReport({
        report, record, designPng: design, screenshotPng: screenshot, diffPng: analysis.image, heatmapPng: heatmap
      }));
      record.result = report;
      record.reportReady = true;
      record.status = 'completed';
    } catch (cause) {
      record.status = abort.signal.aborted ? 'stopped' : 'failed';
      if (!abort.signal.aborted) {
        record.error = redact(cause instanceof Error ? cause.message : String(cause), [token, modelKey]);
        abort.abort();
      }
    } finally {
      record.finishedAt ??= new Date().toISOString();
      try { this.save(record); }
      catch { record.error ||= '对比结果的记录写入失败。'; }
      this.active = undefined;
    }
  }

  async stop(id: string) {
    const active = this.active;
    if (active?.record.id !== id) return;
    active.abort.abort();
    try { await active.stopCase?.(); }
    finally { await active.done; }
  }

  async image(id: string, name: VisualImage) {
    if (!this.records.has(id) || !imageNames.includes(name)) throw new Error('找不到指定的对比图片。');
    const file = path.join(this.directory, id, name + '.png');
    if (!fs.existsSync(file)) return null;
    const preview = await sharp(file, imageOptions).resize(1600, 1600, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
    return 'data:image/png;base64,' + preview.toString('base64');
  }

  reportFile(id: string) {
    if (!this.records.has(id)) throw new Error('找不到指定的对比记录。');
    const file = path.join(this.directory, id, 'report.html');
    if (!this.records.get(id)?.reportReady || !fs.existsSync(file)) throw new Error('该对比报告尚未生成。');
    return file;
  }
}
