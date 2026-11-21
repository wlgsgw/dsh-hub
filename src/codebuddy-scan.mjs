/**
 * 从 CodeBuddy（国际版客户端）读账号，不扫码。
 *
 * CodeBuddy 是 VS Code 系，token 存在：
 *   %APPDATA%\CodeBuddy\User\globalStorage\state.vscdb
 *   key: secret://{"extensionId":"tencent-cloud.coding-copilot","key":"planning-genie.new.accessToken"}
 * 值是 JSON {"type":"Buffer","data":[...]}，data 是 Chromium 的 v10 加密块：
 *   'v10' + 12B nonce + ciphertext + 16B tag   （AES-256-GCM）
 * 密钥在 %APPDATA%\CodeBuddy\Local State 的 os_crypt.encrypted_key，
 * 用 DPAPI（CurrentUser）解出来。
 *
 * 解密后是 { account:{uid,nickname,uin}, auth:{accessToken,refreshToken,expiresAt} }。
 * 这里只读，不修改 CodeBuddy 任何状态。
 */
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createDecipheriv } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const TOKEN_KEY = 'secret://{"extensionId":"tencent-cloud.coding-copilot","key":"planning-genie.new.accessToken"}';

/** CodeBuddy 的数据目录。支持用 CODEBUDDY_HOME 覆盖。 */
export function codebuddyHome() {
  return process.env.CODEBUDDY_HOME ?? join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'CodeBuddy');
}

/** 当前平台是否能走 CodeBuddy 本地态读取（DPAPI + PowerShell 均为 Windows 专属）。 */
export function codebuddySupported() {
  if (process.platform !== 'win32') {
    return { supported: false, reason: 'CodeBuddy 本地态读取依赖 Windows DPAPI，当前平台 ' + process.platform + ' 不支持；请用扫码登录或粘贴 token' };
  }
  return { supported: true };
}

/** 用 DPAPI 解出 os_crypt 的 AES 密钥（只在 Windows 有意义）。 */
function osCryptKey(home) {
  const platformCheck = codebuddySupported();
  if (!platformCheck.supported) throw new Error(platformCheck.reason);
  const localState = join(home, 'Local State');
  if (!existsSync(localState)) throw new Error('CodeBuddy Local State 不存在：' + localState);
  const parsed = JSON.parse(readFileSync(localState, 'utf8'));
  const encrypted = parsed?.os_crypt?.encrypted_key;
  if (typeof encrypted !== 'string' || encrypted.length === 0) {
    throw new Error('CodeBuddy Local State 里没有 os_crypt.encrypted_key');
  }
  // 去掉前 5 字节的 'DPAPI' 前缀，其余交给 DPAPI 解
  // 用 -File + 临时脚本传参，避免 base64 里的 + / = 被命令行解析吃掉。
  const tmpDir = join(homedir(), '.dsh', 'wb-hub');
  const scriptPath = join(tmpDir, 'dpapi-unseal.ps1');
  if (!existsSync(tmpDir)) mkdirSync(tmpDir, { recursive: true });
  const script = [
    'param([string]$B64)',
    "$ErrorActionPreference='Stop'",
    'Add-Type -AssemblyName System.Security',
    '$all = [Convert]::FromBase64String($B64)',
    '$blob = $all[5..($all.Length-1)]',
    "$key = [System.Security.Cryptography.ProtectedData]::Unprotect($blob, $null, 'CurrentUser')",
    '[Convert]::ToBase64String($key)',
  ].join(String.fromCharCode(13, 10));
  writeFileSync(scriptPath, String.fromCharCode(0xfeff) + script, 'utf8');
  const out = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, encrypted], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 20000,
  });
  const key = Buffer.from(out.trim(), 'base64');
  if (key.length !== 32) throw new Error('DPAPI 解出的密钥长度异常：' + key.length);
  return key;
}

/** 解开 v10 块。 */
function decryptV10(key, blob) {
  if (blob.length < 3 + 12 + 16 || blob.slice(0, 3).toString('utf8') !== 'v10') {
    throw new Error('不是 v10 加密块（长度 ' + blob.length + '）');
  }
  const nonce = blob.slice(3, 15);
  const tag = blob.slice(blob.length - 16);
  const ciphertext = blob.slice(15, blob.length - 16);
  const decipher = createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

/** 从 state.vscdb 里读那条 token 记录并解密。 */
export function readCodebuddySession({ home = codebuddyHome() } = {}) {
  const dbPath = join(home, 'User', 'globalStorage', 'state.vscdb');
  if (!existsSync(dbPath)) throw new Error('CodeBuddy state.vscdb 不存在：' + dbPath);

  // node:sqlite 在 Node 22+ 可用；旧运行时同步 require 会抛 ERR_MODULE_NOT_FOUND，
  // 这里捕获后给明确提示，让上层 codebuddyStatus() 能返回 unavailable 而不是炸掉进程。
  let DatabaseSync;
  try {
    ({ DatabaseSync } = createRequire(import.meta.url)('node:sqlite'));
  } catch (error) {
    throw new Error('读取 CodeBuddy 需要 Node 22+ 的 node:sqlite，当前运行时不支持：' + String(error?.message ?? error));
  }
  const db = new DatabaseSync(dbPath, { readOnly: true });
  let row;
  try {
    row = db.prepare('SELECT value FROM ItemTable WHERE key = ?').get(TOKEN_KEY);
  } finally {
    db.close();
  }
  if (row === undefined || typeof row.value !== 'string') {
    throw new Error('CodeBuddy 里没有登录记录（key: planning-genie.new.accessToken）');
  }

  const outer = JSON.parse(row.value);
  const bytes = Buffer.from(outer?.data ?? []);
  const key = osCryptKey(home);
  const json = decryptV10(key, bytes);
  const parsed = JSON.parse(json);

  const account = parsed?.account ?? {};
  const auth = parsed?.auth ?? {};
  const accessToken = auth.accessToken ?? parsed.accessToken ?? '';
  if (typeof accessToken !== 'string' || accessToken.length < 20) {
    throw new Error('CodeBuddy 记录里没有 accessToken');
  }

  return {
    uid: account.uid ?? '',
    nickname: account.nickname ?? '',
    uin: account.uin ?? '',
    type: account.type ?? 'personal',
    accessToken,
    refreshToken: auth.refreshToken ?? parsed.refreshToken ?? '',
    expiresAt: Number(auth.expiresAt ?? parsed.expiresAt ?? 0) || null,
    domain: auth.domain ?? parsed.domain ?? '',
    source: 'codebuddy-state',
  };
}

/** 只报状态不抛错，给面板做可用性探测。 */
export function codebuddyStatus() {
  const platformCheck = codebuddySupported();
  if (!platformCheck.supported) return { available: false, reason: platformCheck.reason };
  const home = codebuddyHome();
  const dbPath = join(home, 'User', 'globalStorage', 'state.vscdb');
  if (!existsSync(dbPath)) return { available: false, reason: 'CodeBuddy 未安装或没登录过', path: dbPath };
  try {
    const session = readCodebuddySession({ home });
    return { available: true, path: dbPath, uid: session.uid, nickname: session.nickname, domain: session.domain };
  } catch (error) {
    return { available: false, reason: String(error?.message ?? error), path: dbPath };
  }
}
