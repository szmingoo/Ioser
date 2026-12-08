import { createHash } from 'node:crypto';
import type { UiSnapshot } from './ios-ui';
import { DoubleSarsa, reusePrior, probabilityOfNewTargets } from './double-sarsa';

// WDA state graph and frontier navigation with the Fastbot3 Double SARSA
// numerical policy adapted in double-sarsa.ts. No Android binaries are used.
export type ExploreAction = { id: string; type: 'tap' | 'longPress'; label: string; box: number[]; kind: string } | { id: string; type: 'input'; label: string; box: number[]; text: string; kind: string; expectedResource?: string } | { id: string; type: 'swipe'; direction: 'up' | 'down' | 'left' | 'right'; area?: number[] };
type ActionRecord = { action: ExploreAction; attempts: number; failures: number; reward: number; targets: Record<string, number> };
type StateRecord = { id: string; title: string; visits: number; actions: Map<string, ActionRecord> };
export type Observation = { id: string; actions: ExploreAction[] };
export function exploredControlKey(state: string, action: ExploreAction) {
  return action.type === 'swipe' ? action.area ? `${state}:scroll:${action.area.join(',')}` : undefined : `${state}:control:${action.kind}:${frame(action.box).join(',')}`;
}
export function describeAction(action: ExploreAction) {
  return action.type === 'swipe' ? `滑动：${action.direction}` : action.type === 'input' ? `输入：${action.label}` : `${action.type === 'longPress' ? '长按' : '点击'}：${action.label}`;
}
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);
const normalize = (value: string) => value.replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, '<time>').replace(/\s+/g, ' ').trim().slice(0, 150);
// A date picker rewrites its cells on every tap ("12月17日 星期四" -> "12月25日 星期五").
// If those labels reach the state hash, each day looks like a brand-new screen:
// stateCount climbs, eventsWithoutNewScreen stays at 0, and exploration spins
// inside the calendar until the timer expires. Collapse calendar text so a day
// change produces the same page state.
const stateText = (value: string) => normalize(value)
  .replace(/\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日/g, '<date>')
  .replace(/\d{4}\s*年\s*\d{1,2}\s*月/g, '<date>')
  .replace(/\d{1,2}\s*月\s*\d{1,2}\s*日/g, '<date>')
  .replace(/\d{1,2}\s*月/g, '<month>')
  .replace(/星期[一二三四五六日天]/g, '<weekday>')
  .replace(/周[一二三四五六日天]/g, '<weekday>');
// Destructive / environment-resetting controls must never be tapped by pure
// exploration (the CRUD guide has its own guard, but the random explorer did not).
const destructiveLabel = /恢复初始|重置数据|清空数据|删除全部|全部删除|移除全部|恢复出厂|清除数据|退出登录|注销账号|delete all|reset all/i;
// A calendar day cell, e.g. "12月17日" / "12月17日 星期四". "2026年10月5日" is a
// month-title button and is intentionally excluded (negative lookbehind on 年).
const dateCellLabel = /(?:^|[^\d年])\d{1,2}\s*月\s*\d{1,2}\s*日/;
// On a calendar sheet the month title and previous/next arrows are navigation of
// the picker itself, not independent app controls. Following them multiplies the
// date (2026-12 -> 2049-02) and keeps the explorer inside the sheet. Buttons that
// close or submit the sheet (取消/返回/确定/保存) must stay explorable so the
// explorer can leave the calendar.
const calendarExitLabel = /取消|返回|确定|确认|保存|完成|关闭|dismiss|close|cancel|back|done|confirm|save/i;
// Both the collapsed picker (XCUIElementTypeDatePicker) and the collapsed day
// grid ("选择日期") belong to the one date control. A tap on either counts as
// the single allowed interaction; swipes are excluded so they are filtered by
// the calendar-sheet rule below instead.
const isDateControl = (action: ExploreAction) => action.type !== 'swipe' && /DateCell|DatePicker/.test(action.kind);
const frame = (box: number[]) => box.map(value => Math.round(value / 10));

export function snapshotKey(snapshot: UiSnapshot) {
  // Editable values, clock changes and calendar cells must not manufacture new page states.
  return hash(snapshot.nodes.map(node => [node.kind, stateText(/TextField|TextView/.test(node.kind) ? node.description : node.text || node.description), stateText(node.resource), frame(node.box), node.enabled !== false]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b), 'en')));
}
export function possibleActions(snapshot: UiSnapshot): ExploreAction[] {
  const actions = new Map<string, ExploreAction>();
  // A calendar sheet has a grid of at least seven day cells. In that sheet the
  // month title and the < / > arrows are navigation of the picker itself; tapping
  // them one after another is what walked 2026-12 up to 2049-02. Expose only the
  // collapsed date action plus controls that close/submit the sheet.
  const dayCellCount = snapshot.nodes.filter(node => node.clickable && node.enabled !== false && dateCellLabel.test(normalize(node.description || node.text || node.resource || node.kind))).length;
  const calendarSheet = dayCellCount >= 7;
  for (const node of snapshot.nodes) {
    if (!node.clickable || node.enabled === false || /SecureTextField/.test(node.kind) || !/Button|Cell|Switch|Link|TabBar|TextField|Picker/.test(node.kind) || node.box.length !== 4) continue;
    const label = normalize(node.description || node.text || node.resource || node.kind);
    if (destructiveLabel.test(label)) continue;
    if (dateCellLabel.test(label)) {
      // Collapse ~42 day cells into a single "choose a date" action so the graph
      // does not treat each day as a separate control worth exploring.
      const id = hash(['tap', 'DateCell', '<date>']);
      if (!actions.has(id)) actions.set(id, { id, type: 'tap', label: '选择日期', box: [...node.box], kind: 'DateCell' });
      continue;
    }
    // Keep only exit/submit controls on a calendar sheet; everything else there
    // (month title, month/year arrows, weekday headers) is picker navigation.
    if (calendarSheet && /Button|Cell/.test(node.kind) && !calendarExitLabel.test(label)) continue;
    if (/TextField/.test(node.kind)) {
      const inputLabel = normalize(node.description || node.resource || node.kind);
      for (const text of ['Ioser123', '自动化测试', 'user@example.test']) {
        const id = hash(['input', node.kind, inputLabel, node.resource, frame(node.box), text]);
        actions.set(id, { id, type: 'input', label: inputLabel, text, box: [...node.box], kind: node.kind });
      }
      continue;
    }
    const id = hash(['tap', node.kind, label, normalize(node.resource), frame(node.box)]);
    actions.set(id, { id, type: 'tap', label, box: [...node.box], kind: node.kind });
    if (/Cell/.test(node.kind)) {
      const longId = hash(['longPress', node.kind, label, node.resource, frame(node.box)]);
      actions.set(longId, { id: longId, type: 'longPress', label, box: [...node.box], kind: node.kind });
    }
  }
  // A UIDatePicker exposes itself as a scroll area. Swiping it does not explore
  // the app — it just pages the month/year and manufactures new states, which is
  // what walked the calendar from 2026-12 to 2040-11. On a calendar sheet we
  // keep only the tap actions above (date + close controls), no swipes.
  if (!calendarSheet) {
    // Include every discovered scroll region, including horizontal tabs/carousels.
    // A bounded central gesture remains available for custom-drawn screens.
    const areas = snapshot.scrollAreas?.length ? snapshot.scrollAreas.slice(0, 8) : [undefined];
    for (const area of areas) for (const direction of ['up', 'down', 'left', 'right'] as const) {
      const id = hash(['swipe', direction, area && frame(area)]);
      actions.set(id, { id, type: 'swipe', direction, ...(area ? { area: [...area] } : {}) });
    }
  }
  return [...actions.values()];
}

export class ExplorationGraph {
  private states = new Map<string, StateRecord>();
  private transitions = new Map<string, { from: string; action: string; to: string; count: number }>();
  private randomState: number;
  private stepsSinceDiscovery = 0;
  private sameStateSteps = 0;
  private limited = false;
  private learning: DoubleSarsa;
  private totalVisits = 0;
  private reuse = new Map<string, Record<string, number>>();
  private dateControlUsed = false;
  constructor(public seed: number, private maxStates = 2000, private maxEdges = 20000) { this.randomState = seed >>> 0; this.learning = new DoubleSarsa(() => this.random()); }
  private random() {
    // Mulberry32, with the seed persisted alongside each real operation trace.
    this.randomState = (this.randomState + 0x6D2B79F5) >>> 0;
    let value = this.randomState; value = Math.imul(value ^ value >>> 15, value | 1); value ^= value + Math.imul(value ^ value >>> 7, value | 61);
    return ((value ^ value >>> 14) >>> 0) / 4294967296;
  }
  observe(snapshot: UiSnapshot): Observation {
    const id = snapshotKey(snapshot);
    // Date pickers must be exercised at most once per session: a single tap is
    // enough to prove the control works, and repeated taps only rewind the
    // calendar. Hide the action from every state once it has been taken.
    const actions = this.dateControlUsed ? possibleActions(snapshot).filter(action => !isDateControl(action)) : possibleActions(snapshot);
    let state = this.states.get(id);
    if (!state) {
      if (this.states.size >= this.maxStates) { this.limited = true; return { id, actions }; }
      const title = snapshot.nodes.filter(node => !node.clickable && !/TextField|TextView/.test(node.kind)).map(node => normalize(node.text || node.description)).filter(Boolean).slice(0, 2).join(' · ') || 'Page State';
      state = { id, title, visits: 0, actions: new Map() }; this.states.set(id, state); this.stepsSinceDiscovery = 0;
    }
    state.visits++; this.totalVisits++;
    for (const action of actions) if (!state.actions.has(action.id)) state.actions.set(action.id, { action, attempts: 0, failures: 0, reward: 0, targets: { ...this.reuse.get(`${id}:${action.id}`) } });
    return { id, actions };
  }
  choose(current: Observation): { action: ExploreAction; reason: string } {
    const state = this.states.get(current.id);
    if (!state || !current.actions.length) throw new Error('当前页面没有可用的探索动作，或状态图达到数量上限。');
    const available = current.actions.map(action => state.actions.get(action.id)!);
    const selected = (action: ExploreAction, reason: string) => { this.learning.advance(`${current.id}:${action.id}`, this.totalVisits); return { action, reason }; };
    // Try each currently available event before replaying an already tried one.
    const untried = available.filter(record => record.attempts === 0);
    const novel = untried.filter(record => !Object.keys(record.targets).length);
    const candidates = novel.length ? novel : untried;
    if (candidates.length) return selected(candidates[Math.floor(this.random() * candidates.length)].action, novel.length ? '优先模型中未探索动作' : '复核历史模型动作');
    const navigation = this.frontier(current);
    if (navigation) return selected(navigation, '沿已验证转移前往未探索路径');
    const keys = available.map(record => `${current.id}:${record.action.id}`);
    const key = this.learning.choose(keys, key => { const record = available[keys.indexOf(key)]; return record.failures / Math.max(1, record.attempts); });
    return selected(available[keys.indexOf(key)].action, 'Double SARSA 双 Q 表与 Gumbel 采样');
  }
  private frontier(current: Observation): ExploreAction | undefined {
    const queue: { id: string; first?: ExploreAction }[] = [{ id: current.id }], seen = new Set([current.id]);
    const available = new Set(current.actions.map(action => action.id));
    for (let index = 0; index < queue.length; index++) {
      const item = queue[index], state = this.states.get(item.id);
      if (!state) continue;
      if (item.first && [...state.actions.values()].some(action => action.attempts === 0)) return item.first;
      for (const record of state.actions.values()) {
        if (!record.attempts || record.failures / record.attempts > .5 || !item.first && !available.has(record.action.id)) continue;
        const targets = Object.entries(record.targets).filter(([target]) => target !== item.id && this.states.has(target)).sort((a, b) => b[1] - a[1]);
        // Replan after every observed event; do not blindly replay a long path.
        for (const [target] of targets) {
          if (seen.has(target)) continue;
          seen.add(target); queue.push({ id: target, first: item.first || record.action });
        }
      }
    }
  }
  record(from: Observation, action: ExploreAction, to?: Observation, failed = false) {
    const state = this.states.get(from.id), record = state?.actions.get(action.id);
    if (!record) return;
    if (isDateControl(action) && !failed && to) this.dateControlUsed = true;
    record.attempts++; this.stepsSinceDiscovery++;
    if (failed || !to) { record.failures++; record.reward -= 1; this.sameStateSteps++; this.learning.record(`${from.id}:${action.id}`, -1); return; }
    // Fastbot3 reuse reward adapted from Android Activity to observed iOS state.
    // Apply loop/diversity tuning and state-action expectation before adding
    // this transition to the reuse counts.
    const visited = new Set(this.states.keys());
    const probability = probabilityOfNewTargets(record.targets, visited);
    const prior = reusePrior(record.targets, from.id, probability < .0001 ? 1 : probability);
    const destination = this.states.get(to.id);
    if (!destination) { this.limited = true; this.learning.record(`${from.id}:${action.id}`, 0); return; }
    const expectation = to.actions.reduce((sum, action) => {
      const record = destination.actions.get(action.id)!;
      return sum + (Object.keys(record.targets).length ? record.attempts ? .5 : 0 : 1) + probabilityOfNewTargets(record.targets, visited);
    }, 0);
    this.learning.record(`${from.id}:${action.id}`, prior / Math.sqrt(record.attempts + 1) + expectation / Math.sqrt(destination.visits + 1));
    const key = hash([from.id, action.id, to.id]);
    const edge = this.transitions.get(key);
    record.targets[to.id] = (record.targets[to.id] || 0) + 1;
    if (edge) edge.count++;
    else if (this.transitions.size < this.maxEdges) { this.transitions.set(key, { from: from.id, action: action.id, to: to.id, count: 1 }); this.stepsSinceDiscovery = 0; }
    else this.limited = true;
    const isNewState = this.states.get(to.id)?.visits === 1;
    record.reward += isNewState ? 3 : !edge && from.id !== to.id ? 1 : from.id === to.id ? -.25 : .1;
    this.sameStateSteps = from.id === to.id ? this.sameStateSteps + 1 : 0;
  }
  // True when the explorer keeps acting but never leaves the same state — e.g.
  // trapped in a date picker. Distinct from needsRecovery's discovery threshold,
  // which is also used by non-exploratory runs.
  stuck() { return this.sameStateSteps >= 8; }
  needsRecovery() { return this.sameStateSteps >= 12 || this.stepsSinceDiscovery >= 40; }
  boundary() { this.learning.boundary(this.totalVisits); }
  importReuse(value: unknown) {
    if (!value || typeof value !== 'object' || (value as any).version !== 1 || !Array.isArray((value as any).entries)) throw new Error('探索模型版本或格式无效');
    const entries = (value as any).entries;
    if (entries.length > 50000) throw new Error('探索模型过大');
    const validated = new Map<string, Record<string, number>>();
    for (const entry of entries) {
      if (!Array.isArray(entry) || !/^[a-f\d]{24}:[a-f\d]{24}$/.test(entry[0]) || !entry[1] || typeof entry[1] !== 'object' || Array.isArray(entry[1])) throw new Error('探索模型条目无效');
      const targets = Object.entries(entry[1]);
      if (targets.length > 2000 || targets.some(([key, count]) => !/^[a-f\d]{24}$/.test(key) || !Number.isSafeInteger(count) || (count as number) < 1)) throw new Error('探索模型转移无效');
      validated.set(entry[0], { ...entry[1] });
    }
    this.reuse = validated;
  }
  serializeReuse() {
    const entries = new Map(this.reuse);
    for (const state of this.states.values()) for (const record of state.actions.values()) if (Object.keys(record.targets).length) entries.set(`${state.id}:${record.action.id}`, record.targets);
    return { version: 1, entries: [...entries].slice(-50000) };
  }
  recovered() { this.boundary(); this.sameStateSteps = 0; this.stepsSinceDiscovery = 0; }
  stats() { return { stateCount: this.states.size, transitionCount: this.transitions.size, graphLimited: this.limited }; }
  serialize() { return { seed: this.seed, algorithm: 'UTG frontier + Fastbot3-derived N-step Double SARSA', learning: this.learning.serialize(), ...this.stats(), states: [...this.states.values()].map(state => ({ id: state.id, title: state.title, visits: state.visits, actions: [...state.actions.values()] })), transitions: [...this.transitions.values()] }; }
}
