/**
 * WorkBuddy 扫码登录（微信扫码 → OneID → WorkBuddy token），全程无浏览器依赖。
 *
 * 链路（2026-11-14 实测打通）：
 *   1. POST https://api.account.tencent.com/authz/v1/authn/social/wechat/login
 *        {app:"codebuddy", callback_uri:"https://account.tencent.com/idp/social-callback.html"}
 *        → { state_token, authorize_url, app_id, state }
 *   2. GET  authorize_url（open.weixin.qq.com/connect/qrconnect…）
 *        → HTML 里含 /connect/qrcode/<uuid>
 *   3. GET  https://open.weixin.qq.com/connect/qrcode/<uuid>   → JPEG 二维码
 *   4. GET  https://lp.open.weixin.qq.com/connect/l/qrconnect?uuid=<uuid>&_=<ts>
 *        → window.wx_errcode=408 未扫 / 404 已扫待确认 / 405 已确认（带 wx_code）
 *   5. POST /authz/v1/authn/social/wechat/callback {state_token, code}
 *        → 一次性 code，交给 WorkBuddy 的 /signin/verify 换 ticket
 *   6. GET  /auth-v2/realms/copilot/signin/verify?session_state&type&code → ticket
 *   7. GET  /auth-v2/realms/copilot/signin/finalize?ticket&response_type=token&session_state
 *        → access_token（即 WorkBuddy Bearer）
 *
 * 所有请求都走 Node 原生 fetch，二维码以 data URL 回传，浏览器只负责显示。
 */
const ONEID_API = 'https://api.account.tencent.com';
const WX_QR = 'https://open.weixin.qq.com/connect/qrcode';
const WX_POLL = 'https://lp.open.weixin.qq.com/connect/l/qrconnect';
const ONEID_CALLBACK = 'https://account.tencent.com/idp/social-callback.html';

import { appendFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
const LOG_DIR = join(homedir(), '.dsh', 'wb-hub', 'logs');

/** 调试日志：追加到 hub 数据目录，方便排查扫码链路。 */
function debugLog(tag, data) {
  try {
    mkdirSync(LOG_DIR, { recursive: true });
    appendFileSync(join(LOG_DIR, 'qrsignin.log'),
      new Date().toISOString() + ' [' + tag + '] ' + JSON.stringify(data) + '\n');
  } catch { /* 日志失败不影响主流程 */ }
}

/** 区域 → WorkBuddy realm 基址。CN 与海外版路径完全一致，只是 host 不同。 */
function realmOf(region) {
  const base = region === 'intl'
    ? 'https://www.workbuddy.ai'
    : region === 'global'
      ? 'https://www.codebuddy.ai'
      : 'https://www.workbuddy.cn';
  return { base, realm: base + '/auth-v2/realms/copilot', callback: base + '/login/signin-callback' };
}

/** 已发起的扫码会话：state_token → 进度。只放内存，进程重启即失效（会话本身也只有几分钟）。 */
const sessions = new Map();
const SESSION_TTL_MS = 10 * 60 * 1000;

function sweep() {
  const now = Date.now();
  for (const [key, value] of sessions) {
    if (now - value.at > SESSION_TTL_MS) sessions.delete(key);
  }
}

async function readJson(response) {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('non-JSON (' + response.status + '): ' + text.slice(0, 160));
  }
}

/** 步骤 1+2+3：拿 state_token → authorize_url → uuid → 二维码 JPEG。 */
export async function startQrSignin({ region = 'cn', timeoutMs = 20000 } = {}) {
  sweep();
  const zone = realmOf(region);
  const started = await fetch(ONEID_API + '/authz/v1/authn/social/wechat/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ app: 'codebuddy', callback_uri: ONEID_CALLBACK }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!started.ok) throw new Error('oneid social/login HTTP ' + started.status + ': ' + (await started.text()).slice(0, 160));
  const begin = await readJson(started);
  if (typeof begin.state_token !== 'string' || typeof begin.authorize_url !== 'string') {
    throw new Error('oneid social/login: missing state_token/authorize_url');
  }

  const page = await fetch(begin.authorize_url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!page.ok) throw new Error('weixin qrconnect HTTP ' + page.status);
  const html = await page.text();
  const uuidMatch = html.match(/\/connect\/qrcode\/([A-Za-z0-9_\-]+)/u);
  if (uuidMatch === null) throw new Error('weixin qrconnect: no qrcode uuid in page');

  const uuid = uuidMatch[1];
  const image = await fetch(WX_QR + '/' + uuid, { signal: AbortSignal.timeout(timeoutMs) });
  if (!image.ok) throw new Error('weixin qrcode image HTTP ' + image.status);
  const bytes = Buffer.from(await image.arrayBuffer());
  const mime = image.headers.get('content-type') ?? 'image/jpeg';

  sessions.set(begin.state_token, { uuid, at: Date.now(), stage: 'waiting', region });
  return {
    region,
    stateToken: begin.state_token,
    uuid,
    appId: begin.app_id ?? '',
    qrDataUrl: 'data:' + mime + ';base64,' + bytes.toString('base64'),
    expiresAt: Date.now() + SESSION_TTL_MS,
  };
}

/**
 * 步骤 4：轮询微信扫码状态。
 * errcode: 408 等待扫码 / 404 已扫待确认 / 405 已确认（带 code） / 403 已取消 / 402 已过期
 */
export async function pollQrSignin({ stateToken, timeoutMs = 30000 } = {}) {
  const session = sessions.get(stateToken);
  if (session === undefined) return { status: 'unknown', message: '扫码会话已失效，请重新获取二维码' };

  const url = WX_POLL + '?uuid=' + encodeURIComponent(session.uuid) + '&_=' + Date.now();
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  const text = await response.text();
  const errcode = Number((text.match(/wx_errcode=(\d+)/u) ?? [])[1] ?? 0);
  const code = (text.match(/wx_code='([^']*)'/u) ?? [])[1] ?? '';

  if (errcode === 408) return { status: 'waiting' };
  if (errcode === 404) return { status: 'scanned' };
  if (errcode === 403) return { status: 'cancelled' };
  if (errcode === 402) { sessions.delete(stateToken); return { status: 'expired' }; }
  if (errcode !== 405) return { status: 'waiting', errcode };
  if (code.length === 0) return { status: 'waiting' };

  session.stage = 'exchanging';
  const result = await completeSignin({ stateToken, wxCode: code, region: session.region ?? 'cn', timeoutMs });
  sessions.delete(stateToken);
  return result;
}

/**
 * 步骤 5+6+7：微信 code → OneID callback → WorkBuddy signin/verify → finalize → access_token。
 */
export async function completeSignin({ stateToken, wxCode, region = 'cn', timeoutMs = 20000 }) {
  const zone = realmOf(region);
  // 5. OneID 换一次性 code
  const exchanged = await fetch(ONEID_API + '/authz/v1/authn/social/wechat/callback', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ state_token: stateToken, code: wxCode }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!exchanged.ok) {
    const errText = await exchanged.text().catch(() => '');
    debugLog('callback-fail', { status: exchanged.status, body: errText.slice(0, 400), wxCodeLen: wxCode.length, wxCodePrefix: wxCode.slice(0, 8) });
    // E0010612：新微信号在 OneID 未绑定手机号，需先在浏览器完成一次补绑，之后扫码即可直接通过。
    if (errText.includes('E0010612')) {
      const hint = '该微信账号在 OneID 尚未绑定手机号，OneID 拒绝签发一次性 code。'
        + '请先用同一微信在浏览器打开 ' + zone.base + ' 完成登录并补绑手机号，'
        + '绑定成功后再回到这里重新扫码（不需要重复绑定）。';
      debugLog('callback-fail-hint', { hint });
      const err = new Error(hint);
      err.code = 'ONEID_PHONE_UNBOUND';
      err.oneidCode = 'E0010612';
      err.needsManualBind = true;
      err.bindUrl = zone.base;
      throw err;
    }
    throw new Error('oneid social/callback HTTP ' + exchanged.status + ': ' + errText.slice(0, 200));
  }
  debugLog('callback-ok', { wxCodeLen: wxCode.length });
  const oneId = await readJson(exchanged);

  // OneID 可能直接给 code（Ready），也可能继续要二次验证
  const handoffCode = oneId.code ?? oneId.auth_code ?? oneId.login_code ?? '';
  if (typeof handoffCode !== 'string' || handoffCode.length === 0) {
    throw new Error('oneid social/callback: 无一次性 code（可能需要在 OneID 补充绑定），返回 ' + JSON.stringify(oneId).slice(0, 240));
  }

  // 6. WorkBuddy 用 code 换 ticket
  const verifyUrl =
    zone.realm + '/signin/verify?session_state=' + encodeURIComponent(oneId.session_state ?? stateToken) +
    '&type=' + encodeURIComponent(oneId.type ?? 'oneid') +
    '&code=' + encodeURIComponent(handoffCode);
  const verified = await fetch(verifyUrl, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
  const verifyBody = await readJson(verified);
  if (!verified.ok) throw new Error('workbuddy signin/verify HTTP ' + verified.status + ': ' + JSON.stringify(verifyBody).slice(0, 200));
  if (typeof verifyBody.ticket !== 'string') {
    throw new Error('workbuddy signin/verify: 无 ticket（status=' + String(verifyBody.status) + '）');
  }

  // 7. ticket 换 access_token
  const finalizeUrl =
    zone.realm + '/signin/finalize?ticket=' + encodeURIComponent(verifyBody.ticket) +
    '&response_type=token&session_state=' + encodeURIComponent(verifyBody.session_state ?? oneId.session_state ?? stateToken);
  const finalized = await fetch(finalizeUrl, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
  const finalBody = await readJson(finalized);
  if (!finalized.ok) throw new Error('workbuddy signin/finalize HTTP ' + finalized.status + ': ' + JSON.stringify(finalBody).slice(0, 200));
  const accessToken = finalBody.access_token ?? '';
  if (typeof accessToken !== 'string' || accessToken.length < 20) {
    throw new Error('workbuddy signin/finalize: 无 access_token（status=' + String(finalBody.status) + '）');
  }

  return {
    status: 'ready',
    region,
    token: accessToken,
    refreshToken: typeof finalBody.refresh_token === 'string' ? finalBody.refresh_token : '',
    expiresIn: Number(finalBody.expires_in ?? 0) || null,
    tokenType: finalBody.token_type ?? 'Bearer',
  };
}

export function activeSessions() {
  sweep();
  return [...sessions.keys()].map((stateToken) => ({ stateToken, stage: sessions.get(stateToken).stage }));
}
