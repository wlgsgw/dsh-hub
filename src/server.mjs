/**
 * DSH Hub - in-process panel service for managing the WorkBuddy credit proxy.
 *
 * Served by the dsh-hub Host plugin on the same-origin prefix route /dsh-hub, so this module
 * exports createHubService() instead of calling server.listen(): the Host owns the socket.
 *
 *   GET  /                      single-page panel
 *   GET  /__status              service self-check (config paths, account count)
 *   GET  /api/state             accounts + credits + usage + proxy health (one round trip)
 *   POST /api/switch            {uid}          atomic switch of the proxy's active account
 *   POST /api/refresh           {uid?, all?}   re-poll credits from WorkBuddy
 *   POST /api/login/qr/start    wechat QR: create a scan session, returns a data-URL image
 *   POST /api/login/qr/poll     wechat QR: poll status, import the account when scanned
 *   POST /api/login/scan        L0: scan the WorkBuddy process for its token
 *   POST /api/login/token       L1: paste a JWT / Bearer token
 *   GET  /login                 L2: embedded login helper page
 *   POST /api/account/remove    {uid}
 *   POST /api/account/label     {uid,label}
 *
 * Auth: in the plugin the browser never sees the token. The client half calls the Host prefix
 * route, and lib/proxy.js adds `x-api-key` (or `?token=`) from plugin config before forwarding.
 * Nothing here binds a port.
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readConfig } from './paths.mjs';
import { AccountStore } from './store.mjs';
import { describeToken, normalizePastedToken, readMemoryTokens, scanWorkbuddyToken } from './login.mjs';
import { codebuddyStatus, readCodebuddySession } from './codebuddy-scan.mjs';
import { scanAllAuth } from './auth-scan.mjs';
import { pollQrSignin, startQrSignin } from './qrsignin.mjs';
import { REGIONS, apiFor, normalizeRegion } from './regions.mjs';
import { fetchAccounts, fetchCheckin, fetchCredits, probeToken } from './upstream.mjs';
import { alignUpstream, switchAccount, readTokenFile } from './switch.mjs';
import { accountsAligned, hostRegion, proxyHealth, readProxyToken, readSnapshot, regionConsistent } from './health.mjs';
import { describeRouting, routingTable } from './model-routing.mjs';
import { buildUsageReport, creditDeltas, readCreditCurve, readProxyUsage, readWorkbuddyUsage } from './usage.mjs';
import { renderPanel, renderLoginHelper } from './ui.mjs';

const cfg = readConfig(process.env.WB_HUB_CONFIG);
mkdirSync(cfg.home, { recursive: true });
const store = new AccountStore(cfg.home);

let cache = { state: null, at: 0 };
let polling = null;

/** Who wants to see log entries: the Host logger, or WB_HUB_VERBOSE to stdout. */
const logSinks = new Set();

function log(entry) {
  if (logSinks.size > 0) {
    for (const sink of logSinks) {
      try {
        sink(entry);
      } catch {
        /* a broken sink must not break a request */
      }
    }
    return;
  }
  if (process.env.WB_HUB_VERBOSE === '1') process.stdout.write(`${new Date().toISOString()} ${JSON.stringify(entry)}\n`);
}

/** Append one balance sample to the account's 5-minute curve, so deltas stay attributable. */
function recordCurvePoint(uid, credits) {
  try {
    appendFileSync(store.creditsLogFile(uid), `${JSON.stringify({ ts: credits.at, left: credits.left, total: credits.total, plan: credits.planName })}\n`, 'utf8');
  } catch (error) {
    log({ route: 'curve', error: String(error?.message ?? error) });
  }
}

async function refreshCredits(uid) {
  const account = store.raw(uid);
  if (account === null) throw new Error(`unknown uid ${uid}`);
  const credits = await fetchCredits(apiFor(account.region, cfg.api.timeoutMs), account.token);
  store.setCredits(uid, credits);
  recordCurvePoint(uid, credits);
  log({ route: 'credits', uid, left: credits.left, total: credits.total });
  return credits;
}

async function refreshAllCredits() {
  const results = [];
  for (const account of store.list()) {
    try {
      results.push({ uid: account.uid, ok: true, credits: await refreshCredits(account.uid) });
    } catch (error) {
      results.push({ uid: account.uid, ok: false, error: String(error?.message ?? error) });
    }
  }
  return results;
}

async function buildState({ refresh = false } = {}) {
  const accounts = store.list();
  if (refresh) await refreshAllCredits();

  const activeUid = store.list().find((account) => account.active)?.uid ?? null;
  const [health, upstreamAccounts, checkin] = await Promise.all([
    proxyHealth(cfg.proxy),
    (async () => {
      const target = store.active();
      if (target === null) return { available: false, reason: 'no active account' };
      try {
        return { available: true, accounts: await fetchAccounts(apiFor(target.region, cfg.api.timeoutMs), target.token) };
      } catch (error) {
        return { available: false, reason: String(error?.message ?? error) };
      }
    })(),
    (async () => {
      const target = store.active();
      if (target === null) return null;
      try {
        return await fetchCheckin(apiFor(target.region, cfg.api.timeoutMs), target.token);
      } catch {
        return null;
      }
    })(),
  ]);

  const proxyToken = readProxyToken(cfg.proxy.pluginDir);
  const snapshot = readSnapshot(cfg.workbuddy.accountSnapshot);
  const aligned = accountsAligned(proxyToken, snapshot);

  // 账号对得上不代表链路对得上：CN token 撞上 codebuddy.ai 出网点时 aligned 仍是 true。
  // 出网点直接从 /healthz 的 credit.baseURL 取（proxyHealth 已经把 body 展开了）。
  const upstreamBaseURL = typeof health?.credit?.baseURL === 'string' && health.credit.baseURL.length > 0
    ? health.credit.baseURL
    : null;
  const regionAligned = regionConsistent(proxyToken, upstreamBaseURL);
  const upstreamRegion = upstreamBaseURL === null ? 'unknown' : hostRegion(upstreamBaseURL) ?? 'unknown';
  const tokenRegion = proxyToken.tokenRegion ?? 'unknown';

  // 「当前账号 → 当前区域 → 当前可用模型」必须是一条可见链：
  // 光有区域还不够，用户要能一眼看到"我选的模型会被哪个上游模型计费、扣谁家的额度"。
  // 区域判定用 upstreamRegion（反代真正出网的地方），它决定反代的 modelMap 走哪套；
  // 反代没起来 / /healthz 读不到时退回账号区域，并标 regionUnknown，面板上说明是推断值。
  const activeAccount = accounts.find((account) => account.uid === activeUid) ?? null;
  const routingRegionKnown = upstreamRegion !== 'unknown';
  const routingRegion = routingRegionKnown ? upstreamRegion : (activeAccount?.region ?? 'cn');
  const modelRouting = routingTable(routingRegion);

  const curve = activeUid === null ? [] : readCreditCurve(store.creditsLogFile(activeUid));
  const workbuddy = readWorkbuddyUsage(cfg.workbuddy.db, 30);
  const proxyUsage = readProxyUsage(cfg.proxy.pluginDir, 30);

  return {
    at: Date.now(),
    hub: { home: cfg.home, configFile: cfg.configFile, port: cfg.listen?.port ?? 8788 },
    regions: Object.values(REGIONS).map((region) => ({ id: region.id, label: region.label, short: region.short, baseURL: region.baseURL })),
    regionCounts: store.regionCounts(),
    accounts,
    activeUid,
    proxy: {
      url: cfg.proxy.baseURL,
      health,
      tokenFile: proxyToken.file,
      token: proxyToken,
      snapshot,
      aligned,
      // 区域维度：aligned 只看账号，regionAligned 才看"这个号能不能从这个出网点出去"
      regionAligned,
      upstreamBaseURL,
      upstreamRegion,
      tokenRegion,
      // 当前 activeUid 对应的账号（= 反代正在用谁的额度）
      accountRegion: activeAccount?.region ?? null,
      accountNickname: activeAccount?.nickname ?? '',
      accountUidShort: typeof activeAccount?.uid === 'string' ? activeAccount.uid.slice(0, 8) : '',
      accountCreditLeft: activeAccount?.credits?.left ?? null,
      // 模型 → 实际计费的上游模型（静态表，见 model-routing.mjs 顶部的同步约定）
      modelRouting,
      routingRegion,
      routingRegionKnown,
      routingSummary: describeRouting(routingRegion).join(' · '),
      tokenFileConfigured: readTokenFile(cfg.proxy.pluginDir),
    },
    upstreamAccounts,
    checkin,
    credits: accounts.find((account) => account.uid === activeUid)?.credits ?? null,
    usage: buildUsageReport({ workbuddy, proxyUsage, curve, days: 30 }),
    curve: curve.slice(-288),
    curveDeltas: creditDeltas(curve).slice(-50),
    alarm: { lowCredit: cfg.alarm?.lowCredit ?? 50 },
  };
}

async function stateCached({ maxAgeMs = 15_000, refresh = false } = {}) {
  if (!refresh && cache.state !== null && Date.now() - cache.at < maxAgeMs) return cache.state;
  if (polling !== null) return polling;
  polling = buildState({ refresh })
    .then((state) => {
      cache = { state, at: Date.now() };
      return state;
    })
    .finally(() => {
      polling = null;
    });
  return polling;
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > limit) {
        rejectPromise(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolvePromise(Buffer.concat(chunks).toString('utf8')));
    req.on('error', rejectPromise);
  });
}

function send(res, status, payload, headers = {}) {
  const body = Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload));
  res.writeHead(status, {
    'content-type': typeof payload === 'string' ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(body);
}

function authorized(req, url) {
  if (!cfg.clientToken) return true;  const header = req.headers['x-api-key'] ?? req.headers.authorization?.replace(/^Bearer\s+/iu, '');
  return header === cfg.clientToken || url.searchParams.get('token') === cfg.clientToken;
}

function reply(res, status, payload) {
  if (res.headersSent || res.writableEnded) {
    log({ route: 'reply', status, note: 'headers already sent' });
    return;
  }
  send(res, status, payload);
}

async function handleSwitch(res, body) {
  const uid = body?.uid;
  const dryRun = body?.dryRun === true;
  if (typeof uid !== 'string') return reply(res, 400, { ok: false, error: 'uid required' });
  const account = store.raw(uid);
  if (account === null) return reply(res, 404, { ok: false, error: 'unknown uid ' + uid });

  // Gate 1: the proxy must be reachable, otherwise success is meaningless.
  const health = await proxyHealth(cfg.proxy);
  if (!health.up) return reply(res, 503, { ok: false, error: 'proxy offline: ' + (health.error || cfg.proxy.baseURL) });

  // Gate 0（预算可见）：切换前先算出"切过去会变成什么"，把风险明说，但绝不阻断 ——
  // 积分为 0 的号仍然能切（hy3 免费兜底 / 仅用于取数），只是之后的请求会报额度不足。
  const proxyTokenBefore = readProxyToken(cfg.proxy.pluginDir);
  const upstreamBaseURLBefore = typeof health?.credit?.baseURL === 'string' && health.credit.baseURL.length > 0
    ? health.credit.baseURL
    : null;
  const accountRegion = normalizeRegion(account.region);
  const currentUpstreamRegion = upstreamBaseURLBefore === null ? 'unknown' : hostRegion(upstreamBaseURLBefore) ?? 'unknown';
  const warnings = [];
  const notes = {};

  if (upstreamBaseURLBefore !== null && currentUpstreamRegion !== 'unknown' && currentUpstreamRegion !== accountRegion) {
    notes.regionRealigned = { from: currentUpstreamRegion, to: accountRegion, baseURL: upstreamBaseURLBefore };
    warnings.push(
      '出网点区域不一致（当前 ' + currentUpstreamRegion + ' / 目标账号 ' + accountRegion + '），已自动对齐到 ' + accountRegion,
    );
  }
  if (proxyTokenBefore.tokenRegion !== 'unknown' && proxyTokenBefore.tokenRegion !== accountRegion) {
    notes.tokenRegionMismatch = { tokenRegion: proxyTokenBefore.tokenRegion, accountRegion };
  }

  const creditsLeft = account.lastCredits?.left ?? null;
  const creditExhausted = typeof creditsLeft === 'number' && creditsLeft <= 0;
  if (creditExhausted) {
    warnings.push('该账号积分为 0，切换后只能使用 hy3 或直接报额度不足');
    notes.creditExhausted = true;
  }
  const budget = {
    accountRegion,
    accountNickname: account.nickname ?? '',
    accountUidShort: typeof account.uid === 'string' ? account.uid.slice(0, 8) : '',
    creditLeft: creditsLeft,
    routing: routingTable(accountRegion),
    routingSummary: describeRouting(accountRegion).join(' · '),
  };

  // Gate 2: the stored token must still be accepted by WorkBuddy. A rejected token in
  // token.json makes the proxy rescan process memory (~2 min of failures) - never write one.
  const validity = await probeToken(apiFor(account.region, cfg.api.timeoutMs), account.token);
  if (!validity.ok) return reply(res, 409, { ok: false, error: 'token rejected: ' + validity.error });
  if (dryRun) {
    return reply(res, 200, {
      ok: true,
      dryRun: true,
      uid,
      left: validity.left,
      accountRegion,
      budget,
      notes,
      ...(warnings.length > 0 ? { warning: warnings.join('；'), warnings } : {}),
    });
  }

  try {
    // 先对齐出网点，再写 token.json 并探针；否则探针把海外 token 发到 CN 网关。
    await alignUpstream(cfg.proxy, account.region, log);
    const result = await switchAccount({
      proxy: cfg.proxy,
      accountSnapshot: cfg.workbuddy.accountSnapshot,
      account,
      log,
    });
    store.setActive(uid);
    const aligned = result.upstream ?? null;
    cache = { state: null, at: 0 };
    // Refresh nickname/uin from the account the token actually belongs to.
    try {
      const upstream = await fetchAccounts(apiFor(account.region, cfg.api.timeoutMs), account.token);
      const match = upstream.find((item) => item.uid === uid);
      if (match !== undefined) {
        store.upsert({
          ...account,
          nickname: match.nickname,
          uin: match.uin,
          phone: match.phone,
          type: match.type,
          obtainedBy: account.obtainedBy,
        });
      }
    } catch (error) {
      log({ route: 'switch', step: 'enrich-failed', error: String(error?.message ?? error) });
    }
    return reply(res, 200, {
      ok: true,
      region: account.region,
      accountRegion,
      budget,
      notes,
      ...(warnings.length > 0 ? { warning: warnings.join('；'), warnings } : {}),
      upstream: aligned,
      ...result,
    });
  } catch (error) {
    return reply(res, 409, { ok: false, error: String(error?.message ?? error) });
  }
}

async function handler(req, res) {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);

  if (req.method === 'GET' && url.pathname === '/') {
    return send(res, 200, renderPanel({ clientToken: cfg.clientToken }));
  }
  if (req.method === 'GET' && url.pathname === '/login') {
    return send(res, 200, renderLoginHelper({ clientToken: cfg.clientToken, baseURL: cfg.api.baseURL }));
  }
  if (req.method === 'GET' && url.pathname === '/healthz') {
    // The Host owns the socket, so there is no port to report; describeHub() is the source of truth.
    // clientToken 一并返回：侧边栏插件面板（dist/client.js）拿不到 SSR 注入的 token，
    // 首次请求前先读这里，否则 /api/* 全部 401，面板会一直显示「未就绪」。
    return send(res, 200, { ok: true, accounts: store.list().length, host: 'in-process', clientToken: cfg.clientToken ?? '' });
  }

  if (!authorized(req, url)) return send(res, 401, { ok: false, error: 'invalid hub token' });

  try {
    if (req.method === 'GET' && url.pathname === '/api/state') {
      const refresh = url.searchParams.get('refresh') === '1';
      return send(res, 200, await stateCached({ refresh }));
    }

    if (req.method === 'POST' && url.pathname === '/api/switch') {
      await handleSwitch(res, JSON.parse((await readBody(req)) || '{}'));
    }

    if (req.method === 'POST' && url.pathname === '/api/refresh') {
      const body = JSON.parse((await readBody(req)) || '{}');
      if (body?.all === true) return send(res, 200, { ok: true, results: await refreshAllCredits() });
      if (typeof body?.uid === 'string') return send(res, 200, { ok: true, credits: await refreshCredits(body.uid) });
      return send(res, 400, { ok: false, error: 'uid or all:true required' });
    }

    if (req.method === 'GET' && url.pathname === '/api/login/codebuddy/status') {
      return send(res, 200, { ok: true, codebuddy: codebuddyStatus() });
    }

    if (req.method === 'POST' && url.pathname === '/api/login/codebuddy') {
      const body = JSON.parse((await readBody(req)) || '{}');
      const session = readCodebuddySession({});
      // CodeBuddy 登录的一定是国际版；显式区域优先，便于用户纠正。
      const region = normalizeRegion(body?.region ?? 'global');
      const probe = await probeToken(apiFor(region, cfg.api.timeoutMs), session.accessToken);
      const account = store.upsert(
        {
          token: session.accessToken,
          refreshToken: session.refreshToken,
          obtainedBy: 'codebuddy-state',
          nickname: session.nickname,
          uin: session.uin,
          type: session.type,
          region,
          baseURL: REGIONS[region].baseURL,
        },
        { makeActive: body?.makeActive === true },
      );
      cache = { state: null, at: 0 };
      let aligned = null;
      if (body?.makeActive === true) {
        const raw = store.raw(account.uid);
        const health = await proxyHealth(cfg.proxy);
        if (health.up) {
          await switchAccount({
            proxy: cfg.proxy,
            accountSnapshot: cfg.workbuddy.accountSnapshot,
            account: raw,
            log,
          });
          store.setActive(account.uid);
          aligned = await alignUpstream(cfg.proxy, region, log);
        }
      }
      return send(res, 200, { ok: true, account, region, probe, upstream: aligned });
    }

    if (req.method === 'POST' && url.pathname === '/api/login/qr/start') {
      const body = JSON.parse((await readBody(req)) || '{}');
      const region = normalizeRegion(body?.region);
      const started = await startQrSignin({ region });
      return send(res, 200, { ok: true, region, ...started });
    }

    if (req.method === 'POST' && url.pathname === '/api/login/qr/poll') {
      const body = JSON.parse((await readBody(req)) || '{}');
      const stateToken = String(body?.stateToken ?? '');
      if (stateToken.length === 0) return send(res, 400, { ok: false, error: 'stateToken required' });
      const result = await pollQrSignin({ stateToken });
      if (result.status !== 'ready') return send(res, 200, { ok: true, ...result });
      // 拿到 access_token → 入库（默认设为当前反代账号，扫码用户明确点了"用作当前账号"）
      const described = describeToken(result.token);
      const region = normalizeRegion(result.region ?? body?.region);
      const account = store.upsert(
        {
          token: result.token,
          refreshToken: result.refreshToken,
          obtainedBy: 'wechat-qr',
          nickname: described?.nickname,
          region,
          baseURL: REGIONS[region].baseURL,
        },
        { makeActive: body?.makeActive === true },
      );
      cache = { state: null, at: 0 };
      if (body?.makeActive === true) {
        // 同步写 token.json，让反代立刻用新账号（失败不回滚入库，由 switch 的探针负责）
        try {
          const raw = store.raw(account.uid);
          const health = await proxyHealth(cfg.proxy);
          if (!health.up) throw new Error('proxy offline: ' + (health.error || cfg.proxy.baseURL));
          const validity = await probeToken(apiFor(raw.region, cfg.api.timeoutMs), raw.token);
          if (!validity.ok) throw new Error('token rejected: ' + validity.error);
          await switchAccount({
            proxy: cfg.proxy,
            accountSnapshot: cfg.workbuddy.accountSnapshot,
            account: raw,
            log: (entry) => log({ route: 'qr-switch', ...entry }),
          });
          store.setActive(account.uid);
        } catch (error) {
          return send(res, 200, { ok: true, status: 'ready', account, switchError: String(error?.message ?? error) });
        }
      }
      return send(res, 200, { ok: true, status: 'ready', account });
    }

    if (req.method === 'POST' && url.pathname === '/api/login/token') {
      const body = JSON.parse((await readBody(req)) || '{}');
      const pasted = normalizePastedToken(body?.token);
      const described = describeToken(pasted);
      if (described === null) return send(res, 400, { ok: false, error: 'not a JWT / Bearer token' });
      const region = normalizeRegion(body?.region);
      const account = store.upsert(
        {
          token: pasted,
          obtainedBy: 'manual-paste',
          label: body?.label,
          nickname: described.nickname,
          region,
          baseURL: REGIONS[region].baseURL,
        },
        { makeActive: body?.makeActive === true },
      );
      cache = { state: null, at: 0 };
      return send(res, 200, { ok: true, account });
    }

    if (req.method === 'POST' && url.pathname === '/api/login/scan') {
      const result = await scanWorkbuddyToken({ pluginDir: cfg.proxy.pluginDir });
      // 内存扫描通常一次带出多个账号（本机登录过的都在 WorkBuddy 进程里）。
      // 全部入库（makeActive=false），否则「新登录的账号」会被 pin 守卫挡在 hub 外 ——
      // 旧代码只 upsert token.json 那一条，而 pin 有效时 token.json 根本不更新。
      const memory = readMemoryTokens(cfg.proxy.pluginDir);
      const candidates = new Map();
      if (result.token && result.token.length > 20) {
        candidates.set(result.uid ?? '', { token: result.token, exp: result.exp, uid: result.uid, obtainedBy: 'memory-scan' });
      }
      for (const item of memory.accounts) {
        if (item.token.length < 20) continue;
        const existing = candidates.get(item.uid);
        if (existing === undefined || (item.exp ?? 0) > (existing.exp ?? 0)) {
          candidates.set(item.uid, { token: item.token, exp: item.exp, uid: item.uid, nickname: item.nickname, obtainedBy: 'memory-scan' });
        }
      }
      const saved = [];
      const failed = [];
      for (const record of candidates.values()) {
        try {
          saved.push(store.upsert({ ...record }, { makeActive: false }));
        } catch (error) {
          failed.push({ uid: record.uid ?? null, error: String(error?.message ?? error) });
        }
      }
      cache = { state: null, at: 0 };
      const best = saved.find((account) => account.uid === result.uid)
        ?? saved.sort((a, b) => (b.expiresInHours ?? 0) - (a.expiresInHours ?? 0))[0]
        ?? null;
      return send(res, 200, {
        ok: saved.length > 0,
        account: best,
        accounts: saved,
        imported: saved.length,
        failed,
        memoryFile: memory.file,
        ms: result.ms,
        source: result.source ?? 'mem-tokens',
      });
    }

    // 统一登录态扫描：巡检本机所有来源（WorkBuddy 快照/DB、CodeBuddy、反代 token、hub 库），
    // 只读，不写任何账号。import=1 时把有 token 但没入库的账号并入 hub（可选 makeActive）。
    if (req.method === 'GET' && url.pathname === '/api/login/scan-all') {
      const report = await scanAllAuth({
        workbuddyHome: cfg.workbuddy?.home,
        pluginDir: cfg.proxy.pluginDir,
      });
      return send(res, 200, { ok: true, ...report });
    }

    if (req.method === 'POST' && url.pathname === '/api/login/scan-all') {
      const body = JSON.parse((await readBody(req)) || '{}');
      const report = await scanAllAuth({
        workbuddyHome: cfg.workbuddy?.home,
        pluginDir: cfg.proxy.pluginDir,
      });
      if (body?.import !== true) return send(res, 200, { ok: true, ...report });
      // 入库：只导入「有 token 但不在 hub」的账号；缺 token 的（如仅快照有 uid）跳过并报原因。
      const imported = [];
      const skipped = [];
      for (const account of report.accounts) {
        if (account.inHub) continue;
        if (account.hasToken !== true) {
          skipped.push({ uid: account.uid, nickname: account.nickname, reason: '该来源只有账号元信息，没有可用 token，无法直接入库（需用该账号扫码或粘贴 token）' });
          continue;
        }
        const detail = (account.details ?? []).find((d) => d.hasToken === true) ?? {};
        const region = normalizeRegion(body?.region ?? account.region ?? detail.domain ?? 'cn');
        const saved = store.upsert(
          {
            token: detail.token,
            refreshToken: detail.refreshToken,
            exp: account.exp ?? undefined,
            uid: account.uid,
            nickname: account.nickname,
            obtainedBy: 'auth-scan',
            region,
            baseURL: REGIONS[region].baseURL,
          },
          { makeActive: body?.makeActive === true && imported.length === 0 },
        );
        imported.push(saved);
      }
      if (imported.length > 0) cache = { state: null, at: 0 };
      return send(res, 200, { ok: true, imported, skipped, ...report });
    }

    if (req.method === 'POST' && url.pathname === '/api/account/region') {
      const body = JSON.parse((await readBody(req)) || '{}');
      if (typeof body?.uid !== 'string') return send(res, 400, { ok: false, error: 'uid required' });
      const account = store.setRegion(body.uid, body?.region);
      cache = { state: null, at: 0 };
      return send(res, 200, { ok: true, account });
    }

    if (req.method === 'POST' && url.pathname === '/api/proxy/unpin') {
      try {
        const file = readTokenFile(cfg.proxy.pluginDir);
        const record = JSON.parse(readFileSync(file, 'utf8'));
        delete record.pinned;
        writeFileSync(file, JSON.stringify(record), 'utf8');
        cache = { state: null, at: 0 };
        return send(res, 200, { ok: true, unpinned: true, uid: record.sub ?? null });
      } catch (error) {
        return send(res, 500, { ok: false, error: String(error?.message ?? error) });
      }
    }

    if (req.method === 'POST' && url.pathname === '/api/account/label') {
      const body = JSON.parse((await readBody(req)) || '{}');
      store.setLabel(body?.uid, body?.label);
      cache = { state: null, at: 0 };
      return send(res, 200, { ok: true });
    }

    if (req.method === 'POST' && url.pathname === '/api/account/remove') {
      const body = JSON.parse((await readBody(req)) || '{}');
      store.remove(body?.uid);
      cache = { state: null, at: 0 };
      return send(res, 200, { ok: true });
    }

    // 反代最近请求（流量页可视化）：透传 wb-proxy 的 GET /requests（环形缓冲，带鉴权）。
    if (req.method === 'GET' && url.pathname === '/api/proxy/requests') {
      const limit = Math.min(Number(url.searchParams.get('limit')) || 200, 200);
      try {
        const target = `${String(cfg.proxy.baseURL).replace(/\/+$/u, '')}/requests?limit=${limit}`;
        const response = await fetch(target, {
          headers: cfg.proxy.clientToken ? { 'x-api-key': cfg.proxy.clientToken } : {},
          signal: AbortSignal.timeout(5000),
        });
        const payload = await response.json();
        if (!response.ok || payload?.ok !== true) {
          return send(res, 502, { ok: false, error: `proxy /requests ${response.status}`, requests: [] });
        }
        return send(res, 200, { ok: true, proxyUrl: cfg.proxy.baseURL, count: payload.count ?? 0, requests: payload.requests ?? [], at: Date.now() });
      } catch (error) {
        return send(res, 502, { ok: false, error: String(error?.message ?? error), requests: [] });
      }
    }

    return send(res, 404, { ok: false, error: `no route ${req.method} ${url.pathname}` });
  } catch (error) {
    const message = String(error?.message ?? error);
    log({ route: url.pathname, status: 500, error: message });
    if (res.headersSent || res.writableEnded) return;
    return send(res, 500, { ok: false, error: message });
  }
}

const CREDIT_POLL_MS = Math.max(60_000, Number(cfg.poll?.creditsMs ?? 300_000));

/** Read-only snapshot of how this service resolved its config - used by /__status. */
export function describeHub() {
  return {
    home: cfg.home,
    configFile: cfg.configFile,
    proxy: { baseURL: cfg.proxy.baseURL, pluginDir: cfg.proxy.pluginDir },
    workbuddy: cfg.workbuddy,
    accounts: store.list().length,
    activeUid: store.list().find((account) => account.active)?.uid ?? null,
    creditPollMs: CREDIT_POLL_MS,
  };
}

/**
 * Start the side effects the old standalone process ran on listen(): one initial credit
 * refresh plus the unref'd polling timer.
 *
 * @param {{onLog?: (entry: object) => void}} [options]
 * @returns {() => void} dispose - idempotent
 */
export function startHub({ onLog } = {}) {
  const sink = typeof onLog === 'function' ? onLog : null;
  if (sink !== null) logSinks.add(sink);
  if (store.list().length > 0) {
    refreshAllCredits().catch((error) => log({ route: 'boot', error: String(error?.message ?? error) }));
  }
  const timer = setInterval(() => {
    refreshAllCredits().catch((error) => log({ route: 'poll', error: String(error?.message ?? error) }));
  }, CREDIT_POLL_MS);
  if (typeof timer.unref === 'function') timer.unref();
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    clearInterval(timer);
    if (sink !== null) logSinks.delete(sink);
  };
}

let service = null;

/**
 * Process-wide singleton: the account store and the credit cache are stateful, so two Host
 * entries must never produce two stores over the same accounts.json.
 *
 * @param {{onLog?: (entry: object) => void}} [options]
 */
export function createHubService(options = {}) {
  if (service === null) service = { handler, describe: describeHub, start: startHub };
  if (typeof (options && options.onLog) === 'function') logSinks.add(options.onLog);
  return service;
}

export default createHubService;
