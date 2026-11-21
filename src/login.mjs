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
  // L0 内存扫描靠 Windows PowerShell 跑反代的 scan-token.ps1，非 Windows 无此能力。
  if (process.platform !== 'win32') {
    return Promise.reject(new Error('内存扫描（L0）仅支持 Windows（当前 ' + process.platform + '）；请用扫码登录或粘贴 token'));
  }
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
      try {
        const raw = JSON.parse(readFileSync(tokenFile, 'utf8').replace(/^\uFEFF/u, ''));
        if (typeof raw?.token === 'string' && raw.token.length > 20) {
          resolvePromise({ token: raw.token, exp: raw.exp ?? null, uid: raw.sub ?? null, ms: Date.now() - startedAt, scannedAt: raw.scannedAt });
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