import { WdaClient } from './wda';
import type { ExploreAction } from './exploration';

export type RuleAction = { type: 'tap'; label: string } | { type: 'input'; label: string; text: string } | { type: 'swipe'; direction: 'up' | 'down' | 'left' | 'right' } | { type: 'wait'; ms: number };
export type StabilityRule = { name: string; kind?: 'property' | 'invariant'; when?: string | string[]; probability?: number; maxTries?: number; actions: RuleAction[]; expect: { label: string; present: boolean }[] };
const label = (value: unknown) => typeof value === 'string' && value.length > 0 && value.length <= 300;
export const DEFAULT_SWIPE_AREA = [100, 180, 900, 820] as const;
export function parseRules(content: string): StabilityRule[] {
  let rules: any;
  try { rules = JSON.parse(content); } catch { throw new Error('规则必须是合法 JSON。'); }
  if (!Array.isArray(rules) || !rules.length || rules.length > 100) throw new Error('规则须为包含 1–100 项的 JSON 数组。');
  for (const rule of rules) {
    if (!rule || !label(rule.name) || rule.when !== undefined && !(label(rule.when) || Array.isArray(rule.when) && rule.when.length > 0 && rule.when.length <= 30 && rule.when.every(label)) || !Array.isArray(rule.actions) || rule.actions.length > 30 || !Array.isArray(rule.expect) || !rule.expect.length || rule.expect.length > 30) throw new Error('规则须包含 name、actions 和非空 expect，可选 when（字符串或字符串数组，全部满足）。');
    if (rule.kind !== undefined && !['property', 'invariant'].includes(rule.kind)) throw new Error('kind 只能是 property 或 invariant。');
    if (rule.kind === 'invariant' && rule.actions.length) throw new Error('invariant 只允许断言，actions 必须为空。');
    if (rule.probability !== undefined && (typeof rule.probability !== 'number' || !Number.isFinite(rule.probability) || rule.probability <= 0 || rule.probability > 1)) throw new Error('probability 须大于 0 且不超过 1。');
    if (rule.maxTries !== undefined && (!Number.isSafeInteger(rule.maxTries) || rule.maxTries < 1)) throw new Error('maxTries 须为正整数。');
    if (rule.kind === 'invariant' && (rule.probability !== undefined || rule.maxTries !== undefined)) throw new Error('invariant 每次都检查，不支持 probability/maxTries。');
    for (const action of rule.actions) {
      if (!action || !['tap', 'input', 'swipe', 'wait'].includes(action.type)) throw new Error('规则仅支持 tap、input、swipe、wait。');
      if (['tap', 'input'].includes(action.type) && !label(action.label)) throw new Error('tap/input 需要控件 label。');
      if (action.type === 'input' && (typeof action.text !== 'string' || action.text.length > 5000)) throw new Error('input.text 无效。');
      if (action.type === 'swipe' && !['up', 'down', 'left', 'right'].includes(action.direction)) throw new Error('swipe.direction 无效。');
      if (action.type === 'wait' && (!Number.isInteger(action.ms) || action.ms < 0 || action.ms > 10000)) throw new Error('wait.ms 须为 0–10000。');
    }
    for (const check of rule.expect) if (!check || !label(check.label) || typeof check.present !== 'boolean') throw new Error('expect 需要 label 和布尔值 present。');
  }
  return rules;
}
export async function element(client: WdaClient, name: string): Promise<string | undefined> {
  const value = JSON.stringify(name);
  const found = await client.session<any[]>('/elements', 'POST', { using: 'predicate string', value: `visible == true AND (label == ${value} OR name == ${value} OR value == ${value})` });
  return found[0]?.['element-6066-11e4-a52e-4f735466cecf'] || found[0]?.ELEMENT;
}
export async function swipe(client: WdaClient, direction: string, area?: number[]) {
  const size = await client.session<{ width: number; height: number }>('/window/size');
  const vertical = direction === 'up' || direction === 'down';
  const bounds = area || DEFAULT_SWIPE_AREA;
  const x = (ratio: number) => size.width * (bounds[0] + (bounds[2] - bounds[0]) * ratio) / 1000;
  const y = (ratio: number) => size.height * (bounds[1] + (bounds[3] - bounds[1]) * ratio) / 1000;
  const start = { x: x(vertical ? .5 : direction === 'left' ? .8 : .2), y: y(vertical ? direction === 'up' ? .8 : .2 : .5) };
  const end = { x: vertical ? start.x : x(direction === 'left' ? .2 : .8), y: vertical ? y(direction === 'up' ? .2 : .8) : start.y };
  await client.session('/actions', 'POST', { actions: [{ type: 'pointer', id: 'finger', parameters: { pointerType: 'touch' }, actions: [
    { type: 'pointerMove', duration: 0, x: Math.round(start.x), y: Math.round(start.y) }, { type: 'pointerDown', button: 0 },
    { type: 'pointerMove', duration: 400, x: Math.round(end.x), y: Math.round(end.y) }, { type: 'pointerUp', button: 0 },
  ] }] });
}

export async function tapBox(client: WdaClient, box: number[], holdMs = 0) {
  const size = await client.session<{ width: number; height: number }>('/window/size');
  const x = Math.round((box[0] + box[2]) / 2000 * size.width), y = Math.round((box[1] + box[3]) / 2000 * size.height);
  await client.session('/actions', 'POST', { actions: [{ type: 'pointer', id: 'finger', parameters: { pointerType: 'touch' }, actions: [
    { type: 'pointerMove', duration: 0, x, y }, { type: 'pointerDown', button: 0 }, ...(holdMs ? [{ type: 'pause', duration: holdMs }] : []), { type: 'pointerUp', button: 0 },
  ] }] });
}
export async function executeExploreAction(client: WdaClient, action: ExploreAction) {
  if (action.type === 'swipe') return swipe(client, action.direction, action.area);
  await tapBox(client, action.box, action.type === 'longPress' ? 800 : 0);
  if (action.type !== 'input') return;
  const focused = await client.session<any>('/element/active');
  const id = focused?.['element-6066-11e4-a52e-4f735466cecf'] || focused?.ELEMENT;
  if (!id) throw new Error('输入探索未找到当前焦点控件。');
  const route = `/element/${encodeURIComponent(id)}`;
  const kind = await client.session<string>(`${route}/attribute/type`);
  if (!/TextField|TextView/.test(kind) || /SecureTextField/.test(kind)) throw new Error('输入探索的焦点不是可安全填写的文本控件。');
  if (action.expectedResource !== undefined) {
    if (kind !== action.kind) throw new Error('业务验证的输入焦点与目标字段类型不符。');
    if (action.expectedResource && await client.session<string>(`${route}/attribute/name`) !== action.expectedResource) {
      throw new Error('业务验证的输入焦点与目标字段标识不符。');
    }
  }
  await client.session(`${route}/clear`, 'POST', {});
  await client.session(`${route}/value`, 'POST', { value: [...action.text] });
  // The keyboard stays on screen after a WDA value set. Exploration snapshots
  // hide the keyboard subtree, so controls underneath it keep their old boxes
  // and a later tap can land on the dictation key instead. That opens the
  // system "Enable Dictation?" alert and pulls the target app out of focus.
  // Hide the keyboard before the next observation or action is chosen.
  try { await client.session('/wda/keyboard/dismiss', 'POST', {}); } catch { /* Keyboard may already be hidden. */ }
}
