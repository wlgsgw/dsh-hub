/**
 * 区域（region）：CN 与国际版 WorkBuddy 是两套独立部署，账号、积分、token 互不通用。
 *
 *   区域   站点                    API 基址                 copilot 上游
 *   cn     www.workbuddy.cn        www.workbuddy.cn         copilot.tencent.com
 *   intl   www.workbuddy.ai        www.workbuddy.ai         www.workbuddy.ai
 *   global www.codebuddy.ai        www.codebuddy.ai         www.codebuddy.ai
 *
 * 三者的 realm 路径、signin 路径、billing 路径完全一致，只有 host 不同，
 * 所以同一套 client 代码只要换 baseURL 就能同时支持两边。
 */

export const REGIONS = {
  cn: {
    id: 'cn',
    label: '中国大陆',
    short: 'CN',
    baseURL: 'https://www.workbuddy.cn',
    copilotBaseURL: 'https://copilot.tencent.com',
    loginCallback: 'https://www.workbuddy.cn/login/signin-callback',
    intlFlag: false,
  },
  intl: {
    id: 'intl',
    label: '国际版 WorkBuddy',
    short: 'INTL',
    baseURL: 'https://www.workbuddy.ai',
    copilotBaseURL: 'https://www.workbuddy.ai',
    loginCallback: 'https://www.workbuddy.ai/login/signin-callback',
    intlFlag: true,
  },
  global: {
    id: 'global',
    label: 'CodeBuddy 全球站',
    short: 'GLOBAL',
    baseURL: 'https://www.codebuddy.ai',
    copilotBaseURL: 'https://www.codebuddy.ai',
    loginCallback: 'https://www.codebuddy.ai/login/signin-callback',
    intlFlag: true,
  },
};

export const REGION_IDS = Object.keys(REGIONS);
export const DEFAULT_REGION = 'cn';

/** 容错解析：未知/空值一律回落到 cn，绝不因一个字段把账号弄丢。 */
export function normalizeRegion(value) {
  const id = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return REGION_IDS.includes(id) ? id : DEFAULT_REGION;
}

export function regionOf(id) {
  return REGIONS[normalizeRegion(id)];
}

/** 该区域的上游 API 配置，形状与 hub.json 的 api 段一致。 */
export function apiFor(regionId, fallbackTimeoutMs = 15000) {
  const region = regionOf(regionId);
  return { baseURL: region.baseURL, timeoutMs: fallbackTimeoutMs };
}

/** 从 token 或账号记录推断区域：显式字段优先，其次按签发方/域名猜。 */
export function inferRegion({ region, payload, baseURL } = {}) {
  if (typeof region === 'string' && REGION_IDS.includes(region)) return region;
  const issuer = typeof payload?.iss === 'string' ? payload.iss : '';
  const host = typeof baseURL === 'string' ? baseURL : '';
  const blob = issuer + ' ' + host;
  // 顺序必须是 global → intl → cn：codebuddy.ai 同样是 .ai 域名，
  // 先判 .ai 的话 global 永远落到 intl，推断结果再也不会有 'global'。
  if (/codebuddy\.ai\b/u.test(blob)) return 'global';
  if (/workbuddy\.ai\b|\.ai\b/u.test(blob)) return 'intl';
  if (/workbuddy\.cn\b|codebuddy\.cn\b|tencent\.com\b|\.cn\b/u.test(blob)) return 'cn';
  return DEFAULT_REGION;
}
