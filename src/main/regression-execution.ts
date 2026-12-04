import { playRegressionAction } from './regression-recorder';
import type { validateRegressionYaml } from './regression-yaml';
import type { WdaClient } from './wda';
import type { RegressionStep } from '../shared/regression';

export type PlaybackScript = ReturnType<typeof validateRegressionYaml>;
export type TimedStep = Omit<RegressionStep, 'startedAt' | 'endedAt'> & { startedAt: number; endedAt: number };

export async function playRegressionScript(client: WdaClient, script: PlaybackScript, signal: AbortSignal,
  onStep: (step: TimedStep) => void, onProgress?: (message: string) => void) {
  for (const task of script.tasks) {
    for (const [index, action] of task.flow.entries()) {
      signal.throwIfAborted();
      const name = { gesture: '手势', key: '按键', text: '输入文字', wait: '等待' }[action.type];
      onProgress?.(`${task.name} · ${index + 1}/${task.flow.length}`);
      const startedAt = Date.now();
      let status: RegressionStep['status'] = 'passed';
      try { await playRegressionAction(client, action, script.landscape, signal); }
      catch (error) { status = signal.aborted ? 'skipped' : 'failed'; throw error; }
      finally {
        const endedAt = Date.now();
        onStep({ task: task.name, name, index, status, startedAt, endedAt, durationMs: endedAt - startedAt });
      }
    }
  }
}
