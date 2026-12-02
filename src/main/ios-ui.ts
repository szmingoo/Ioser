import { XMLParser } from 'fast-xml-parser';
import { WdaClient } from './wda';

export interface UiNode { id: number; text: string; description: string; resource: string; kind: string; box: number[]; clickable?: boolean; enabled?: boolean }
export interface UiSnapshot { nodes: UiNode[]; scrollAreas?: number[][] }
export function parseUiSnapshot(xml: string): UiSnapshot {
  const parsed = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '', attributesGroupName: '$', parseAttributeValue: false }).parse(xml);
  const elements: { kind: string; a: Record<string, string>; box: number[]; children: number[] }[] = [];
  function walk(value: any, kind = '', parent?: number) {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) { value.forEach(item => walk(item, kind, parent)); return; }
    let current = parent;
    if (value.$) {
      const a = value.$, box = [Number(a.x), Number(a.y), Number(a.x) + Number(a.width), Number(a.y) + Number(a.height)];
      if (box.every(Number.isFinite) && Number(a.width) > 0 && Number(a.height) > 0) {
        current = elements.length; elements.push({ kind, a, box, children: [] });
        if (parent !== undefined) elements[parent].children.push(current);
      }
    }
    for (const [key, child] of Object.entries(value)) if (key !== '$') walk(child, key, current);
  }
  walk(parsed);
  const root = elements.find(item => /Application/.test(item.kind)) || elements.find(item => /Window/.test(item.kind));
  if (!root) throw new Error('WDA 未返回有效应用窗口，无法确认当前页面。');
  const [left, top, right, bottom] = root.box;
  const normalize = (box: number[]) => box.map((v, index) => Math.max(0, Math.min(1000, Math.round((v - (index % 2 ? top : left)) / (index % 2 ? bottom - top : right - left) * 1000))));
  const visible = elements.filter(item => item.a.visible !== 'false' && item.box[0] < right && item.box[1] < bottom && item.box[2] > left && item.box[3] > top);
  if (visible.length > 10000) throw new Error('页面可访问性节点超过 10000，停止本次观察以避免截断后错误判断规则。');
  const visibleSet = new Set(visible), descriptions = new Map<number, string>();
  const descendantText = (index: number): string => {
    if (descriptions.has(index)) return descriptions.get(index)!;
    const item = elements[index];
    const text = !visibleSet.has(item) ? '' : String(item.a.label || (!/TextField|TextView/.test(item.kind) ? item.a.value || '' : '') || item.children.map(descendantText).filter(Boolean).join(' · ')).slice(0, 600);
    descriptions.set(index, text); return text;
  };
  const clickable = (kind: string) => /Button|TextField|TextView|Switch|Cell|Link|Picker/.test(kind);
  return {
    scrollAreas: visible.filter(item => /ScrollView|Table|CollectionView|Picker/.test(item.kind) && item.a.enabled !== 'false').map(item => normalize(item.box)),
    nodes: visible.filter(item => item.a.label || item.a.name || item.a.value || clickable(item.kind)).map((item, index) => ({
      id: index + 1, text: String(item.a.value || item.a.label || '').slice(0, 600), description: String(item.a.label || (clickable(item.kind) ? item.children.map(descendantText).filter(Boolean).join(' · ') : '') || item.a.name || '').slice(0, 600),
      resource: item.a.name || '', kind: item.kind, box: normalize(item.box), enabled: item.a.enabled !== 'false',
      clickable: clickable(item.kind),
    })),
  };
}
export async function captureUiSnapshot(client: WdaClient) {
  return parseUiSnapshot(await client.session<string>('/source'));
}
