import { parseDocument, LineCounter } from 'yaml';
import { validateBundleId } from './apps';
import type { RegressionInput } from '../shared/regression';

export type RegressionAction = RegressionInput | { type: 'wait'; ms: number };

function isPoint(value: unknown): value is [number, number] {
  return Array.isArray(value) && value.length === 2 &&
    value.every(coordinate => Number.isFinite(coordinate) && coordinate >= 0 && coordinate <= 1);
}

export function validateRegressionInput(value: unknown): RegressionInput {
  const input = value as RegressionInput | undefined;
  if (input?.type === 'gesture' && isPoint(input.start) && isPoint(input.end) &&
      Number.isFinite(input.duration) && input.duration >= 0 && input.duration <= 10000) {
    return { type: 'gesture', start: input.start, end: input.end, duration: Math.round(input.duration) };
  }
  if (input?.type === 'text' && typeof input.value === 'string' && input.value.length > 0 &&
      input.value.length <= 4000 && !input.value.includes('\0')) return { type: 'text', value: input.value };
  if (input?.type === 'key' && ['home', 'enter', 'delete'].includes(input.key)) return { type: 'key', key: input.key };
  throw new Error('无效的 iOS 录制操作。请检查坐标、手势时长、文字或按键。');
}

export function validateRegressionYaml(yaml: string) {
  if (typeof yaml !== 'string' || Buffer.byteLength(yaml) > 1024 * 1024) throw new Error('YAML 文件不能超过 1 MB。');
  const lineCounter = new LineCounter();
  const document = parseDocument(yaml, { lineCounter });
  const error = document.errors[0];
  if (error) throw new Error('YAML 第 ' + (error.linePos?.[0].line ?? lineCounter.linePos(error.pos[0]).line) + ' 行：' + error.message.split('\n')[0]);
  const script = document.toJS({ maxAliasCount: 0 });
  if (script?.ios?.format !== 'ioser-wda-v1' || typeof script.ios.landscape !== 'boolean') {
    throw new Error('请使用 Ioser 录制生成的 iOS YAML 脚本。');
  }
  const bundleId = validateBundleId(script.ios.bundleId);
  if (!Array.isArray(script.tasks) || !script.tasks.length) throw new Error('YAML 必须包含至少一个任务。');
  let count = 0;
  const tasks = script.tasks.map((task: { name?: unknown; flow?: unknown }) => {
    if (typeof task?.name !== 'string' || !task.name.trim() || task.name.length > 100 ||
        !Array.isArray(task.flow) || !task.flow.length || (count += task.flow.length) > 4000) {
      throw new Error('请为每个任务填写名称及操作，脚本最多包含 4000 步。');
    }
    const flow = task.flow.map((action): RegressionAction => {
      if (action?.type === 'wait' && Number.isInteger(action.ms) && action.ms >= 0 && action.ms <= 60000) {
        return { type: 'wait', ms: action.ms };
      }
      return validateRegressionInput(action);
    });
    return { name: task.name, flow };
  }) as { name: string; flow: RegressionAction[] }[];
  return { bundleId, landscape: script.ios.landscape as boolean, tasks };
}
