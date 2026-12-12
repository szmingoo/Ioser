import type { RegressionApi } from './regression';
import type { AppDiffApi } from './app-version-diff';
import type { CodeScanApi } from './code-scan';
import type { StabilityLoopEvidence, StabilityLoopInput, StabilityLoopRecord } from './stability-loop';
export interface TestCase { id: number; name: string; steps: string; expected: string }
import type { LmStudioDeployProgress, LmStudioDeployResult, LmStudioStopResult, ModelKind, WorkspaceModel } from './model-config';

export interface ModelConfig { baseUrl: string; model: string; apiKey: string }
export interface Settings { model: WorkspaceModel; textModel?: WorkspaceModel; caseTimeout: number; continueOnFailure: boolean; packageName: string; maxConcurrency: number }
export interface Device { id: string; state: string; label: string; aliases?: string[]; simulatorState?: string; wdaUrl?: string; wdaStartup?: 'starting' | 'failed'; wdaError?: string; modelIdentifier?: string }
export interface SimulatorApp { path: string; bundleId: string; name: string; version: string; minimumOS?: string; architectures: string[] }
export type DeviceLogBuffer = 'recent' | 'crash';
export interface DeviceLogSnapshot { deviceId: string; buffer: DeviceLogBuffer; text: string; capturedAt: string; truncated: boolean }
export interface InstalledApplication { packageName: string; name?: string }
export interface SimulatorBuild { version: string; build: string }
export interface PackageVerification {
  before: SimulatorBuild | null;
  after: SimulatorBuild | null;
  expected?: SimulatorBuild;
  dataRemoved?: boolean | null;
  detail?: string;
}
export interface PackageOperationResult { deviceId: string; error?: string; verification?: PackageVerification }
export interface FigmaConnection { configured: boolean; warning?: string; token?: string; verificationLink?: string }
export interface ServiceConnectionStatus { configured: boolean; connected: boolean; message?: string }
export interface ServiceConnectionsStatus { mobsf?: ServiceConnectionStatus; figma?: ServiceConnectionStatus }
export type VisualImage = 'design' | 'screenshot' | 'difference' | 'heatmap';
export interface VisualRegion { x: number; y: number; width: number; height: number }
export interface VisualIssue {
  id: number; category: string; severity: 'high' | 'medium' | 'low'; title: string;
  location: string; expected: string; actual: string; suggestion: string;
  designRegion: VisualRegion | null; actualRegion: VisualRegion | null; nodeId: string | null;
  metric: string | null; source: 'visual' | 'view';
}
export interface VisualMeasurement {
  name: string; selector: string; property: string; expected: string; actual: string;
  delta: string; passed: boolean;
}
export interface VisualPixelRegion extends VisualRegion {
  id: string; name: string; kind: 'component' | 'grid';
  compared: number; diffPercent: number | null; ssim: number | null;
}
export interface VisualAlignment {
  mode: 'screen' | 'app-window' | 'unavailable';
  designArea: VisualRegion;
  screenshotArea: VisualRegion;
  designCoverage: number;
  screenshotCoverage: number;
}
export interface VisualPixelInfo {
  alignment?: VisualAlignment;
  designSize: string; screenshotSize: string; colorThreshold: number; comparedPixels: number;
  diffPercent: number | null; ssim: number | null; regions: VisualPixelRegion[]; warnings: string[];
}
export interface VisualAnalysisResult {
  comparable: boolean; summary: string; issues: VisualIssue[]; warnings: string[];
  counts: { high: number; medium: number; low: number }; scope: string[];
  limitation: string; modelName: string; measurements: VisualMeasurement[]; pixel: VisualPixelInfo;
}
export interface VisualComparison {
  id: string; figmaUrl: string; caseId: number; caseName: string; deviceId: string; deviceLabel: string;
  packageName?: string;
  startedAt: string; finishedAt?: string; status: 'design' | 'running' | 'comparing' | 'completed' | 'failed' | 'stopped';
  runId?: string; caseStatus?: CaseResult['status']; caseError?: string;
  differencePercent?: number; designSize?: string; screenshotSize?: string; error?: string;
  modelStatus?: 'pending' | 'completed' | 'failed' | 'skipped'; modelError?: string;
  result?: VisualAnalysisResult; reportReady?: boolean;
}
export interface FigmaCoverageProgress { total: number; covered: number; review: number; pending: number; unavailable: number }
export interface SecurityConfig { baseUrl: string; apiKey: string }
export interface SecurityScanInput { deviceId: string; packageName: string }
export type SecurityRuntimeResult = Pick<StabilitySummary, 'id' | 'status' | 'steps' | 'stateCount' | 'crashCount' | 'anrCount' | 'ruleFailures' | 'ruleErrors' | 'finishReason' | 'figmaCoverage' | 'reportReady' | 'error'>;
export type LocalService = 'postgres' | 'mobsf' | 'minio';
export type SecuritySeverity = 'high' | 'warning' | 'low' | 'info' | 'secure' | 'unknown';
export interface SecurityFinding { id: string; category: string; severity: SecuritySeverity; title: string; description: string; evidence: string[]; references: string[] }
export interface SecurityScan {
  id: string; fileName: string; size: number; startedAt: string; finishedAt?: string;
  status: 'running' | 'completed' | 'partial' | 'failed' | 'cancelled' | 'interrupted';
  phase: 'preparing' | 'uploading' | 'scanning' | 'reporting' | 'exploring' | 'finished';
  deviceId?: string; deviceLabel?: string;
  runtime?: { deviceId: string; deviceLabel: string; result?: SecurityRuntimeResult; error?: string };
  staticError?: string;
  serviceUrl: string; hash?: string; packageName?: string; appName?: string; versionName?: string;
  counts: Record<Exclude<SecuritySeverity, 'low'>, number> & { low?: number }; findingCount: number; reportReady: boolean; pdfReady: boolean;
  error?: string; reportWarning?: string; inputKind?: 'simulator-app'; architectures?: string[]; scopeNotes?: string[];
}
export interface SecurityScanDetail extends SecurityScan { findings: SecurityFinding[]; logs: string[] }
export interface SecurityState { config: SecurityConfig; credentialWarning?: string; activeId?: string; scans: SecurityScan[] }
export interface PerformancePoint { at: number; elapsedMs: number; cpuPercent: number | null; memoryPercent: number; memoryPssMb: number; processCount: number; processIdentities?: string[] }
export interface PerformanceSummary { id: string; deviceId: string; deviceLabel: string; packageName: string; startedAt: string; stoppedAt?: string; status: 'running' | 'completed' | 'failed' | 'interrupted'; intervalMs: number; cpuMethod?: 'interval'; sampleCount: number; sampleFailures?: number; lastSample?: PerformancePoint; peakCpuPercent: number | null; peakMemoryPercent: number | null; peakMemoryPssMb: number | null; error?: string }
export interface PerformanceSession extends PerformanceSummary { samples: PerformancePoint[] }
export interface PerformanceState { activeId?: string; sessions: PerformanceSummary[] }
export interface PerformanceUpdate { session: PerformanceSummary; sample?: PerformancePoint }
export interface StabilityOptions { exploratory?: boolean; exerciseCrud?: boolean; figmaLink?: string; login?: { username: string; password: string }; minutes: number; throttleMs: number; maxEvents: number; monitorPerformance: boolean; takeScreenshots?: boolean; seed?: number; script?: { name: string; content: string } }
export interface SavedStabilityScript { id: string; name: string; packageName: string; importedAt: string }
export interface StabilitySummary {
  id: string; deviceId: string; deviceLabel: string; packageName: string; options: StabilityOptions;
  status: 'starting' | 'running' | 'stopping' | 'completed' | 'stopped' | 'failed' | 'interrupted';
  startedAt: string; runningAt?: string; finishedAt?: string; engineVersion: string;
  purpose?: 'security' | 'loop';
  steps: number; crashCount: number; anrCount: number; ruleExecutions: number; ruleFailures: number; ruleErrors: number;
  stateCount?: number; transitionCount?: number; recoveryCount?: number; screenshotErrors?: number; graphLimited?: boolean; finishReason?: string;
  figmaCoverage?: FigmaCoverageProgress; eventsWithoutNewScreen?: number;
  crudSteps?: import('./exploration').ExplorationCrudStep[];
  crudIssue?: string;
  foregroundRecoveries?: number;
  loginResult?: { status: string; reason?: string };
  responsiveness?: import('./responsiveness').IosResponsiveness;
  exitCode?: number; error?: string; performanceId?: string; performanceError?: string; reportReady: boolean; nativeReportReady: boolean;
}
export interface StabilitySession extends StabilitySummary { logs: string[]; performance?: PerformanceSession }
export interface StabilityState { activeId?: string; sessions: StabilitySummary[]; engine: { ready: boolean; version: string; error?: string } }
export interface StabilityUpdate { session: StabilitySummary; logs?: string[]; sample?: PerformancePoint; performance?: PerformanceSummary }
export interface CaseProgress { phase: 'preparing' | 'launching' | 'executing' | 'asserting' | 'finishing'; message: string; step?: number; totalSteps?: number }
export interface CaseResult { id: number; name?: string; steps: string; expected: string; deviceId: string; status: 'pending' | 'running' | 'passed' | 'failed' | 'cancelled' | 'skipped'; error?: string; startedAt?: string; finishedAt?: string; screenshot?: string; report?: string; progress?: CaseProgress }
export interface Run { id: string; kind: 'single' | 'batch'; weakNetworkProfile?: import('./weak-network').WeakNetworkProfileId; weakNetworkEvidence?: import('./weak-network').WeakNetworkEvidence; startedAt: string; finishedAt?: string; deviceIds: string[]; status: 'running' | 'completed' | 'cancelled' | 'failed'; results: CaseResult[]; logs: string[]; error?: string; persistenceWarning?: string; persistenceNotice?: string }
export interface Project { name: string; requirementName: string; requirement: string; cases: TestCase[]; nextCaseId: number; revision?: number }
export interface DatabaseConfig { host: string; port: number; database: string; user: string; password: string; ssl: boolean; enabled: boolean }
export interface DatabaseState { config: DatabaseConfig; connected: boolean; initialized: boolean; error?: string }
export interface SqlResult { command: string; rowCount: number; columns: string[]; rows: Record<string, unknown>[]; truncated: boolean }
export interface AppState { project: Project; settings: Settings; runs: Run[]; prompt: string; promptPath: string; dataPath: string; database: DatabaseState; credentialWarnings?: string[]; modelMigration?: string; serviceConnections?: ServiceConnectionsStatus }
export interface ModelList { ids: string[]; source: 'lm-studio' | 'compatible' }

export interface Api extends RegressionApi, AppDiffApi, CodeScanApi {
  state(): Promise<AppState>;
  figmaConnection(includeToken?: boolean): Promise<FigmaConnection>;
  figmaSaveToken(token: string, verificationLink?: string): Promise<FigmaConnection>;
  figmaTest(token: string, link: string): Promise<void>;
  openFigma(url: string): Promise<void>;
  visualComparisons(): Promise<VisualComparison[]>;
  visualStart(link: string, caseId: number, deviceId: string, packageName: string): Promise<VisualComparison>;
  visualStop(id: string): Promise<void>;
  visualImage(id: string, image: VisualImage): Promise<string | null>;
  visualReport(id: string): Promise<void>;
  saveProject(project: Project): Promise<Project>;
  importRequirement(): Promise<{name: string; text: string} | null>;
  generate(requirement: string): Promise<TestCase[]>;
  cancelGeneration(): Promise<void>;
  importCases(): Promise<TestCase[] | null>;
  exportCases(cases: TestCase[], format: 'json' | 'md'): Promise<string | null>;
  saveSettings(settings: Settings): Promise<Settings>;
  testModel(config: WorkspaceModel, kind?: ModelKind): Promise<string>;
  listModels(config: WorkspaceModel, kind?: ModelKind): Promise<ModelList>;
  deployLmStudioModel(kind: ModelKind): Promise<LmStudioDeployResult>;
  stopLmStudioModel(kind: ModelKind): Promise<LmStudioStopResult>;
  onLmStudioDeploy(callback: (update: LmStudioDeployProgress) => void): () => void;
  savePrompt(prompt: string): Promise<string>;
  openPrompt(): Promise<void>;
  devices(): Promise<Device[]>;
  connect(address: string, deviceId: string): Promise<Device[]>;
  bootSimulator(deviceId: string): Promise<Device[]>;
  shutdownSimulator(deviceId: string): Promise<Device[]>;
  startWda(deviceId: string): Promise<Device[]>;
  importApp(): Promise<SimulatorApp | null>;
  installApp(deviceId: string, appPath: string): Promise<SimulatorApp>;
  uninstallableApplications(deviceId: string): Promise<InstalledApplication[]>;
  uninstallApplication(deviceId: string, bundleId: string): Promise<boolean>;
  installAppMany(deviceIds: string[], appPath: string): Promise<{ app: SimulatorApp; results: PackageOperationResult[] }>;
  uninstallApplications(deviceIds: string[], bundleId: string): Promise<PackageOperationResult[] | null>;
  screenshot(deviceId: string): Promise<string>;
  deviceLogs(deviceId: string, buffer: DeviceLogBuffer): Promise<DeviceLogSnapshot>;
  applications(deviceId: string): Promise<InstalledApplication[]>;
  securityState(): Promise<SecurityState>;
  securitySaveConfig(config: SecurityConfig): Promise<SecurityConfig>;
  securityTest(config: SecurityConfig): Promise<string>;
  securityDeploy(): Promise<SecurityConfig>;
  securitySetupHelp(): Promise<void>;
  securityStart(input: SecurityScanInput): Promise<SecurityScanDetail>;
  securityRead(id: string): Promise<SecurityScanDetail>;
  securityCancel(id: string): Promise<SecurityScanDetail>;
  securityReport(id: string, format: 'html' | 'pdf'): Promise<void>;
  onSecurity(callback: (scan: SecurityScanDetail) => void): () => void;
  performanceState(): Promise<PerformanceState>;
  performanceRead(id: string): Promise<PerformanceSession>;
  performanceStart(deviceId: string, packageName: string): Promise<PerformanceSession>;
  performanceStop(id: string): Promise<PerformanceSession>;
  onPerformance(callback: (update: PerformanceUpdate) => void): () => void;
  stabilityState(): Promise<StabilityState>;
  stabilityRead(id: string): Promise<StabilitySession>;
  stabilityStart(deviceId: string, packageName: string, options: StabilityOptions): Promise<StabilitySession>;
  stabilityStop(id: string): Promise<StabilitySession>;
  stabilityScript(packageName: string): Promise<{ name: string; content: string } | null>;
  stabilitySavedScript(packageName: string): Promise<{ name: string; content: string } | null>;
  stabilityRemoveScript(packageName: string): Promise<void>;
  stabilityScripts(): Promise<SavedStabilityScript[]>;
  stabilityApplyScript(packageName: string, scriptId: string): Promise<NonNullable<StabilityOptions['script']>>;
  stabilityReport(id: string, native?: boolean): Promise<void>;
  stabilityFolder(id: string): Promise<void>;
  onStability(callback: (update: StabilityUpdate) => void): () => void;
  stabilityLoopList(): Promise<StabilityLoopRecord[]>;
  stabilityLoopStart(input: StabilityLoopInput): Promise<StabilityLoopRecord>;
  stabilityLoopStop(id: string): Promise<void>;
  stabilityLoopPerformance(id: string): Promise<PerformanceSession | undefined>;
  stabilityLoopEvidence(id: string, index: number): Promise<StabilityLoopEvidence>;
  stabilityLoopReport(id: string): Promise<void>;
  stabilityLoopNativeReport(id: string): Promise<void>;
  onStabilityLoop(callback: (record: StabilityLoopRecord) => void): () => void;
  startRun(ids: number[], deviceIds: string[], kind: 'single' | 'batch', packageName?: string, weakNetworkProfile?: Run['weakNetworkProfile'], weakNetworkAddress?: string): Promise<Run>;
  stopRun(): Promise<void>;
  exportWeakNetworkReport(runId: string): Promise<boolean>;
  openReport(runId: string, caseId?: number, deviceId?: string): Promise<void>;
  resultScreenshot(runId: string, caseId: number, deviceId: string): Promise<string>;
  databaseSave(config: DatabaseConfig): Promise<DatabaseState>;
  databaseTest(config: DatabaseConfig): Promise<string>;
  databaseDeploy(): Promise<DatabaseState>;
  databaseConnect(): Promise<AppState>;
  databaseDisconnect(): Promise<AppState>;
  databaseRefresh(): Promise<AppState>;
  databaseInitSql(): Promise<string>;
  databaseInitialize(): Promise<AppState>;
  databaseSql(sql: string): Promise<SqlResult[]>;
  openData(): Promise<void>;
  onRun(callback: (run: Run) => void): () => void;
}
declare global { interface Window { api: Api } }
