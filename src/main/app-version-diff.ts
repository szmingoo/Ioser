import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { atomicWrite } from './atomic-write';
import { inspectSecurityApp, walkSecurityApp } from './security-app';
import { readMachOFunctions } from './macho-functions';
import { compareAppEvidence } from '../shared/app-version-evidence';
import { appChangeLabel, type AppDiffEntry, type AppDiffEvidence, type AppDiffFile, type AppDiffInput, type AppDiffReport, type AppDiffSymbol } from '../shared/app-version-diff';

const maxBinaryBytes = 128 * 1024 * 1024;
const maxSymbols = 100000;
const machMagic = new Set([0xcffaedfe, 0xcefaedfe, 0xcafebabe, 0xcafebabf]);
type Digest = { bytes: number; sha256: string };
type Code = Digest & Pick<AppDiffSymbol, 'path' | 'name' | 'architecture'> & { preview: Buffer };
type SymbolPair = { baseline?: Code; target?: Code };

function change(path: string, baseline?: Digest, target?: Digest): AppDiffEntry | undefined {
  if (baseline && target && baseline.sha256 === target.sha256 && baseline.bytes === target.bytes) return;
  return { path, kind: !baseline ? 'added' : !target ? 'removed' : 'changed', baselineBytes: baseline?.bytes, targetBytes: target?.bytes };
}

async function fingerprint(file: string, expectedSize: number, signal: AbortSignal) {
  const output = createHash('sha256');
  const header = Buffer.alloc(4);
  let bytes = 0;
  for await (const part of createReadStream(file, { signal })) {
    const chunk = part as Buffer;
    if (bytes < header.length) chunk.copy(header, bytes, 0, Math.min(chunk.length, header.length - bytes));
    bytes += chunk.length;
    if (bytes > expectedSize) throw new Error('对比时应用文件发生变化，请重新选择。');
    output.update(chunk);
  }
  if (bytes !== expectedSize) throw new Error('对比时应用文件发生变化，请重新选择。');
  return { bytes, sha256: output.digest('hex'), machO: bytes >= 4 && machMagic.has(header.readUInt32BE(0)) };
}

async function scanBundle(root: string, signal: AbortSignal) {
  const files = new Map<string, Digest>();
  const symbols = new Map<string, Code>();
  const resolvedBinaries = new Set<string>();
  const symbolCoverage = new Set<string>();
  const issues = { incomplete: false, limited: false };
  await walkSecurityApp(root, undefined, signal, async (relative, file, size) => {
    const digest = await fingerprint(file, size, signal);
    files.set(relative, digest);
    if (!digest.machO || resolvedBinaries.has(file)) return;
    resolvedBinaries.add(file);
    if (size > maxBinaryBytes || symbols.size >= maxSymbols) { issues.limited = true; return; }
    const binary = await fs.readFile(file, { signal });
    if (binary.length !== size || createHash('sha256').update(binary).digest('hex') !== digest.sha256) {
      throw new Error('对比时应用文件发生变化，请重新选择。');
    }
    let slices: ReturnType<typeof readMachOFunctions>;
    try { slices = readMachOFunctions(binary); }
    catch { issues.incomplete = true; return; }
    if (!slices.length) issues.incomplete = true;
    const binaryPath = path.relative(root, file).split(path.sep).join('/');
    for (const { architecture, functions, incomplete } of slices) {
      issues.incomplete ||= incomplete;
      if (functions.length) symbolCoverage.add(JSON.stringify([binaryPath, architecture]));
      for (const item of functions) {
        if (symbols.size >= maxSymbols) { issues.limited = true; break; }
        const key = JSON.stringify([binaryPath, architecture, item.name]);
        if (symbols.has(key)) { issues.incomplete = true; continue; }
        symbols.set(key, { ...item, architecture, path: binaryPath });
      }
    }
  });
  return { files, symbols, symbolCoverage, issues };
}

type Bundle = Awaited<ReturnType<typeof scanBundle>>;

function reportDiff(baseline: Bundle, target: Bundle) {
  const files: AppDiffEntry[] = [];
  const symbols: AppDiffSymbol[] = [];
  const evidence: SymbolPair[] = [];
  let unchangedFiles = 0, unchangedSymbols = 0;
  const filePaths = [...new Set([...baseline.files.keys(), ...target.files.keys()])].sort();
  for (const path of filePaths) {
    const item = change(path, baseline.files.get(path), target.files.get(path));
    if (item) files.push(item);
    else unchangedFiles++;
  }
  const codeKeys = [...new Set([...baseline.symbols.keys(), ...target.symbols.keys()])].sort();
  for (const key of codeKeys) {
    const one = baseline.symbols.get(key), other = target.symbols.get(key);
    const { path, name, architecture } = (one ?? other)!;
    const coverage = JSON.stringify([path, architecture]);
    if ((!one && baseline.files.has(path) && (baseline.issues.limited || !baseline.symbolCoverage.has(coverage))) ||
        (!other && target.files.has(path) && (target.issues.limited || !target.symbolCoverage.has(coverage)))) continue;
    const item = change(path, one, other);
    if (!item) { unchangedSymbols++; continue; }
    symbols.push({ ...item, name, architecture });
    evidence.push({ baseline: one, target: other });
  }
  return { files, symbols, evidence, unchangedFiles, unchangedSymbols };
}

function hexPreview(preview?: Buffer) {
  if (!preview) return;
  const lines: string[] = [];
  for (let index = 0; index < preview.length; index += 16) {
    lines.push((preview.subarray(index, index + 16).toString('hex').match(/../g) ?? []).join(' '));
  }
  return lines.join('\n') + '\n';
}

type Selection = { path: string; file: AppDiffFile };
type StoredReport = { report: AppDiffReport; evidence: SymbolPair[] };

function formatEvidence({ baseline, target }: SymbolPair): AppDiffEvidence {
  return {
    baseline: hexPreview(baseline?.preview), target: hexPreview(target?.preview),
    truncated: Boolean(baseline && baseline.preview.length < baseline.bytes || target && target.preview.length < target.bytes)
  };
}
const escape = (value: string | number) => String(value).replace(/[&<>"']/g, character => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]!
));

export function validateAppDiffInput(input: unknown): asserts input is AppDiffInput {
  if (input !== 'baseline' && input !== 'target') throw new Error('无法识别所选对比版本。');
}

export class AppVersionDiff {
  private selection: Partial<Record<AppDiffInput, Selection>> = {};
  private job?: AbortController;
  private current?: StoredReport;
  constructor(private inspect = inspectSecurityApp) {}

  state() {
    return { selection: { baseline: this.selection.baseline?.file, target: this.selection.target?.file },
      report: this.current?.report };
  }

  async select(input: AppDiffInput, filePath: string) {
    validateAppDiffInput(input);
    this.checkIdle();
    const { app, size } = await this.inspect(filePath);
    this.checkIdle();
    const file = { name: path.basename(app.path), bundleId: app.bundleId, version: app.version, architectures: app.architectures, bytes: size };
    this.selection[input] = { path: app.path, file };
    this.current = undefined;
    return file;
  }

  clear(input: AppDiffInput) {
    validateAppDiffInput(input);
    this.checkIdle();
    delete this.selection[input];
    this.current = undefined;
  }

  private checkIdle() {
    if (this.job) throw new Error('正在对比，请等待完成或取消。');
  }

  async compare() {
    this.checkIdle();
    const { baseline, target } = this.selection;
    if (!baseline || !target) throw new Error('请选择基准和新版 Simulator .app。');
    if (baseline.path === target.path) throw new Error('请选择两个不同的 Simulator .app。');
    const job = this.job = new AbortController();
    const signal = job.signal;
    try {
      const one = await scanBundle(baseline.path, signal);
      const two = await scanBundle(target.path, signal);
      signal.throwIfAborted();
      const { evidence, ...result } = reportDiff(one, two);
      const notes = [
        'Mach-O 符号按包内路径、架构和名称匹配。反映编译后字节差异，编译优化、符号重命名或布局变化也可能产生差异。'
      ];
      if (baseline.file.bundleId !== target.file.bundleId) notes.push('两版应用的 Bundle ID 不同。');
      if (!baseline.file.architectures.some(arch => target.file.architectures.includes(arch))) notes.push('两版没有共同的主程序架构。');
      if (one.issues.incomplete || two.issues.incomplete) notes.push('部分二进制缺少可匹配符号或精确的函数边界，请结合文件差异查看。');
      if (one.issues.limited || two.issues.limited) notes.push('超过 128 MB 的单个二进制和超过每版 100000 个的符号仅计入文件差异。');
      const report = { id: randomUUID(), baseline: baseline.file, target: target.file, ...result, notes };
      this.current = { report, evidence };
      return report;
    } catch (error) {
      if (signal.aborted) throw new Error('已取消对比。');
      throw error;
    } finally { this.job = undefined; }
  }

  cancel() { this.job?.abort(); }

  private get(id: string) {
    if (!this.current || this.current.report.id !== id) throw new Error('对比报告已失效，请重新对比。');
    return this.current;
  }

  evidence(id: string, index: number) {
    const evidence = this.get(id).evidence[index];
    if (!Number.isInteger(index) || !evidence) throw new Error('未找到指定的符号差异。');
    return formatEvidence(evidence);
  }

  export(id: string, file: string) {
    const { report, evidence } = this.get(id);
    const rows = report.files.map(item => `<tr><td>${appChangeLabel[item.kind]}</td><td>${escape(item.path)}</td><td>${item.baselineBytes ?? '—'}</td><td>${item.targetBytes ?? '—'}</td></tr>`).join('');
    const fileLabel = (app: AppDiffFile) => [app.name, app.bundleId, app.version, app.architectures.join(', ')].filter(Boolean).join(' · ');
    const details = report.symbols.map((item, index) => {
      if (index >= 5000) return `<p>${appChangeLabel[item.kind]} <code>${escape(item.name)}</code> · ${escape(item.path)} · ${escape(item.architecture)}</p>`;
      const preview = formatEvidence(evidence[index]);
      const highlighted = compareAppEvidence(preview);
      const display = (side: AppDiffInput) => highlighted
        ? highlighted[side].map(line => line.added || line.removed ? `<mark class="${side}">${escape(line.value)}</mark>` : escape(line.value)).join('')
        : escape(preview[side] ?? '');
      return `<details><summary>${appChangeLabel[item.kind]} <code>${escape(item.name)}</code> · ${escape(item.path)} · ${escape(item.architecture)}</summary>
<div class="evidence"><div>基准版本<pre>${display('baseline') || '—'}</pre></div><div>新版<pre>${display('target') || '—'}</pre></div></div>${preview.truncated ? '<p>仅展示符号开头的字节。</p>' : ''}</details>`;
    }).join('');
    atomicWrite(file, `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>Ioser 版本差异</title>
<style>body{margin:2rem;font:15px system-ui}td,th,details{padding:.5rem;border:1px solid #ddd}table{border-collapse:collapse}pre{overflow:auto}.evidence{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:1rem}.baseline{background:#f9dae4}.target{background:#d4f2df}code{overflow-wrap:anywhere}</style>
<h1>Ioser 版本差异</h1><p>基准版本 ${escape(fileLabel(report.baseline))}<br>新版 ${escape(fileLabel(report.target))}</p>
${report.notes.map(note => `<p>${escape(note)}</p>`).join('')}
<h2>Mach-O 符号差异（${report.symbols.length} 项）</h2>
${report.symbols.length > 5000 ? '<p>报告列出全部差异，前 5000 项附带字节明细。</p>' : ''}${details || '<p>没有检测到可匹配的符号差异。</p>'}
<h2>包内文件差异（${report.files.length} 项）</h2><table><thead><tr><th>变化</th><th>文件</th><th>基准字节数</th><th>新版字节数</th></tr></thead><tbody>${rows}</tbody></table></html>`);
  }
}
