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
import { appendFileSync, mkdirSync } from 'node:fs';
import { readConfig } from './paths.mjs';
import { AccountStore } from './store.mjs';
import { describeToken, normalizePastedToken, scanWorkbuddyToken } from './login.mjs';
import { codebuddyStatus, readCodebuddySession } from './codebuddy-scan.mjs';
import { pollQrSignin, startQrSignin } from './qrsignin.mjs';
import { REGIONS, apiFor, normalizeRegion } from './regions.mjs';
import { fetchAccounts, fetchCheckin, fetchCredits, probeToken } from './upstream.mjs';
import { alignUpstream, switchAccount, readTokenFile } from './switch.mjs';
import { accountsAligned, proxyHealth, readProxyToken, readSnapshot } from './health.mjs';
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
  if (!cfg.clientToken) return true;
  const header = req.headers['x-api-key'] ?? req.headers.authorization?.replace(/^Bearer\s+/iu, '');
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

  // Gate 2: the stored token must still be accepted by WorkBuddy. A rejected token in
  // token.json makes the proxy rescan process memory (~2 min of failures) - never write one.
  const validity = await probeToken(apiFor(account.region, cfg.api.timeoutMs), account.token);
  if (!validity.ok) return reply(res, 409, { ok: false, error: 'token rejected: ' + validity.error });
  if (dryRun) return reply(res, 200, { ok: true, dryRun: true, uid, left: validity.left });

  try {
    const result = await switchAccount({
      proxy: cfg.proxy,
      accountSnapshot: cfg.workbuddy.accountSnapshot,
      account,
      log,
    });
    store.setActive(uid);
    // 区域切换必须同时把反代出网点挪到同一片云，否则 token 会被对面的网关拒掉。
    const aligned = await alignUpstream(cfg.proxy, account.region, log);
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
    return reply(res, 200, { ok: true, region: account.region, upstream: aligned, ...result });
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
    return send(res, 200, { ok: true, accounts: store.list().length, host: 'in-process' });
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
      const account = store.upsert(
        { token: result.token, exp: result.exp, uid: result.uid, obtainedBy: 'memory-scan' },
        { makeActive: false },
      );
      cache = { state: null, at: 0 };
      return send(res, 200, { ok: true, account, ms: result.ms });
    }

    if (req.method === 'POST' && url.pathname === '/api/account/region') {
      const body = JSON.parse((await readBody(req)) || '{}');
      if (typeof body?.uid !== 'string') return send(res, 400, { ok: false, error: 'uid required' });
      const account = store.setRegion(body.uid, body?.region);
      cache = { state: null, at: 0 };
      return send(res, 200, { ok: true, account });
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
