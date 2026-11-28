/**
 * 登录（三层中的 L0/L1，L2 内嵌页在 server 的 /login 路由里）。
 *
 *   L0 scan:   复用反代的 scan-token.ps1 读 WorkBuddy 进程内存里的 OIDC token
 *   L1 paste:  接受用户粘贴的 JWT / Bearer，解出 sub/exp/nickname 入库
 *   L2 embed:  /login 页面里内嵌 workbuddy 登录页，登录完成后调用 scan 收口
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeJwtPayload } from './store.mjs';

export function normalizePastedToken(raw) {
  const text = String(raw ?? '').trim();
  const withoutBearer = text.replace(/^Bearer\s+/iu, '').trim();
  return withoutBearer;
}

export function describeToken(token) {
  const payload = decodeJwtPayload(token);
  if (payload === null) return null;
  return {
    uid: payload.sub ?? null,
    nickname: payload.nickname ?? '',
    exp: Number(payload.exp ?? 0) || null,
    authTime: payload.auth_time ?? null,
    tokenSource: payload.token_source ?? '',
  };
}

/** Runs the proxy's scan-token.ps1 (read-only memory scan) and returns the token it produced, if any. */
export function scanWorkbuddyToken({ pluginDir, timeoutMs = 240_000 }) {
  const script = join(pluginDir, 'src', 'scan-token.ps1');
  if (!existsSync(script)) return Promise.reject(new Error(`scan script not found: ${script}`));
  const tokenFile = readTokenFileSafe(pluginDir);
  const startedAt = Date.now();
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], {
      windowsHide: true,
    });
    let output = '';
    const timer = setTimeout(() => {
      child.kill();
      rejectPromise(new Error('token scan timed out'));
    }, timeoutMs);
    child.stdout.on('data', (chunk) => {
      output += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      output += String(chunk);
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      rejectPromise(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      // 优先读 mem-tokens.json（本次内存扫描的完整结果、按 exp 取最优）。
      // token.json 只是兜底：反代的 pin 守卫会让「扫描成功」也不覆盖 token.json，
      // 旧代码在这里读 token.json，等于扫了个寂寞、永远拿回反代当前账号。
      try {
        const memory = readMemoryTokens(pluginDir);
        const best = memory.accounts
          .filter((account) => account.exp > Date.now() / 1000)
          .sort((a, b) => b.exp - a.exp)[0];
        if (best !== undefined) {
          resolvePromise({ token: best.token, exp: best.exp, uid: best.uid, nickname: best.nickname, ms: Date.now() - startedAt, scannedAt: null, source: 'mem-tokens' });
          return;
        }
      } catch {
        /* fall through */
      }
      try {
        const raw = JSON.parse(readFileSync(tokenFile, 'utf8').replace(/^\uFEFF/u, ''));
        if (typeof raw?.token === 'string' && raw.token.length > 20) {
          resolvePromise({ token: raw.token, exp: raw.exp ?? null, uid: raw.sub ?? null, ms: Date.now() - startedAt, scannedAt: raw.scannedAt, source: 'token.json' });
          return;
        }
      } catch {
        /* fall through */
      }
      rejectPromise(new Error(`scan produced no usable token (exit ${code}): ${output.slice(-200)}`));
    });
  });
}

function readTokenFileSafe(pluginDir) {
  try {
    const config = readFileSync(join(pluginDir, 'config.json'), 'utf8');
    const parsed = JSON.parse(config.replace(/^\uFEFF/u, ''));
    if (typeof parsed?.direct?.tokenFile === 'string') return parsed.direct.tokenFile;
  } catch {
    /* default below */
  }
  return join(pluginDir, 'logs', 'token.json');
}

/**
 * 读 scan-token.ps1 落盘的 mem-tokens.json（全部扫到的 JWT + payload），归并出
 * 「每个账号一条、exp 最大」的 OIDC 记录（只认 aud=account 的访问令牌，丢弃
 * channel/session 之类的短 HS256 JWT）。
 *
 * 为什么不走 token.json：反代的 pin 守卫会在 pinned token 仍有效时拒绝覆盖
 * token.json（"keep pinned token"），所以 token.json 只反映反代当前账号，不反映
 * 本机新登录的账号。mem-tokens.json 才是内存扫描的完整结果。
 *
 * @returns {{ scannedAt: string|null, accounts: Array<{token, uid, nickname, exp, iss, region}> }}
 */
export function readMemoryTokens(pluginDir) {
  const file = join(pluginDir, 'logs', 'mem-tokens.json');
  if (!existsSync(file)) return { scannedAt: null, file, accounts: [] };
  let records;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/u, ''));
    records = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.records) ? parsed.records : [];
  } catch {
    return { scannedAt: null, file, accounts: [] };
  }
  const best = new Map();
  for (const record of records) {
    const token = typeof record?.token === 'string' ? record.token : '';
    if (token.length < 20) continue;
    const payload = decodeJwtPayload(token);
    if (payload === null) continue;
    if (String(payload.aud ?? '') !== 'account') continue;
    const exp = Number(payload.exp ?? 0) || 0;
    const uid = typeof payload.sub === 'string' ? payload.sub : '';
    if (uid.length === 0 || exp <= 0) continue;
    const previous = best.get(uid);
    if (previous === undefined || exp > previous.exp) {
      best.set(uid, {
        token,
        uid,
        nickname: typeof payload.nickname === 'string' ? payload.nickname : '',
        exp,
        iss: typeof payload.iss === 'string' ? payload.iss : '',
        loginMethod: typeof payload.login_method === 'string' ? payload.login_method : '',
      });
    }
  }
  return { scannedAt: null, file, accounts: [...best.values()] };
}