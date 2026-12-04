import { randomInt } from 'node:crypto';
import type { ExploreAction } from './exploration';
import type { UiNode, UiScope, UiSnapshot } from './ios-ui';
import type { ExplorationCrudStep } from '../shared/exploration';

type Control = ExplorationCrudStep | 'confirm';
type Phase = 'seek' | 'create-form' | 'create-saved' | 'edit' | 'edit-form' | 'edit-saved' | 'delete' | 'delete-result' | 'done';
const phaseLabels: Record<Phase, string> = {
  seek: '寻找新建入口', 'create-form': '填写新建表单', 'create-saved': '确认新建记录已保存', edit: '定位测试记录的编辑入口',
  'edit-form': '填写编辑表单', 'edit-saved': '确认修改已保存', delete: '定位测试记录的删除入口', 'delete-result': '确认测试记录已删除', done: '完成验证'
};
const words: Record<Control, RegExp> = {
  create: /^(?:(?:新建|新增|添加|创建|发布|发表|撰写)[\u4e00-\u9fff]{0,10}|[+＋]|(?:new|add|create|compose|post|write|plus)(?: [a-z]+){0,3})$/i,
  save: /^(?:(?:保存|提交|完成)[\u4e00-\u9fff]{0,10}|(?:save|submit|done|apply)(?: [a-z]+){0,3})$/i,
  edit: /^(?:(?:编辑|修改|更改|修订)[\u4e00-\u9fff]{0,8}|(?:edit|modify|change|update)(?: [a-z]+){0,3})$/i,
  delete: /^(?:(?:删除|移除|删掉|去除)[\u4e00-\u9fff]{0,8}|(?:delete|remove)(?: [a-z]+){0,3})$/i,
  confirm: /^(?:(?:确定|确认|好的)[\u4e00-\u9fff]{0,8}|(?:ok|okay|confirm|yes|sure)(?: [a-z]+){0,3})$/i
};
const identifierWords: Record<Control, RegExp> = {
  create: /\b(add|new|create|compose|post|plus)\b/i, save: /\b(save|submit|done|apply)\b/i,
  edit: /\b(edit|modify|change|update)\b/i, delete: /\b(delete|remove)\b/i, confirm: /\b(confirm|ok|yes)\b/i
};
const negative = /^(?:取消|撤销|返回|关闭|放弃|稍后|不保存|不许|否)|\b(?:cancel|dismiss|back|close|never|later)\b/i;
const sensitive = /退出登录|注销|登出|重置|清空|删除全部|全部删除|恢复初始|密码|验证码|立即支付|确认支付|立即购买|立即转账|\b(?:log out|logout|sign out|signout|delete all|remove all|clear all|reset|password|passwd|otp|pay now|checkout now|confirm payment)\b/i;
const excludedField = /密码|验证码|账号|账户|邮箱|电话|金额|价格|搜索|日期|时间|\b(?:password|pin|otp|user ?name|account|email|phone|amount|price|search|date|time|number|url)\b/i;
const modalKind = /Alert|Sheet|Popover/;
const listBoundary = /ScrollView|Table|CollectionView|Window|Application|NavigationBar|TabBar|List/;
const enabled = (node: UiNode) => node.enabled !== false;
const editable = (node: UiNode) => /TextField|TextView/.test(node.kind);
const label = (value: string) => value.trim().replace(/[：:…!！?？.。]+$/, '');
const identifier = (value: string) => value.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[._/-]+/g, ' ');
const candidates = (node: UiNode) => [label(node.description), label(node.text), label(identifier(node.resource))];
const control = (node: UiNode, action: Control) => {
  const values = candidates(node);
  return enabled(node) && node.clickable && !editable(node) &&
    !values.some(value => negative.test(value) || sensitive.test(value)) &&
    (values.some(value => words[action].test(value)) || identifierWords[action].test(values[2]));
};
const modal = (node: UiNode) => node.ancestors?.find(scope => modalKind.test(scope.kind));
const inScope = (node: UiNode, scope: UiScope) => node.ancestors?.some(ancestor => ancestor.id === scope.id);
const nodeName = (node: UiNode) => node.description || node.text || node.resource || node.kind;
const fieldKey = (node: UiNode) => node.resource || node.description || `${node.kind}:${node.box.join(',')}`;
const empty = (node: UiNode) => !node.text.trim() || node.text.trim() === node.description.trim() || /^(?:例如[：:]|请?输入|请?填写|enter |type )/i.test(node.text.trim());
const hasMarker = (node: UiNode, marker: string) => node.text.trim() === marker || node.description.trim() === marker;
const makeMarker = () => 'AT' + new Date().toISOString().slice(0, 19).replace(/\D/g, '') + String(randomInt(100000)).padStart(5, '0');
const waitLimit = 12;

function tap(node: UiNode): ExploreAction {
  return { id: `crud-tap:${node.id}`, type: 'tap', label: nodeName(node), kind: node.kind, box: node.box };
}

class Screen {
  readonly fields: UiNode[];
  readonly controls: UiNode[];
  readonly nodes: UiNode[];
  readonly modalNodes: UiNode[];
  readonly listKey?: string;

  constructor(snapshot: UiSnapshot) {
    this.nodes = snapshot.nodes;
    this.modalNodes = this.nodes.filter(node => modal(node));
    this.fields = this.nodes.filter(node => enabled(node) && editable(node) && !/SecureTextField/.test(node.kind) && !excludedField.test(candidates(node).join(' ')));
    this.controls = this.nodes.filter(node => this.modalNodes.length ? modal(node) : !modal(node));
    const create = this.buttons('create').filter(node => !modal(node));
    if (create.length) this.listKey = JSON.stringify(create.map(node => [node.resource, label(nodeName(node))]).sort());
  }
  buttons(action: Control) { return this.controls.filter(node => control(node, action)); }
  record(marker: string) {
    return this.nodes.find(node => /StaticText|Cell|Button|Link/.test(node.kind) && !editable(node) && !modal(node) && hasMarker(node, marker));
  }
  formTitle(action: 'create' | 'edit') {
    return this.nodes.some(node => /StaticText|NavigationBar/.test(node.kind) && !modal(node) &&
      !node.ancestors?.some(scope => /Button|Link/.test(scope.kind)) && words[action].test(label(nodeName(node))));
  }
  recordAction(marker: string, action: 'edit' | 'delete', details: boolean) {
    const record = this.record(marker);
    if (!record || this.modalNodes.length || this.fields.some(field => hasMarker(field, marker))) return;
    const candidates = this.buttons(action);
    const exact = candidates.filter(node => new RegExp(`(?:^|[^a-z0-9])${marker}(?:$|[^a-z0-9])`, 'i').test(nodeName(node)));
    if (exact.length === 1) return exact[0];
    for (const scope of record.ancestors || []) {
      if (listBoundary.test(scope.kind) || /\b(list|table|scroll|root|screen)\b/i.test(identifier(scope.resource))) break;
      if (this.buttons('create').some(node => inScope(node, scope))) break;
      const edits = this.buttons('edit').filter(node => inScope(node, scope));
      const deletes = this.buttons('delete').filter(node => inScope(node, scope));
      if (edits.length === 1 && deletes.length === 1) return action === 'edit' ? edits[0] : deletes[0];
    }
    if (details && !this.listKey && !this.fields.length && candidates.length === 1) return candidates[0];
  }
  confirm(action: 'save' | 'delete', marker: string) {
    const promptPattern = action === 'save' ? /保存|提交|\b(save|submit)\b/i : /删除|移除|\b(delete|remove)\b/i;
    for (const node of [...this.buttons(action), ...this.buttons('confirm')]) {
      const scope = modal(node);
      if (!scope) continue;
      const prompt = this.modalNodes.filter(item => item.id !== node.id && !item.clickable && inScope(item, scope)).map(nodeName).join(' ');
      if (sensitive.test(prompt) || /错误|失败|必填|请输入|failed|error|required/i.test(prompt)) continue;
      const named = /[「『“][^」』”]+[」』”]|\bAT\d{19}E?\b/.test(prompt);
      if ((prompt.includes(marker) || !named) && promptPattern.test(prompt)) return node;
    }
  }
}

// One marked record establishes the evidence for all four steps of the rule.
export class CrudGuide {
  readonly marker = makeMarker();
  private readonly edited = this.marker + 'E';
  private phase: Phase = 'seek';
  private originalList?: string;
  private written = new Set<string>();
  private markerField?: string;
  private waits = 0;
  private scrolls = 0;
  private confirmed = false;
  private details = false;
  private missingSince?: number;
  reason?: string;

  get guiding() { return this.phase !== 'seek' && this.phase !== 'done'; }
  get pendingDeletion() { return this.phase === 'delete-result'; }

  private move(phase: Phase) {
    this.phase = phase;
    this.waits = 0;
    this.scrolls = 0;
    this.confirmed = false;
    this.details = false;
    this.written.clear();
  }
  abandon(reason = phaseLabels[this.phase]) {
    if (!this.guiding) return;
    this.reason = reason;
    this.move('done');
  }
  private wait() {
    if (++this.waits <= waitLimit) return null;
    this.abandon();
    return undefined;
  }

  observe(snapshot: UiSnapshot, now = Date.now()): ExplorationCrudStep[] {
    if (!['create-saved', 'edit-saved', 'delete-result'].includes(this.phase)) return [];
    const screen = new Screen(snapshot);
    if (this.phase === 'delete-result') {
      const missing = !screen.modalNodes.length && !!this.originalList && screen.listKey === this.originalList && !screen.record(this.edited) && !screen.record(this.marker);
      if (!missing) this.missingSince = undefined;
      else if (this.missingSince === undefined) this.missingSince = now;
      else if (now - this.missingSince >= 50) { this.move('done'); return ['delete']; }
      return [];
    }
    const creating = this.phase === 'create-saved', marker = creating ? this.marker : this.edited;
    if (screen.modalNodes.length || !screen.record(marker) || screen.fields.some(field => hasMarker(field, marker))) return [];
    if (!screen.listKey && !screen.recordAction(marker, 'edit', true)) return [];
    this.originalList ||= screen.listKey;
    this.move(creating ? 'edit' : 'delete');
    this.details = !screen.listKey;
    return creating ? ['create', 'save'] : ['edit'];
  }

  next(snapshot: UiSnapshot): ExploreAction | null | undefined {
    if (this.phase === 'done') return;
    const screen = new Screen(snapshot);
    if (this.phase === 'seek') {
      if (screen.modalNodes.length) return;
      const entry = screen.buttons('create')[0];
      if (entry && !screen.fields.length) {
        this.originalList = screen.listKey;
        this.move('create-form');
        return tap(entry);
      }
      if (!screen.formTitle('create') || !screen.fields.length || !screen.fields.every(empty)) return;
      this.move('create-form');
    }
    if (this.phase === 'create-form' || this.phase === 'edit-form') {
      if (screen.modalNodes.length) return this.wait();
      const creating = this.phase === 'create-form';
      if (creating && !this.written.size && !screen.formTitle('create') && !screen.buttons('save').length) return this.wait();
      const marker = creating ? this.marker : this.edited;
      const fields = creating ? screen.fields.filter(empty) : screen.fields.filter(node => hasMarker(node, this.marker));
      const field = fields.filter(node => !this.written.has(fieldKey(node))).sort((a, b) =>
        Number(/标题|名称|title|name/i.test(nodeName(b))) - Number(/标题|名称|title|name/i.test(nodeName(a))))[0];
      if (field) {
        const key = fieldKey(field);
        if (!this.written.size && creating) this.markerField = key;
        const text = !creating || key === this.markerField ? marker : marker + ' 内容';
        this.written.add(key);
        return { id: `crud-input:${field.id}`, type: 'input', label: nodeName(field), box: field.box, kind: field.kind, text, expectedResource: field.resource };
      }
      if (this.written.size) {
        const save = screen.buttons('save')[0] || screen.buttons('confirm')[0];
        if (save) { this.move(creating ? 'create-saved' : 'edit-saved'); return tap(save); }
        const area = snapshot.scrollAreas?.[0];
        if (area && this.scrolls++ < 2) return { id: 'crud-scroll', type: 'swipe', direction: 'up', area };
      }
      return this.wait();
    }
    if (this.phase === 'edit' || this.phase === 'delete') {
      const editing = this.phase === 'edit', marker = editing ? this.marker : this.edited;
      const button = screen.recordAction(marker, this.phase, this.details);
      if (button) { this.move(editing ? 'edit-form' : 'delete-result'); return tap(button); }
      const record = screen.record(marker);
      if (record?.clickable && /Cell|Button|Link/.test(record.kind) && !this.details && !screen.modalNodes.length) {
        this.details = true;
        return tap(record);
      }
      return this.wait();
    }
    const deleting = this.phase === 'delete-result';
    const confirm = !this.confirmed && screen.confirm(deleting ? 'delete' : 'save', this.phase === 'create-saved' ? this.marker : this.edited);
    if (confirm) { this.confirmed = true; return tap(confirm); }
    return this.wait();
  }
}
