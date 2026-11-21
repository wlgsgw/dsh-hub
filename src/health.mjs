/**
 * 反代健康 + 当前有效账号的交叉校验。
 * 面板上"现在是哪个号在吃积分"这个判断必须来自三个文件的比对，不能只看 hub 自己记的 activeUid。
 *
 * 除了 token.sub === snapshot.uid（账号是不是同一个），还要比对"区域"：
 * CN token 配 codebuddy.ai 出网点时 sub 依然对得上，但每条请求都会 401，
 * 光比 sub 是看不出来的。
 */
import { existsSync, readFileSync } from 'node:fs';
import { readJson, readTokenFile } from './switch.mjs';

/* ---------- 区域判定：token 的 iss vs 反代出网点 ---------- */

/**
 * host/URL 片段 -> 'cn' | 'intl' | 'global' | null。
 * 顺序同 regions.mjs：codebuddy.ai 必须先判，否则 global 会被当成 intl。
 * 认不出来就返回 null（= unknown），绝不瞎猜成 cn。
 */
const HOST_REGION_RULES = [
  ['global', /codebuddy\.ai\b/u],
  ['intl', /workbuddy\.ai\b|\.ai\b/u],
  ['cn', /workbuddy\.cn\b|codebuddy\.cn\b|tencent\.com\b|\.cn\b/u],
];

export function hostRegion(value) {
  if (typeof value !== 'string' || value.length === 0) return null;
  for (const [region, pattern] of HOST_REGION_RULES) {
    if (pattern.test(value)) return region;
  }
  return null;
}

/**
 * 只解 JWT 的 mid 段（base64url → JSON），不联网、不校验签名：
 * 面板只需要 iss 里的 host，做不了也不需要做真伪校验。
 */
export function jwtPayload(token) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length < 2) return null;
  try {
    const normalized = parts[1].replace(/-/gu, '+').replace(/_/gu, '/');
    const payload = JSON.parse(Buffer.from(normalized, 'base64').toString('utf8'));
    return payload !== null && typeof payload === 'object' ? payload : null;
  } catch {
    return null;
  }
}

/** 两个"侧"：海外侧 = codebuddy.ai / workbuddy.ai，国内侧 = workbuddy.cn / tencent.com。 */
export function regionSide(region) {
  if (region === 'cn') return 'cn';
  if (region === 'intl' || region === 'global') return 'overseas';
  return null;
}

/**
 * true  = token 与出网点在同一侧，出网链路成立；
 * false = 跨侧（CN token + 海外出网点 / 海外 token + copilot.tencent.com），必然 401；
 * 'unknown' = token 不是 JWT、iss 缺失、或 /healthz 拿不到出网点。
 */
export function regionConsistent(proxyToken, upstreamBaseURL) {
  const tokenSide = regionSide(proxyToken?.tokenRegion ?? null);
  const upstreamSide = regionSide(hostRegion(upstreamBaseURL));
  if (tokenSide === null || upstreamSide === null) return 'unknown';
  return tokenSide === upstreamSide;
}

export async function proxyHealth(proxy) {
  try {
    const response = await fetch(`${proxy.baseURL}/healthz`, { signal: AbortSignal.timeout(4000) });
    const json = await response.json();
    return { up: true, ...json };
  } catch (error) {
    return { up: false, error: String(error?.message ?? error) };
  }
}

export function readProxyToken(pluginDir) {
  const file = readTokenFile(pluginDir);
  if (!existsSync(file)) return { file, present: false, tokenRegion: 'unknown' };
  const record = readJson(file);
  if (record === null) return { file, present: true, parseable: false, tokenRegion: 'unknown' };
  const payload = jwtPayload(record.token);
  const issuer = typeof payload?.iss === 'string' ? payload.iss : null;
  return {
    file,
    present: true,
    parseable: true,
    sub: record.sub ?? null,
    exp: record.exp ?? null,
    scannedAt: record.scannedAt ?? null,
    // 只外泄 iss 与区域，token 原文不进 /api/state
    iss: issuer,
    tokenRegion: hostRegion(issuer) ?? 'unknown',
  };
}

export function readSnapshot(snapshotFile) {
  const snapshot = readJson(snapshotFile);
  const primary = snapshot?.primary ?? null;
  return {
    file: snapshotFile,
    present: snapshot !== null,
    uid: primary?.uid ?? null,
    nickname: primary?.nickname ?? '',
    type: primary?.type ?? '',
    editionType: primary?.editionType ?? '',
    isPro: Boolean(primary?.isPro),
    savedAt: primary?.savedAt ?? null,
  };
}

/** true = 反代真的会用 token.json 里的号；false = 会触发重扫（≈2 分钟失败窗口）。只看账号，不看区域。 */
export function accountsAligned(proxyToken, snapshot) {
  if (!proxyToken.present || !snapshot.present) return false;
  if (typeof proxyToken.sub !== 'string' || typeof snapshot.uid !== 'string') return false;
  return proxyToken.sub === snapshot.uid;
}
