export type AppDiffInput = 'baseline' | 'target';
export type AppChangeKind = 'added' | 'removed' | 'changed';
export const appChangeLabel: Record<AppChangeKind, string> = { added: '新增', removed: '删除', changed: '修改' };

export interface AppDiffFile {
  name: string;
  bundleId: string;
  version: string;
  architectures: string[];
  bytes: number;
}

export interface AppDiffEntry {
  path: string;
  kind: AppChangeKind;
  baselineBytes?: number;
  targetBytes?: number;
}

export interface AppDiffSymbol extends AppDiffEntry {
  name: string;
  architecture: string;
}

export interface AppDiffEvidence {
  baseline?: string;
  target?: string;
  truncated: boolean;
}

export interface AppDiffReport {
  id: string;
  baseline: AppDiffFile;
  target: AppDiffFile;
  symbols: AppDiffSymbol[];
  files: AppDiffEntry[];
  unchangedSymbols: number;
  unchangedFiles: number;
  notes: string[];
}

export interface AppDiffApi {
  appDiffState(): Promise<{ selection: Partial<Record<AppDiffInput, AppDiffFile>>; report?: AppDiffReport }>;
  appDiffPick(input: AppDiffInput): Promise<AppDiffFile | null>;
  appDiffClear(input: AppDiffInput): Promise<void>;
  appDiffCompare(): Promise<AppDiffReport>;
  appDiffCancel(): Promise<void>;
  appDiffEvidence(reportId: string, index: number): Promise<AppDiffEvidence>;
  appDiffExport(reportId: string): Promise<boolean>;
}
