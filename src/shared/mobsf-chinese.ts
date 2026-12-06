import type { SecurityFinding } from './types';

// MobSF 的 iOS 报告里标题/描述常为英文，规则标识和 CWE/OWASP 编号也不能直接读懂。
// 这里把常见项翻译为中文，并按类别给证据、参考信息加说明，原始英文仍可在页面折叠核对。
type Translation = {
  pattern: RegExp;
  title: string;
  summary: string;
  original: string;
  evidenceLabel?: string;
};

const translations: Translation[] = [
  {
    pattern: /app transport security|\bATS\b|NSAllowsArbitraryLoads|NSExceptionDomains|allows arbitrary loads|insecure.*(?:http|url)|cleartext/i,
    title: '检测到 App Transport Security 例外或明文通信配置',
    summary: '被测构建允许特定域名使用 HTTP 或放宽证书校验。请核对例外域名是否仅限开发调试，并在发布构建中改为 HTTPS 和完整证书校验。',
    original: 'MobSF 检测到 App Transport Security 配置中存在明文通信或证书校验例外。这些例外会降低传输内容的机密性和防篡改能力，网络攻击者可能窃听或改写数据。',
    evidenceLabel: '涉及的配置项或域名'
  },
  {
    pattern: /get-task-allow|entitlement|provision|codesign|code signature|debug certificate|debug signed/i,
    title: '检测到 iOS 签名、权限声明或调试配置',
    summary: 'Simulator/开发构建常带有调试签名或 entitlements，不能直接当作发布包风险。请单独确认发布构建的签名身份、权限声明和调试许可。',
    original: 'MobSF 发现与代码签名、授权文件或调试权限相关的配置。开发或 Simulator 构建中出现这些项是常见现象，但发布包应去掉调试许可并收紧权限。',
    evidenceLabel: '签名或权限检查对象'
  },
  {
    pattern: /privacy manifest|required reason|NSPrivacy/i,
    title: '检测到隐私清单或必需理由 API',
    summary: '请核对隐私清单中声明的数据用途是否与实际使用一致，并确认必需理由 API 的填写符合 Apple 要求。',
    original: 'MobSF 检测到 iOS 隐私清单或必需理由 API 相关声明。该信息用于说明应用访问敏感数据的用途，声明不完整或与实现不一致会影响上架审核。',
    evidenceLabel: '隐私声明或 API 名称'
  },
  {
    pattern: /jailbreak|jailed device/i,
    title: '检测到越狱检查相关代码',
    summary: '请结合目标设备策略确认越狱检查的用途，以及检测到越狱后的处理逻辑是否会影响正常用户。',
    original: 'MobSF 在代码中匹配到识别设备是否已越狱的逻辑。此类检查本身不是漏洞，需要结合业务策略判断是否必要。'
  },
  {
    pattern: /hardcoded|hard-coded|secret|api[ _-]?key|password|credential/i,
    title: '疑似硬编码敏感信息',
    summary: '特征匹配发现了疑似密钥、口令或凭据，请先确认是否为测试占位值；真实凭据应从构建产物中移除并通过安全存储提供。',
    original: 'MobSF 在文件或字符串中匹配到疑似敏感信息。静态匹配可能出现误报，需结合文件用途和值的内容确认。',
    evidenceLabel: '命中特征或文件'
  },
  {
    pattern: /binary|mach-?o|symbol|encrypted|encryption|stack canary|\bPIE\b|\bNX\b|\bARC\b|rpath/i,
    title: 'Mach-O 二进制防护需要复核',
    summary: '请结合被测构建类型核对栈保护、PIE、NX、二进制加密和调试符号等选项。Simulator 构建的签名与加密结果不能直接代表发布包。',
    original: 'MobSF 检查了 Mach-O 二进制的编译保护和安全选项。部分检查依赖架构或构建方式，Simulator 包中的结果应标为待确认。',
    evidenceLabel: '检查对象与说明'
  },
  {
    pattern: /certificate pinning|trust manager|trusts all|allows all certificates|ssl|tls|x\.509/i,
    title: '证书或 TLS 配置需要复核',
    summary: '请检查证书验证逻辑、信任范围和 TLS 配置，避免接受任意证书导致中间人攻击。',
    original: 'MobSF 检测到与证书校验或 TLS 相关的配置，可能影响 HTTPS 连接的信任范围。',
    evidenceLabel: '涉及的配置项'
  },
  {
    pattern: /firebase|google service/i,
    title: 'Firebase 配置检查项',
    summary: '请核对 Firebase 配置是否属于被测应用，并检查相关服务的访问规则和敏感配置。',
    original: 'MobSF 在构建产物中发现了 Firebase 相关配置或地址。配置本身不必然是风险，需要结合服务规则判断。',
    evidenceLabel: '相关地址'
  },
  {
    pattern: /domain|ofac|bad reputation/i,
    title: '域名情报命中',
    summary: '静态扫描匹配到需要复核的域名。请结合业务白名单确认，MobSF 未进行运行时网络验证。',
    original: 'MobSF 将部分域名标记为需要复核。静态情报匹配不能直接证明应用访问过这些域名。',
    evidenceLabel: '命中域名'
  },
  {
    pattern: /tracker|analytics|advertis/i,
    title: '检测到第三方跟踪或分析组件',
    summary: '静态特征匹配发现第三方跟踪组件，请结合隐私政策和实际上报行为确认用途。',
    original: 'MobSF 在构建产物中匹配到第三方跟踪或分析组件。特征匹配本身不等同于隐私违规。',
    evidenceLabel: '组件名称'
  },
  {
    pattern: /file|storage|world.readable|world.writable/i,
    title: '文件安全需要复核',
    summary: '请核对相关文件的存储位置和访问权限，确认敏感数据不会被其他应用或进程读取。',
    original: 'MobSF 检测到与文件或存储相关的安全配置，需要结合文件路径和权限确认影响。',
    evidenceLabel: '相关文件与位置'
  },
  {
    pattern: /webview|java.?script interface/i,
    title: '检测到 WebView 安全相关配置',
    summary: '请核对网页来源、脚本权限及原生接口暴露范围，避免不可信网页调用本地能力。',
    original: 'MobSF 检测到 WebView 或 JavaScript 接口相关配置，需结合加载的网页来源确认风险。',
    evidenceLabel: '相关文件或配置'
  },
  {
    pattern: /AES|\bDES\b|cryptograph|\bECB\b|\bRSA\b|\bMD5\b|SHA-?1/i,
    title: '检测到加密或哈希用法',
    summary: '请核对算法、模式、密钥管理及具体用途，确认没有使用已不安全的算法或固定密钥。',
    original: 'MobSF 在代码中匹配到加密、哈希或密码学相关用法，需结合实现判断是否安全。',
    evidenceLabel: '相关文件与行号'
  },
  {
    pattern: /random number|insecure random/i,
    title: '检测到随机数生成相关用法',
    summary: '用于安全场景的随机值应由安全随机数生成器提供，避免使用可预测的随机源。',
    original: 'MobSF 检测到随机数生成相关代码，需确认其是否用于安全敏感场景。',
    evidenceLabel: '相关文件与行号'
  },
  {
    pattern: /log(?:ging|ged|s?)\b/i,
    title: '检测到日志输出相关代码',
    summary: '请检查发布包的日志是否可能输出账号、令牌或其他敏感信息。',
    original: 'MobSF 在代码中匹配到日志输出相关用法。',
    evidenceLabel: '相关文件与行号'
  },
  {
    pattern: /sql injection|raw sql|rawquery/i,
    title: '检测到 SQL 查询相关风险',
    summary: '请检查 SQL 查询是否使用参数绑定，避免拼接不可信输入。',
    original: 'MobSF 检测到直接执行 SQL 查询的代码，需确认查询参数来源与拼接方式。',
    evidenceLabel: '相关文件与行号'
  },
  {
    pattern: /permission|privacy/i,
    title: '隐私权限声明',
    summary: '权限声明本身不是漏洞。请结合应用功能核对必要性、使用时机和隐私说明是否一致。',
    original: 'MobSF 列出了应用声明的权限和用途。需要结合实际业务判断这些权限是否合理。',
    evidenceLabel: '权限说明'
  }
];

// MobSF 的 rule 字段是内部标识，直接展示没有意义。
const ruleNames: Record<string, string> = {
  app_transport_security: 'App Transport Security 例外配置',
  ats_misconfig: 'App Transport Security 配置不当',
  clear_text_traffic: '应用允许明文网络通信',
  get_task_allow: '开发构建带有调试许可',
  code_signature: '代码签名检查',
  signed_with_debug_certificate: '使用调试证书签名',
  privacy_manifest: '隐私清单声明',
  required_reason_api: '必需理由 API',
  jailbreak_detection: '越狱检测代码',
  hardcoded_secret: '疑似硬编码敏感信息',
  insecure_random: '不安全的随机数生成',
  log_output: '日志输出',
  sql_injection: 'SQL 注入风险',
  nx: '缺少不可执行内存保护',
  pie: '未启用位置无关可执行代码',
  stack_canary: '缺少栈保护',
  arc: '未启用自动引用计数',
  rpath: '存在运行时库搜索路径',
  encrypted: '二进制未加密',
  symbol: '包含调试符号'
};

const evidenceLabels: Record<string, string> = {
  'ATS 网络配置': '涉及的配置项或域名',
  '二进制规则': '相关文件与行号',
  '代码安全': '相关文件与行号',
  'Mach-O 防护': '检查对象与说明',
  '动态库防护': '检查对象与说明',
  'Framework 防护': '检查对象与说明',
  '隐私权限': '权限说明',
  '文件安全': '相关文件与位置',
  '疑似敏感信息': '命中特征或文件',
  'Firebase 配置': '相关地址',
  '域名风险': '命中域名',
  '跟踪组件': '组件名称'
};

const chinese = (value: string) => /[\u3400-\u9fff]/.test(value);
const english = (value: string) => /[a-z]/i.test(value);

function reference(value: string): string {
  const text = value.trim();
  if (!text) return text;
  if (/^cwe[-_ ]?\d+/i.test(text)) return `CWE 参考：${text}`;
  if (/^owasp(?:[-_ ]mobile)?/i.test(text)) return `OWASP Mobile 参考：${text}`;
  if (/^masvs/i.test(text)) return `MASVS 参考：${text}`;
  if (ruleNames[text]) return `MobSF 规则：${ruleNames[text]}`;
  if (chinese(text)) return `说明：${text}`;
  return `参考标识：${text}`;
}

function list(items: string[], label?: string) {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of items) {
    if (!item || seen.has(item)) continue;
    seen.add(item);
    result.push(item);
  }
  if (!result.length) return [];
  if (!label || label.endsWith('：')) return result;
  return [`${label}：`, ...result.map(item => `  · ${item}`)];
}

export function chineseMobSF(item: SecurityFinding) {
  const title = item.title || '';
  const description = item.description || '';
  const englishTitle = !chinese(title) && english(title);
  const englishDetail = !chinese(description) && english(description);
  if (!englishTitle && !englishDetail && !item.evidence.length && !item.references.length) return undefined;
  const translation = translations.find(({ pattern }) => pattern.test(`${title}\n${description}\n${item.category}`));
  const categoryHint = item.category === '隐私权限' ? '权限声明本身不是漏洞，请结合应用功能核对必要性。'
    : item.category === '疑似敏感信息' || item.category === '跟踪组件' || item.category === '域名风险'
      ? '静态特征匹配需结合业务确认，不等同于已确认漏洞。'
      : item.category === 'Mach-O 防护' || item.category === '动态库防护' || item.category === 'Framework 防护'
        ? 'Simulator 构建的签名与加密结果只作参考，发布构建需单独确认。'
        : undefined;
  const summary = translation?.summary || categoryHint
    || `MobSF 在「${item.category}」类别中记录了此项，请结合下方说明、证据和原始报告确认。`;
  const original = translation?.original || summary;
  const rawParts = [englishTitle ? title : '', englishDetail ? description : ''].filter(Boolean);
  const rawOriginal = rawParts.join('\n\n');
  return {
    title: englishTitle ? translation?.title || `${item.category}检查项` : title,
    summary,
    original,
    rawOriginal: rawOriginal && rawOriginal !== original ? rawOriginal : undefined,
    evidence: list(item.evidence, translation?.evidenceLabel || evidenceLabels[item.category] || '位置与证据'),
    references: item.references.map(reference)
  };
}
