import type { SecurityFinding, SecurityScan, SecuritySeverity } from '../shared/types';

type JsonObject = Record<string, unknown>;

function object(value: unknown): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('ZAP 报告结构无效。请选择 Traditional JSON Report。');
  return value as JsonObject;
}

function text(value: unknown, limit = 4000) {
  if (typeof value !== 'string') return '';
  return value.slice(0, limit)
    .replace(/<\s*br\s*\/?\s*>|<\s*\/\s*(p|li|div)\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(?:lt|gt|amp|quot|apos|#39|nbsp);/g, entity => ({ '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&apos;': "'", '&#39;': "'", '&nbsp;': ' ' })[entity]!)
    .replace(/https?:\/\/[^\s<>"']+/gi, url => target(url) || '[地址已省略]')
    .trim();
}

function target(value: unknown, base?: string) {
  if (typeof value !== 'string' || value.length > 4096 || (!base && !/^https?:\/\//i.test(value))) return '';
  try {
    const url = new URL(value, base || undefined);
    return ['http:', 'https:'].includes(url.protocol) ? `${url.origin}${url.pathname}` : '';
  } catch { return ''; }
}

function code(value: unknown) {
  return typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
}

const risks: Readonly<Record<string, SecuritySeverity>> = { '3': 'high', '2': 'warning', '1': 'low', '0': 'info' };
const confidences: Readonly<Record<string, string>> = { '0': '误报', '1': '低', '2': '中', '3': '高', '4': '已确认' };

export function parseZapReport(json: string): { metadata: NonNullable<SecurityScan['zapReport']>; findings: SecurityFinding[] } {
  let value: unknown;
  try { value = JSON.parse(json.replace(/^\uFEFF/, '')); } catch { throw new Error('无法解析 ZAP 报告。请选择有效的 UTF-8 JSON 文件。'); }
  const report = object(value);
  const version = text(report['@version'], 100);
  const generatedAt = text(report.created, 100) || text(report['@generated'], 100);
  if (!Array.isArray(report.site) || (!report.site.length && !version && !generatedAt)) throw new Error('找不到 ZAP 站点和告警。请从 ZAP 导出 Traditional JSON Report。');

  const findings: SecurityFinding[] = [];
  for (const entry of report.site) {
    const site = object(entry);
    if (!Array.isArray(site.alerts)) throw new Error('ZAP 报告中的站点缺少 alerts 列表。');
    const siteUrl = target(site['@name']);
    for (const row of site.alerts) {
      if (findings.length >= 20000) throw new Error('报告超过 20,000 条告警，请按站点拆分后导入。');
      const alert = object(row);
      const title = text(alert.alert, 240) || text(alert.name, 240);
      if (!title) throw new Error('ZAP 报告中有未命名的告警。');
      const confidenceCode = code(alert.confidence);
      const confidence = Object.hasOwn(confidences, confidenceCode) ? confidences[confidenceCode] : '';
      const remediation = text(alert.solution);
      const instances = Array.isArray(alert.instances) ? alert.instances : [];
      const evidence = new Set<string>();
      if (siteUrl) evidence.add(`站点：${siteUrl}`);
      const locationLimit = 100;
      for (const value of instances.slice(0, locationLimit)) {
        const instance = object(value);
        const url = target(instance.uri, siteUrl);
        if (!url) continue;
        const method = typeof instance.method === 'string' && /^[A-Z]{1,16}$/.test(instance.method) ? `${instance.method} ` : '';
        const parameter = text(instance.param, 128);
        evidence.add(`${method}${url}${parameter ? ` · 参数 ${parameter}` : ''}`);
      }
      if (instances.length > locationLimit) evidence.add(`原报告含 ${instances.length} 个实例，此处显示前 ${locationLimit} 个的去重位置。`);
      const rule = code(alert.alertRef || alert.pluginid);
      const cwe = code(alert.cweid);
      const risk = code(alert.riskcode);
      const references = [text(alert.reference)];
      if (/^[1-9]\d*$/.test(cwe)) references.unshift(`CWE-${cwe}`);
      if (/^\d+(?:-\d+)?$/.test(rule)) references.unshift(`ZAP 规则 ${rule}`);
      findings.push({
        id: `zap-${findings.length + 1}`, category: 'ZAP 告警', severity: Object.hasOwn(risks, risk) ? risks[risk] : 'unknown', title,
        description: [confidence && `置信度：${confidence}`, text(alert.desc), remediation && `修复建议：${remediation}`].filter(Boolean).join('\n\n'),
        evidence: [...evidence],
        references: references.filter(Boolean)
      });
    }
  }
  return { metadata: { siteCount: report.site.length, ...(generatedAt ? { generatedAt } : {}), ...(version ? { version } : {}) }, findings };
}
