/**
 * WorkBuddy 上游调用：积分汇总 / 账号列表 / 签到状态。
 * Bearer 就是一个账号的 OIDC access token，Base 用 www.workbuddy.cn（copilot 域名同样可用）。
 */
const SUMMARY_PATH = '/billing/meter/get-user-resource-summary';
const ACCOUNTS_PATH = '/v2/accounts';
const CHECKIN_PATH = '/billing/meter/checkin-activity-status';

function num(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

async function post(baseURL, path, token, body, timeoutMs) {
  const response = await fetch(`${baseURL}${path}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'accept-language': 'zh-CN',
    },
    body: JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`${path}: non-JSON response (${response.status}) ${text.slice(0, 160)}`);
  }
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status} ${JSON.stringify(json).slice(0, 200)}`);
  if (json?.code !== 0) throw new Error(`${path}: code=${json?.code} msg=${json?.msg ?? ''}`);
  return json.data;
}

async function get(baseURL, path, token, timeoutMs) {
  const response = await fetch(`${baseURL}${path}`, {
    headers: { authorization: `Bearer ${token}`, 'accept-language': 'zh-CN' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`${path}: non-JSON response (${response.status})`);
  }
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  if (json?.code !== 0) throw new Error(`${path}: code=${json?.code} msg=${json?.msg ?? ''}`);
  return json.data;
}

/** get-user-resource-summary -> panel-friendly credit shape. */
export function normalizeCredits(data) {
  const packages = Array.isArray(data?.Packages) ? data.Packages : [];
  const groups = Array.isArray(data?.CreditGroups) ? data.CreditGroups : [];
  return {
    at: Date.now(),
    left: num(data?.TotalCredits),
    total: packages.reduce((sum, item) => sum + num(item.CycleTotalCapacity), 0),
    used: packages.reduce((sum, item) => sum + num(item.CycleUsedCapacity), 0),
    planName: data?.SubscriptionPackageName ?? '',
    isPaidUser: Boolean(data?.IsPaidUser),
    groups: groups.map((group) => ({
      kind: group.Kind,
      name: group.Name,
      total: num(group.CycleTotalCapacity),
      left: num(group.CycleRemainCapacity),
      used: num(group.CycleUsedCapacity),
    })),
    packages: packages.map((item) => ({
      code: item.PackageCode,
      total: num(item.CycleTotalCapacity),
      left: num(item.CycleRemainCapacity),
      used: num(item.CycleUsedCapacity),
    })),
  };
}

export async function fetchCredits({ baseURL, timeoutMs }, token) {
  return normalizeCredits(await post(baseURL, SUMMARY_PATH, token, {}, timeoutMs));
}

export async function fetchAccounts({ baseURL, timeoutMs }, token) {
  const data = await get(baseURL, ACCOUNTS_PATH, token, timeoutMs);
  const accounts = Array.isArray(data?.accounts) ? data.accounts : [];
  return accounts.map((account) => ({
    uid: account.uid,
    nickname: account.nickname ?? '',
    uin: account.uin ?? '',
    phone: account.phone ?? '',
    type: account.type ?? 'personal',
    lastLogin: Boolean(account.lastLogin),
  }));
}

/**
 * Cheap token validity gate: the summary endpoint answers 200 only for a live token.
 * Used before a switch so a dead token never reaches token.json (a dead token there makes
 * the proxy rescan process memory for ~2 minutes, failing every request meanwhile).
 */
export async function probeToken({ baseURL, timeoutMs }, token) {
  try {
    const data = await post(baseURL, SUMMARY_PATH, token, {}, Math.min(timeoutMs ?? 15000, 20000));
    return { ok: true, left: num(data?.TotalCredits) };
  } catch (error) {
    const raw = String(error?.message ?? error);
    // WorkBuddy answers a rejected token with a bare HTML 500 rather than a JSON error code.
    const friendly = /non-JSON response \(500\)|HTTP 401|HTTP 403/.test(raw) ? 'WorkBuddy 拒绝了该 token（已失效或不属于该接口）' : raw;
    return { ok: false, error: friendly };
  }
}

export async function fetchCheckin({ baseURL, timeoutMs }, token) {
  const data = await post(baseURL, CHECKIN_PATH, token, {}, timeoutMs);
  return {
    active: Boolean(data?.active),
    todayCheckedIn: Boolean(data?.today_checked_in),
    streakDays: num(data?.streak_days),
    todayCredit: num(data?.today_credit),
    dailyCredit: num(data?.daily_credit),
    totalCredits: num(data?.total_credits),
    checkinDates: Array.isArray(data?.checkin_dates) ? data.checkin_dates : [],
  };
}