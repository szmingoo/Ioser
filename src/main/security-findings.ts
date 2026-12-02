import { createHash } from 'node:crypto';
import type { SecurityFinding, SecuritySeverity } from '../shared/types';

export const securityText = (value: unknown): string => {
  const input = typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value ?? '');
  return input.replace(/<br\s*\/?\s*>/gi, '\n').replace(/<[^>]*>/g, '').replace(/&(?:lt|gt|amp|quot|#39);/g, entity => ({ '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&#39;': "'" })[entity]!).trim();
};
const severity = (value: unknown): SecuritySeverity => ({ high: 'high', critical: 'high', warning: 'warning', medium: 'warning', low: 'info', info: 'info', informational: 'info', good: 'secure', secure: 'secure' } as const)[String(value).toLowerCase()] || 'unknown';
export const securitySeverityLabels: Record<SecuritySeverity, string> = { high: '高风险', warning: '警告', low: '低风险', info: '提示', secure: '安全项', unknown: '待确认' };
const object = (value: any) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const list = (value: any): any[] => Array.isArray(value) ? value : [];
const machoTitles: Record<string, string> = {
  nx: '不可执行内存（NX）', pie: '位置无关可执行代码（PIE）', stack_canary: '栈保护（Stack Canary）', arc: '自动引用计数（ARC）',
  rpath: '运行时库搜索路径（RPATH）', code_signature: '代码签名', encrypted: '二进制加密', symbol: '调试符号',
};

export function securityFindings(report: any): SecurityFinding[] {
  if (!report || typeof report !== 'object' || typeof report.bundle_id !== 'string' || !report.bundle_id || !/^[a-f\d]{32}$/i.test(report.md5 || '')) throw new Error('MobSF 返回的 iOS 报告不完整或格式无效。');
  if (!report.binary_info?.arch || !Object.keys(object(report.macho_analysis)).length) throw new Error('MobSF 未完成主程序 Mach-O 分析，请查看服务端扫描日志。');
  const result: SecurityFinding[] = [];
  function add(category: string, key: string, level: unknown, title: unknown, description: unknown, evidence: unknown[] = [], references: unknown[] = []) {
    const detail = securityText(description), heading = securityText(title) || detail.split('\n')[0] || key;
    result.push({ id: createHash('sha256').update(`${category}:${key}`).digest('hex').slice(0, 20), category, severity: severity(level), title: heading.slice(0, 240), description: detail, evidence: evidence.map(securityText).filter(Boolean), references: references.map(securityText).filter(Boolean) });
  }
  const refs = (item: any) => [item.cwe, item.owasp, item['owasp-mobile'], item.owasp_mobile, item.masvs, item.ref];
  list(report.ats_analysis?.ats_findings).forEach((item, i) => add('ATS 网络配置', String(i), item.severity, item.issue || item.title, item.description));
  for (const [category, block] of [['二进制规则', report.binary_analysis], ['代码安全', report.code_analysis]] as const) {
    for (const [key, item] of Object.entries<any>(object(block?.findings || block))) {
      if (!item || typeof item !== 'object' || !('severity' in item || item.metadata)) continue;
      const meta = item.metadata || item;
      add(category, key, meta.severity, meta.title || key, item.detailed_desc || meta.description, Object.entries(object(item.files)).map(([file, lines]) => `${file}${lines ? `：${lines}` : ''}`), refs(meta));
    }
  }
  function macho(block: any, category: string, location: string) {
    for (const [key, item] of Object.entries<any>(object(block))) {
      if (!item || typeof item !== 'object' || !item.severity) continue;
      const simulatorSpecific = /(?:code_signature|encrypted|encryption|provision)/i.test(key);
      add(category, `${location}:${key}`, simulatorSpecific ? 'unknown' : item.severity, machoTitles[key] || key, item.description, [location, ...(simulatorSpecific ? [`Simulator 构建，发布包适用性待确认；MobSF 原始级别：${item.severity}`] : [])], refs(item));
    }
  }
  macho(report.macho_analysis, 'Mach-O 防护', report.macho_analysis.name || '主程序');
  list(report.dylib_analysis).forEach((item, i) => macho(item, '动态库防护', item.name || `动态库 ${i + 1}`));
  list(report.framework_analysis).forEach((item, i) => macho(item, 'Framework 防护', item.name || `Framework ${i + 1}`));
  for (const [permission, detail] of Object.entries<any>(object(report.permissions))) {
    add('隐私权限', permission, 'info', permission, [detail.info, detail.description, detail.reason, detail.status, '需结合应用功能核对必要性，权限声明本身不等同于漏洞。'].filter(Boolean).join('\n'));
  }
  list(report.file_analysis).forEach((item, i) => add('文件安全', String(i), item.severity, item.issue || item.finding, item.description || item.finding, list(item.files).map(file => typeof file === 'string' ? file : file.file_path || file.path || JSON.stringify(file))));
  list(report.secrets).forEach((item, i) => add('疑似敏感信息', String(i), 'warning', '疑似硬编码敏感信息', item, [], ['特征匹配需结合业务确认，不等同于已确认漏洞']));
  list(report.firebase_urls).forEach((item, i) => add('Firebase 配置', String(i), item.severity, item.title || item.description || 'Firebase 检查项', item.description, [item.url || item]));
  for (const [domain, detail] of Object.entries<any>(object(report.domains))) {
    if (detail.bad === 'yes' || detail.ofac === true) add('域名风险', domain, 'warning', domain, detail, [], ['域名情报匹配需复核，未进行运行时网络检测']);
  }
  list(report.trackers?.trackers).forEach((item, i) => add('跟踪组件', String(i), 'info', item.name || `跟踪组件 ${i + 1}`, item, [], ['静态特征匹配，不等同于已确认的隐私违规']));
  const rank: Record<SecuritySeverity, number> = { high: 0, warning: 1, unknown: 2, low: 3, info: 4, secure: 5 };
  return result.sort((a, b) => rank[a.severity] - rank[b.severity]);
}
