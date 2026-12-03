import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import type { Device, ModelConfig, Run, TestCase, VisualComparison as Record, VisualImage } from '../shared/types';
import { redact } from './domain';
import { figmaFrame, figmaPng } from './figma';
import { atomicWrite } from './atomic-write';
import type { VisualSnapshot } from './visual-window';
import { legacyPixelWarning } from '../shared/visual-comparison';
import { comparePixels, compareViews, compareWithModel, fetchDesignInfo, mergeReport } from './visual-analysis';
import { renderVisualReport } from './visual-report';

const activeStatuses = new Set<Record['status']>(['design', 'running', 'comparing']);
const imageNames: VisualImage[] = ['design', 'screenshot', 'difference', 'heatmap'];
const imageOptions = { limitInputPixels: 32 * 1024 * 1024 };

type CaseExecution = {
  run: Run; done: Promise<void>; stop: () => Promise<void>;
  model: ModelConfig; view: () => VisualSnapshot | undefined;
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
          if (record.modelStatus === 'pending') record.modelStatus = 'skipped';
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
      const info = await fetchDesignInfo(frame.fileKey, frame.nodeId, token, abort.signal);
      const design = await figmaPng(frame, token, abort.signal, { version: info.version, useAbsoluteBounds: true });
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
      const view = execution.view() ?? { nodes: [] };
      const reason = result.status !== 'passed'
        ? '用例未成功结束，已跳过像素评分和模型分析。'
        : view.foregroundChanged
          ? '截图期间前台应用发生变化，已跳过像素评分和模型分析。'
          : record.packageName && view.foregroundBundleId !== record.packageName
            ? 'WDA 未能确认截图属于所选应用，已跳过像素评分和模型分析。' : undefined;
      const appBounds = reason || !view.window ? undefined : await this.windowBounds(screenshot, view.window);
      const { image: heatmap, ...pixel } = await comparePixels(design, screenshot, info, { appBounds, ineligibleReason: reason });
      abort.signal.throwIfAborted();
      if (heatmap) await fs.promises.writeFile(path.join(directory, 'heatmap.png'), heatmap);
      record.differencePercent = pixel.diffPercent ?? undefined;
      record.designSize = pixel.designSize;
      record.screenshotSize = pixel.screenshotSize;
      const measured = compareViews(info, reason ? { nodes: [] } : view, pixel.alignment);
      if (info.truncated) measured.warnings.push('设计节点超过 600 个，本次仅分析前 600 个节点。');
      record.result = mergeReport(undefined, measured, pixel);
      record.modelStatus = reason ? 'skipped' : 'pending';
      this.save(record);
      abort.signal.throwIfAborted();
      if (!reason) {
        try {
          const analysis = await compareWithModel(design, screenshot, info, view, measured.measurements, execution.model, abort.signal);
          abort.signal.throwIfAborted();
          record.result = mergeReport(analysis, measured, pixel, execution.model.model);
          record.modelStatus = 'completed';
        } catch (error) {
          abort.signal.throwIfAborted();
          record.modelError = redact(error instanceof Error ? error.message : String(error), [token, modelKey]);
          record.modelStatus = 'failed';
        }
      }
      record.status = 'completed';
    } catch (cause) {
      record.status = abort.signal.aborted ? 'stopped' : 'failed';
      if (record.modelStatus === 'pending') record.modelStatus = 'skipped';
      if (!abort.signal.aborted) {
        record.error = redact(cause instanceof Error ? cause.message : String(cause), [token, modelKey]);
        abort.abort();
      }
    } finally {
      record.finishedAt ??= new Date().toISOString();
      if (record.result || record.status === 'failed') {
        try { await this.reportFile(record.id); record.reportReady = true; }
        catch { record.error ||= '报告文件写入失败，可从历史记录重新下载。'; }
      }
      try { this.save(record); }
      catch { record.error ||= '对比结果的记录写入失败。'; }
      this.active = undefined;
    }
  }

  private async windowBounds(screenshot: Buffer, window: NonNullable<VisualSnapshot['window']>) {
    const { width, height } = await sharp(screenshot, imageOptions).metadata();
    if (!width || !height || Math.abs((window.width / window.height) / (width / height) - 1) > 0.01) return;
    return window.appBounds.map((value, index) => Math.round(value * (index % 2 ? height / window.height : width / window.width)));
  }

  async stop(id: string) {
    const active = this.active;
    if (active?.record.id !== id) return;
    active.abort.abort();
    try { await active.stopCase?.(); }
    finally { await active.done; }
  }

  async image(id: string, name: VisualImage) {
    const record = this.records.get(id);
    if (!record || !imageNames.includes(name)) throw new Error('找不到指定的对比图片。');
    if ((name === 'difference' || name === 'heatmap') && legacyPixelWarning(record)) return null;
    const file = path.join(this.directory, id, name + '.png');
    if (!fs.existsSync(file)) return null;
    const preview = await sharp(file, imageOptions).resize(1600, 1600, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
    return 'data:image/png;base64,' + preview.toString('base64');
  }

  async reportFile(id: string) {
    const record = this.records.get(id);
    if (!record) throw new Error('找不到指定的对比记录。');
    if (activeStatuses.has(record.status)) throw new Error('请等待对比结束后再下载报告。');
    const directory = path.join(this.directory, id);
    const originalsOnly = Boolean(legacyPixelWarning(record));
    const originalReport = path.join(directory, 'report.html');
    const file = originalsOnly ? path.join(directory, 'report-originals.html') : originalReport;
    if (fs.existsSync(file)) return file;
    if (!record.result && record.status !== 'failed' && !fs.existsSync(originalReport)) throw new Error('该对比报告尚未生成。');
    const readImage = async (name: VisualImage) => {
      try { return await fs.promises.readFile(path.join(directory, name + '.png')); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    };
    const [designPng, screenshotPng, diffPng, heatmapPng] = await Promise.all([
      readImage('design'), readImage('screenshot'),
      originalsOnly ? undefined : readImage('difference'), originalsOnly ? undefined : readImage('heatmap')
    ]);
    atomicWrite(file, renderVisualReport({ record, report: record.result, designPng, screenshotPng, diffPng, heatmapPng }));
    return file;
  }
}
