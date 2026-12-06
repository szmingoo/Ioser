import fs from 'node:fs/promises';
import path from 'node:path';
import { screenshot, deviceWdaUrl } from './ios';
import { WdaClient } from './wda';
import { redact } from './domain';
import { createMiniCpmClient, executeMiniCpmSteps } from './minicpm';
import { midsceneModelFamily, usesMiniCpmAdapter } from '../shared/model-config';
import { captureUiSnapshot } from './ios-ui';
import { parseVisualSnapshot, type VisualSnapshot } from './visual-window';
import type { CaseProgress, Settings, TestCase } from '../shared/types';

// 截图在送给视觉模型前缩小，降低 token 与推理耗时；Midscene 会自动把模型返回的坐标换算回逻辑坐标。
const SCREENSHOT_SHRINK_FACTOR = 2;
// 输入后不自动关键盘：iOS 上 Midscene 找不到可关闭键盘的控件时会留下焦点错乱，
// 导致后续 wda/keys 输进上一个输入框。保持键盘弹起可让焦点留在刚点中的输入框。
const AUTO_DISMISS_KEYBOARD = false;

process.once('message', async (input: { testCase: TestCase; settings: Settings; deviceId: string; deviceDataPath: string; reportDir: string; captureView?: boolean }) => {
  const { testCase, settings, deviceId, deviceDataPath, reportDir, captureView } = input;
  let agent: import('@midscene/ios').IOSAgent | undefined;
  let client: WdaClient | undefined;
  let error: string | undefined, report: string | undefined, screenshotFile: string | undefined;
  let view: VisualSnapshot | undefined;
  const log = (message: string) => process.send?.({ type: 'log', message });
  let currentProgress: CaseProgress = { phase: 'preparing', message: '正在连接 Simulator…' };
  const progress = (update: Partial<CaseProgress>) => { currentProgress = { ...currentProgress, ...update }; process.send?.({ type: 'progress', progress: currentProgress }); };
  const phase = (phase: CaseProgress['phase'], message: string) => progress({ phase, message, step: undefined, totalSteps: undefined });
  try {
    progress(currentProgress);
    process.env.MIDSCENE_RUN_DIR = reportDir;
    const { agentFromWebDriverAgent } = await import('@midscene/ios');
    log('正在创建 Midscene iOS Agent 并连接 Simulator…');
    const wdaUrl = deviceWdaUrl(deviceDataPath, deviceId);
    client = await new WdaClient(wdaUrl).connect(settings.packageName || undefined);
    process.send?.({ type: 'wda-session', sessionId: client.sessionId });
    const captureUi = () => captureUiSnapshot(client!);
    const localMiniCpm = usesMiniCpmAdapter(settings.model);
    agent = await agentFromWebDriverAgent({
      wdaBaseUrl: wdaUrl, sessionId: client.sessionId,
      generateReport: true, outputFormat: 'single-html', autoPrintReportMsg: false,
      reportFileName: `case-${testCase.id}`, cache: false,
      screenshotShrinkFactor: SCREENSHOT_SHRINK_FACTOR,
      autoDismissKeyboard: AUTO_DISMISS_KEYBOARD,
      ...(localMiniCpm ? { createOpenAIClient: async (client: any) => createMiniCpmClient(client, log, captureUi), replanningCycleLimit: 30 } : {}),
      modelConfig: {
        MIDSCENE_MODEL_BASE_URL: settings.model.baseUrl, MIDSCENE_MODEL_API_KEY: settings.model.apiKey || 'local-no-key',
        MIDSCENE_MODEL_NAME: settings.model.model, MIDSCENE_MODEL_FAMILY: midsceneModelFamily(settings.model) || '',
        MIDSCENE_MODEL_TIMEOUT: String(Math.min(settings.caseTimeout * 1000, 180000)),
      },
      onTaskStartTip: tip => { log(String(tip)); progress({ message: String(tip) }); },
      aiContexts: { aiAct: '严格按 iOS 测试用例操作。操作步骤包含中间检查点时应检查；失败就报错。iOS 无全局返回键，返回应点击页面导航栏。不得为了让断言通过而修改数据或跳过步骤。' },
    });
    await agent.recordToReport('用例名称', { content: testCase.name });
    if (settings.packageName) { phase('launching', `正在启动 ${settings.packageName}`); log(`启动应用 ${settings.packageName}`); await agent.launch(settings.packageName); }
    phase('executing', '正在执行操作步骤');
    log('执行操作步骤');
    if (localMiniCpm) await executeMiniCpmSteps(agent, settings, testCase.steps, log, captureUi, (step, totalSteps, message) => progress({ step, totalSteps, message }));
    else await agent.aiAct(testCase.steps);
    phase('asserting', '正在验证预期结果');
    log('验证预期结果');
    await agent.aiAssert(testCase.expected);
    log('预期结果验证通过');
  } catch (cause: any) { error = redact(String(cause?.message || cause), [settings.model.apiKey]); }
  finally {
    phase('finishing', '正在保存截图和报告…');
    const foreground = () => client?.request<{ bundleId?: string }>('/wda/activeAppInfo', 'GET', undefined, 3000)
      .then(info => info?.bundleId).catch(() => undefined);
    const beforeScreenshot = captureView && !error ? await foreground() : undefined;
    try { screenshotFile = path.join(reportDir, `case-${testCase.id}.png`); await fs.writeFile(screenshotFile, await screenshot(deviceDataPath, deviceId)); }
    catch (cause: any) { screenshotFile = undefined; log(`未保存截图：${cause.message}`); }
    if (captureView && screenshotFile && client?.sessionId && !error) {
      view = { nodes: [] };
      try {
        view = parseVisualSnapshot(await client.session<string>('/source'));
      } catch { log('未读取 WDA 可访问性树，将继续进行截图对比。'); }
      const afterScreenshot = await foreground();
      view.foregroundBundleId = beforeScreenshot && afterScreenshot ? afterScreenshot : undefined;
      view.foregroundChanged = Boolean(beforeScreenshot && afterScreenshot && beforeScreenshot !== afterScreenshot);
    }
    if (agent) { try { await agent.destroy(); } catch (cause: any) { error ||= `报告保存失败：${cause.message}`; } report = agent.reportFile || undefined; }
    if (client) try { await client.destroy(); } catch (cause: any) { log(`会话清理：${cause.message}`); }
  }
  process.send?.({ type: 'result', status: error ? 'failed' : 'passed', error, report, screenshot: screenshotFile, view }, () => process.exit(0));
});
