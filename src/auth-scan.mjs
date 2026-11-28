/**
 * 统一登录状态扫描：一次巡检本机所有能找到 WorkBuddy / CodeBuddy 登录态的地方。
 *
 * 与 codebuddy-scan.mjs 的区别：
 *   - codebuddy-scan 只读 CodeBuddy 的 vscdb，且会抛异常；
 *   - 这里把每个来源做成独立探针，单个失败不影响其他来源，返回统一结构。
 *
 * 来源（source id）：
 *   workbuddy-snapshot   ~/.workbuddy/storage/skeleton/account-snapshot.json   谁在用 WorkBuddy 客户端
 *   workbuddy-db         ~/.workbuddy/workbuddy.db sessions 表                客户端历史会话里带过的账号
 *   codebuddy-state      %APPDATA%/CodeBuddy/.../state.vscdb                  CodeBuddy 客户端登录态
 *   proxy-token          wb-proxy-plugin/logs/token.json                      反代当前在用的 token
 *   process-memory       wb-proxy-plugin/logs/mem-tokens.json                 最近一次内存扫描的全部 token（含新登录、还没入库的账号）
 *   hub-store            ~/.dsh/wb-hub/accounts.json                          hub 已入库账号
 *
 * 每个探针返回：
 *   { source, available, reason?, accounts: [{uid,nickname,region?,hasToken,exp?,expiresInH?,meta?}] }
 *
 * 只读：不写任何被扫描来源的文件。
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { codebuddyStatus, readCodebuddySession } from './codebuddy-scan.mjs';
import { decodeJwtPayload } from './store.mjs';

function readJsonLenient(path) {
  const text = readFileSync(path, 'utf8').replace(/^\uFEFF/u, '');
  return JSON.parse(text);
}

function expiresInHours(exp) {
  const n = Number(exp ?? 0);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(((n * 1000 - Date.now()) / 3_600_000) * 100) / 100;
}

/** 把 JWT 里能拿到的信息摊平，拿不到就返回 null。 */
function fromJwt(token) {
  const payload = decodeJwtPayload(token);
  if (payload === null) return null;
  return {
    uid: payload.sub ?? null,
    nickname: payload.nickname ?? '',
    exp: Number(payload.exp ?? 0) || null,
  };
}

/** 来源 1：WorkBuddy 客户端的账号快照。 */
export function scanWorkbuddySnapshot({ home = join(homedir(), '.workbuddy') } = {}) {
  const path = join(home, 'storage', 'skeleton', 'account-snapshot.json');
  if (!existsSync(path)) return { source: 'workbuddy-snapshot', available: false, reason: 'WorkBuddy 未登录过（无 account-snapshot.json）', path, accounts: [] };
  try {
    const snap = readJsonLenient(path);
    const accounts = [];
    const push = (key, item) => {
      if (item === null || typeof item !== 'object' || typeof item.uid !== 'string' || item.uid.length === 0) return;
      accounts.push({
        uid: item.uid,
        nickname: item.nickname ?? '',
        type: item.type ?? 'personal',
        edition: item.editionType ?? '',
        oneidAccountId: item.oneidAccountId ?? '',
        slot: key,
        hasToken: false,
        exp: null,
        meta: { snapshotKey: key },
      });
    };
    if (snap?.primary) push('primary', snap.primary);
    for (const [key, value] of Object.entries(snap ?? {})) {
      if (key === 'primary') continue;
      push(key, value);
    }
    return { source: 'workbuddy-snapshot', available: accounts.length > 0, path, accounts, reason: accounts.length === 0 ? '快照里没有可用账号字段' : undefined };
  } catch (error) {
    return { source: 'workbuddy-snapshot', available: false, reason: String(error?.message ?? error), path, accounts: [] };
  }
}

/**
 * 来源 2：WorkBuddy 客户端数据库。sessions 表不保证存账号，这里只在能读到时尽力提取 uid。
 * 读不到就明确报告，不脑补。
 */
export function scanWorkbuddyDb({ home = join(homedir(), '.workbuddy') } = {}) {
  const path = join(home, 'workbuddy.db');
  if (!existsSync(path)) return { source: 'workbuddy-db', available: false, reason: '没有 workbuddy.db', path, accounts: [] };
  try {
    const { DatabaseSync } = (globalThis.process?.getBuiltinModule?.('node:sqlite')) ?? require_sqlite();
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const cols = db.prepare("PRAGMA table_info('sessions')").all().map((row) => row.name);
      const uidCol = cols.find((name) => /^(uid|user_?id|account_?id|owner)$/iu.test(name));
      if (uidCol === undefined) {
        return { source: 'workbuddy-db', available: false, reason: 'sessions 表里没有账号字段（列：' + cols.join(',') + '）', path, accounts: [] };
      }
      const rows = db.prepare('SELECT DISTINCT ' + uidCol + ' AS uid FROM sessions WHERE ' + uidCol + ' IS NOT NULL').all();
      const accounts = rows
        .map((row) => String(row.uid ?? ''))
        .filter((uid) => uid.length > 0)
        .map((uid) => ({ uid, nickname: '', hasToken: false, exp: null, meta: { fromColumn: uidCol } }));
      return { source: 'workbuddy-db', available: accounts.length > 0, path, accounts, reason: accounts.length === 0 ? 'sessions 表里没有非空账号值' : undefined };
    } finally {
      db.close();
    }
  } catch (error) {
    return { source: 'workbuddy-db', available: false, reason: String(error?.message ?? error), path, accounts: [] };
  }
}

function require_sqlite() {
  // node:sqlite 在 Node 22 才可用；统一用 createRequire 拿，避免旧运行时在顶层崩。
  // eslint-disable-next-line global-require
  return require('node:module').createRequire(import.meta.url)('node:sqlite');
}

/** 来源 3：CodeBuddy 客户端登录态（复用已有实现）。 */
export function scanCodebuddy({ home } = {}) {
  const status = codebuddyStatus();
  if (status.available !== true) {
    return { source: 'codebuddy-state', available: false, reason: status.reason ?? '不可用', path: status.path, accounts: [] };
  }
  try {
    const session = readCodebuddySession(home === undefined ? {} : { home });
    return {
      source: 'codebuddy-state',
      available: true,
      path: status.path,
      accounts: [{
        uid: session.uid,
        nickname: session.nickname,
        domain: session.domain,
        hasToken: true,
        token: session.accessToken,
        refreshToken: session.refreshToken,
        exp: session.expiresAt,
        expiresInH: expiresInHours(session.expiresAt),
        meta: { uin: session.uin, type: session.type },
      }],
    };
  } catch (error) {
    return { source: 'codebuddy-state', available: false, reason: String(error?.message ?? error), path: status.path, accounts: [] };
  }
}

/** 来源 4：反代当前在用的 token（token.json）。 */
export function scanProxyToken({ pluginDir } = {}) {
  const dir = pluginDir ?? process.env.WB_PROXY_DIR ?? join(homedir(), 'Documents', 'deepseek-harness', 'default-workspace', 'wb-proxy-plugin');
  let tokenFile = join(dir, 'logs', 'token.json');
  try {
    const cfg = readJsonLenient(join(dir, 'config.json'));
    if (typeof cfg?.direct?.tokenFile === 'string') tokenFile = cfg.direct.tokenFile;
  } catch { /* 用默认路径 */ }
  if (!existsSync(tokenFile)) return { source: 'proxy-token', available: false, reason: '反代还没有 token.json', path: tokenFile, accounts: [] };
  try {
    const record = readJsonLenient(tokenFile);
    const token = typeof record?.token === 'string' ? record.token : '';
    if (token.length < 20) return { source: 'proxy-token', available: false, reason: 'token.json 里没有可用 token', path: tokenFile, accounts: [] };
    const jwt = fromJwt(token) ?? {};
    const exp = Number(record.exp ?? jwt.exp ?? 0) || null;
    return {
      source: 'proxy-token',
      available: true,
      path: tokenFile,
      accounts: [{
        uid: record.sub ?? jwt.uid ?? '',
        nickname: jwt.nickname ?? '',
        hasToken: true,
        token,
        exp,
        expiresInH: expiresInHours(exp),
        meta: { via: record.via ?? '', scannedAt: record.scannedAt ?? null, pinned: record.pinned === true },
      }],
    };
  } catch (error) {
    return { source: 'proxy-token', available: false, reason: String(error?.message ?? error), path: tokenFile, accounts: [] };
  }
}

/**
 * 来源 5：最近一次内存扫描的结果（scan-token.ps1 → logs/mem-tokens.json）。
 * token.json 只反映反代当前账号（pin 守卫会让扫描不覆盖它）；mem-tokens.json 才有
 * 全部 aud=account 的 OIDC token —— 本机新登录、还没入库的账号只能从这里拿到 token。
 * 每个账号取 exp 最大的一条。文件缺失/过期记录照样上报，只是 hasToken=false。
 */
export function scanMemoryTokens({ pluginDir } = {}) {
  const dir = pluginDir ?? process.env.WB_PROXY_DIR ?? join(homedir(), 'Documents', 'deepseek-harness', 'default-workspace', 'wb-proxy-plugin');
  const path = join(dir, 'logs', 'mem-tokens.json');
  if (!existsSync(path)) return { source: 'process-memory', available: false, reason: '还没有内存扫描结果（先在登录页跑一次「扫描当前登录」）', path, accounts: [] };
  try {
    const parsed = readJsonLenient(path);
    const records = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.records) ? parsed.records : [];
    const best = new Map();
    for (const record of records) {
      const token = typeof record?.token === 'string' ? record.token : '';
      if (token.length < 20) continue;
      const payload = decodeJwtPayload(token);
      if (payload === null) continue;
      if (String(payload.aud ?? '') !== 'account') continue;
      const uid = typeof payload.sub === 'string' ? payload.sub : '';
      const exp = Number(payload.exp ?? 0) || 0;
      if (uid.length === 0 || exp <= 0) continue;
      const previous = best.get(uid);
      if (previous === undefined || exp > previous.exp) {
        best.set(uid, { uid, token, exp, nickname: typeof payload.nickname === 'string' ? payload.nickname : '' });
      }
    }
    const accounts = [...best.values()].map((item) => ({
      uid: item.uid,
      nickname: item.nickname,
      hasToken: true,
      token: item.token,
      exp: item.exp,
      expiresInH: expiresInHours(item.exp),
      meta: { fromMemoryScan: true, expired: item.exp * 1000 < Date.now() },
    }));
    return { source: 'process-memory', available: accounts.length > 0, path, accounts, reason: accounts.length === 0 ? 'mem-tokens.json 里没有 aud=account 的有效 token' : undefined };
  } catch (error) {
    return { source: 'process-memory', available: false, reason: String(error?.message ?? error), path, accounts: [] };
  }
}

/** 来源 6：hub 自己已入库的账号。 */
export function scanHubStore({ home = join(homedir(), '.dsh', 'wb-hub') } = {}) {
  const path = join(home, 'accounts.json');
  if (!existsSync(path)) return { source: 'hub-store', available: false, reason: 'hub 还没有入库账号', path, accounts: [] };
  try {
    const parsed = readJsonLenient(path);
    const raw = parsed?.accounts ?? parsed?.list ?? parsed;
    const list = Array.isArray(raw) ? raw : Object.values(raw ?? {});
    const accounts = list
      .filter((item) => item !== null && typeof item === 'object')
      .map((item) => ({
        uid: item.uid ?? '',
        nickname: item.label ?? item.nickname ?? '',
        region: item.region ?? '',
        hasToken: typeof item.token === 'string' && item.token.length > 20,
        exp: Number(item.exp ?? 0) || null,
        expiresInH: expiresInHours(item.exp),
        meta: { obtainedBy: item.obtainedBy ?? '', active: item.active === true, addedAt: item.addedAt ?? null },
      }));
    return { source: 'hub-store', available: accounts.length > 0, path, accounts };
  } catch (error) {
    return { source: 'hub-store', available: false, reason: String(error?.message ?? error), path, accounts: [] };
  }
}

/**
 * 全量扫描 + 跨来源归并。
 * 归并规则：同 uid 视为同一账号，来源合并成 sources 数组；hasToken 取并集（任一来源有 token 即 true）。
 */
export async function scanAllAuth({ workbuddyHome, codebuddyHome: cbHome, pluginDir, hubHome } = {}) {
  const probes = [
    scanWorkbuddySnapshot(workbuddyHome === undefined ? {} : { home: workbuddyHome }),
    scanWorkbuddyDb(workbuddyHome === undefined ? {} : { home: workbuddyHome }),
    scanCodebuddy(cbHome === undefined ? {} : { home: cbHome }),
    scanProxyToken(pluginDir === undefined ? {} : { pluginDir }),
    scanMemoryTokens(pluginDir === undefined ? {} : { pluginDir }),
    scanHubStore(hubHome === undefined ? {} : { home: hubHome }),
  ];

  const merged = new Map();
  for (const probe of probes) {
    for (const account of probe.accounts ?? []) {
      const key = account.uid.length > 0 ? account.uid : (probe.source + ':' + (account.nickname || 'unknown'));
      const existing = merged.get(key);
      if (existing === undefined) {
        merged.set(key, {
          uid: account.uid,
          nickname: account.nickname,
          region: account.region ?? '',
          hasToken: account.hasToken === true,
          exp: account.exp ?? null,
          expiresInH: account.expiresInH ?? expiresInHours(account.exp),
          inHub: probe.source === 'hub-store',
          sources: [probe.source],
          details: [{ source: probe.source, ...account }],
        });
        continue;
      }
      existing.hasToken = existing.hasToken || account.hasToken === true;
      if (existing.nickname === '' && typeof account.nickname === 'string') existing.nickname = account.nickname;
      if (existing.region === '' && typeof account.region === 'string') existing.region = account.region;
      if (existing.exp === null && account.exp != null) { existing.exp = account.exp; existing.expiresInH = expiresInHours(account.exp); }
      if (probe.source === 'hub-store') existing.inHub = true;
      if (!existing.sources.includes(probe.source)) existing.sources.push(probe.source);
      existing.details.push({ source: probe.source, ...account });
    }
  }

  const accounts = [...merged.values()].sort((a, b) => {
    if (a.inHub !== b.inHub) return a.inHub ? -1 : 1;
    return (a.expiresInH ?? 0) > (b.expiresInH ?? 0) ? -1 : 1;
  });

  return {
    scannedAt: new Date().toISOString(),
    probes,
    accounts,
    summary: {
      sourcesTotal: probes.length,
      sourcesAvailable: probes.filter((p) => p.available === true).length,
      accountsFound: accounts.length,
      inHub: accounts.filter((a) => a.inHub).length,
      missingFromHub: accounts.filter((a) => !a.inHub && a.uid.length > 0).length,
    },
  };
}
