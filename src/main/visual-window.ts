import { XMLParser } from 'fast-xml-parser';
import { parseUiSnapshot, type UiSnapshot } from './ios-ui';

export interface VisualSnapshot extends UiSnapshot {
  window?: { appBounds: number[]; width: number; height: number };
  foregroundBundleId?: string;
  foregroundChanged?: boolean;
}

type Element = { $?: Record<string, string>; XCUIElementTypeWindow?: Element | Element[] };
function bounds(element?: Element) {
  const attrs = element?.$;
  if (!attrs || attrs.visible === 'false') return;
  const box = [Number(attrs.x), Number(attrs.y), Number(attrs.width), Number(attrs.height)];
  if (box.every(Number.isFinite) && box[2] > 0 && box[3] > 0) return box;
}

export function parseVisualSnapshot(xml: string): VisualSnapshot {
  const { nodes } = parseUiSnapshot(xml);
  const snapshot = { nodes: nodes.filter(node => !/SecureTextField/.test(node.kind)).slice(0, 1000) };
  const doc = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '', attributesGroupName: '$', parseAttributeValue: false }).parse(xml);
  const app: Element | undefined = (doc.AppiumAUT ?? doc).XCUIElementTypeApplication;
  const root = bounds(app);
  if (!root || root[0] !== 0 || root[1] !== 0) return snapshot;
  const windows = [app?.XCUIElementTypeWindow].flat().map(bounds).filter(value => value !== undefined);
  const [appBounds] = windows;
  if (!appBounds || windows.some(box => box.some((value, i) => value !== appBounds[i]))) return snapshot;
  const [x, y, w, h] = appBounds, [, , width, height] = root;
  if (x < 0 || y < 0 || x + w > width || y + h > height) return snapshot;
  return { ...snapshot, window: { appBounds: [x, y, x + w, y + h], width, height } };
}
