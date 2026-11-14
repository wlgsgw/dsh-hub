/**
 * 反代健康 + 当前有效账号的交叉校验。
 * 面板上"现在是哪个号在吃积分"这个判断必须来自三个文件的比对，不能只看 hub 自己记的 activeUid。
 */
import { existsSync, readFileSync } from 'node:fs';
import { readJson, readTokenFile } from './switch.mjs';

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
  if (!existsSync(file)) return { file, present: false };
  const record = readJson(file);
  if (record === null) return { file, present: true, parseable: false };
  return {
    file,
    present: true,
    parseable: true,
    sub: record.sub ?? null,
    exp: record.exp ?? null,
    scannedAt: record.scannedAt ?? null,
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

/** true = 反代真的会用 token.json 里的号；false = 会触发重扫（≈2 分钟失败窗口）。 */
export function accountsAligned(proxyToken, snapshot) {
  if (!proxyToken.present || !snapshot.present) return false;
  if (typeof proxyToken.sub !== 'string' || typeof snapshot.uid !== 'string') return false;
  return proxyToken.sub === snapshot.uid;
}
