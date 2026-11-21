/**
 * DSH Hub — 前端数据层（ESM，零依赖）。
 *
 * 浏览器里由 dist/client.js 的 factory 预先给 globalThis.React 打标，这里只负责
 * "拿数据 + 轮询 + 错误态"；React 由调用方用 setReact() 注入，因此本文件在 node
 * 下可以直接 import 做单测（不需要 React，也不碰 DOM）。
 *
 * 端点（全部同源，经宿主 /dsh-hub 前缀路由直连宿主进程内的服务，不监听任何端口；hub token 留在宿主侧）：
 *   GET  /api/state            聚合状态
 *   POST /api/switch           { uid, dryRun? }
 *   POST /api/refresh          { uid } | { all: true }
 *   POST /api/login/scan       {}
 *   POST /api/login/token      { token, makeActive? }
 *   POST /api/account/label    { uid, label }
 *   POST /api/account/remove   { uid }
 */

/** 默认同源前缀，与 lib/index.js 的 PREFIX 保持一致。 */
export const DEFAULT_BASE = '/dsh-hub';
export const DEFAULT_POLL_MS = 30000;

let React = null;

/** 宿主 boot 脚本先注入 globalThis.React；node 单测可跳过。 */
export function setReact(impl) {
  React = impl;
}

export function getReact() {
  if (React !== null) return React;
  const injected = typeof globalThis !== 'undefined' ? globalThis.React : undefined;
  if (injected !== null && injected !== undefined && typeof injected.createElement === 'function') {
    React = injected;
    return React;
  }
  throw new Error('DSH Hub: React 未注入（先调 setReact(React) 或让宿主写入 globalThis.React）');
}

/**
 * 统一请求：非 2xx 或 {ok:false} 一律抛 Error（message 取服务端 error 字段），
 * 与旧 SSR 面板的内联 api() 行为一致 —— 上层只需 catch 一次。
 *
 * @param {string} path  /api/... 或完整 URL（mock 测试可直接给绝对地址）
 * @param {object} [body] 有值 → POST + JSON body
 * @param {{base?: string, fetchImpl?: typeof fetch}} [options]
 */
export async function api(path, body, options = {}) {
  const base = options.base === undefined ? DEFAULT_BASE : options.base;
  const doFetch = options.fetchImpl ?? (typeof fetch === 'function' ? fetch : null);
  if (doFetch === null) throw new Error('DSH Hub: 当前环境没有 fetch');
  const url = /^https?:/iu.test(path) ? path : base + path;
  const init = { headers: { 'content-type': 'application/json' } };
  if (body !== undefined) {
    init.method = 'POST';
    init.body = JSON.stringify(body);
  }
  const response = await doFetch(url, init);
  let json = null;
  try {
    json = await response.json();
  } catch {
    json = { ok: false, error: 'bad json (HTTP ' + response.status + ')' };
  }
  if (json === null || typeof json !== 'object') json = { ok: false, error: 'bad payload' };
  if (!response.ok || json.ok === false) throw new Error(json.error || 'HTTP ' + response.status);
  return json;
}

/** 取一次聚合状态。refresh=true 时服务端会先去 WorkBuddy 重新拉积分。 */
export function fetchState(options = {}) {
  return api(options.refresh === true ? '/api/state?refresh=1' : '/api/state', undefined, options);
}

/**
 * 轮询器：立即跑一次刷新，之后每 intervalMs 一次。
 * 刷新成功清空错误，失败只记录错误（保留上一次成功的数据，避免面板闪空）。
 */
export function createPoller(fetchOnce, intervalMs = DEFAULT_POLL_MS) {
  let timer = null;
  let inFlight = null;
  let stopped = false;

  const tick = () => {
    if (inFlight !== null) return inFlight;
    inFlight = Promise.resolve()
      .then(fetchOnce)
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  };

  return {
    tick,
    start() {
      if (stopped || timer !== null) return;
      timer = setInterval(() => {
        tick().catch(() => {});
      }, intervalMs);
      if (typeof timer === 'object' && timer !== null && typeof timer.unref === 'function') timer.unref();
    },
    stop() {
      stopped = true;
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    },
    get polling() {
      return inFlight !== null;
    },
  };
}

const STATE_KEYS = [
  'accounts',
  'activeUid',
  'proxy',
  'upstreamAccounts',
  'checkin',
  'credits',
  'usage',
  'curve',
  'curveDeltas',
  'alarm',
  'hub',
  'at',
];

/** 上游字段漂移时页面不崩：缺字段补默认值，多余字段原样保留。 */
export function normalizeState(raw) {
  const source = raw !== null && typeof raw === 'object' ? raw : {};
  const accounts = Array.isArray(source.accounts) ? source.accounts : [];
  const proxy = source.proxy !== null && typeof source.proxy === 'object' ? source.proxy : {};
  const usage = source.usage !== null && typeof source.usage === 'object' ? source.usage : {};
  const daily = Array.isArray(usage.daily) ? usage.daily : [];
  const sources = usage.sources !== null && typeof usage.sources === 'object' ? usage.sources : {};
  const today = usage.today !== null && typeof usage.today === 'object' ? usage.today : {};
  const regions = Array.isArray(source.regions) ? source.regions : [];
  const regionCounts =
    source.regionCounts !== null && typeof source.regionCounts === 'object' ? source.regionCounts : {};
  const next = {
    ...source,
    at: Number(source.at) || Date.now(),
    accounts: accounts.map((account) => ({
      ...account,
      region: typeof account.region === 'string' && account.region.length > 0 ? account.region : 'cn',
    })),
    regions,
    regionCounts,
    activeUid: source.activeUid ?? null,
    proxy: {
      ...proxy,
      health: proxy.health !== null && typeof proxy.health === 'object' ? proxy.health : { up: false, error: 'no health' },
      token: proxy.token !== null && typeof proxy.token === 'object' ? proxy.token : {},
      snapshot: proxy.snapshot !== null && typeof proxy.snapshot === 'object' ? proxy.snapshot : {},
      aligned: proxy.aligned === true,
    },
    upstreamAccounts:
      source.upstreamAccounts !== null && typeof source.upstreamAccounts === 'object'
        ? { available: false, accounts: [], ...source.upstreamAccounts }
        : { available: false, reason: 'missing' },
    checkin: source.checkin ?? null,
    credits: source.credits ?? null,
    usage: {
      ...usage,
      days: Number(usage.days) || daily.length || 30,
      daily,
      today: {
        workbuddyCredit: Number(today.workbuddyCredit) || 0,
        proxyRequests: Number(today.proxyRequests) || 0,
        proxyErrors: Number(today.proxyErrors) || 0,
        curveLoss: Number(today.curveLoss) || 0,
        unexplained: Number(today.unexplained) || 0,
      },
      sources: {
        workbuddy:
          sources.workbuddy !== null && typeof sources.workbuddy === 'object'
            ? { available: false, reason: null, ...sources.workbuddy }
            : { available: false, reason: 'missing' },
        proxy:
          sources.proxy !== null && typeof sources.proxy === 'object'
            ? { available: false, reason: null, totals: {}, ...sources.proxy }
            : { available: false, reason: 'missing', totals: {} },
        curve:
          sources.curve !== null && typeof sources.curve === 'object' ? { points: 0, ...sources.curve } : { points: 0 },
      },
      recentMessages: Array.isArray(usage.recentMessages) ? usage.recentMessages : [],
    },
    curve: Array.isArray(source.curve) ? source.curve : [],
    curveDeltas: Array.isArray(source.curveDeltas) ? source.curveDeltas : [],
    alarm: source.alarm !== null && typeof source.alarm === 'object' ? source.alarm : { lowCredit: 50 },
  };
  return next;
}

/**
 * 组件层用的状态容器：getSnapshot() 同步读，subscribe(fn) 返回退订函数。
 * 与 React 的 useSyncExternalStore 直接兼容，也允许纯 node 单测。
 */
export function createHubStore(options = {}) {
  const intervalMs = options.intervalMs ?? DEFAULT_POLL_MS;
  const fetchOnce = options.fetchOnce ?? (() => fetchState(options));
  let snapshot = {
    state: null,
    error: null,
    loading: true,
    busy: false,
    busyLabel: '',
    updatedAt: 0,
  };
  const listeners = new Set();

  const publish = (patch) => {
    snapshot = { ...snapshot, ...patch };
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        /* 单个订阅者异常不影响其他组件 */
      }
    }
  };

  const refresh = () => {
    publish({ loading: snapshot.state === null });
    return Promise.resolve()
      .then(fetchOnce)
      .then((raw) => {
        publish({ state: normalizeState(raw), error: null, loading: false, updatedAt: Date.now() });
        return snapshot.state;
      })
      .catch((failure) => {
        publish({ error: errorText(failure), loading: false });
        return null;
      });
  };

  const poller = createPoller(refresh, intervalMs);

  return {
    getSnapshot() {
      return snapshot;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh,
    start() {
      poller.start();
      return refresh();
    },
    stop() {
      poller.stop();
    },
    /**
     * 包一层操作：执行期间 busy=true 并对外抛错，成功后自动 refresh。
     * 失败写进 error 并返回 null（组件不炸，界面显示红字）。
     */
    async run(label, task) {
      publish({ busy: true, busyLabel: label ?? '', error: null });
      try {
        const result = await task();
        await refresh();
        return result;
      } catch (failure) {
        publish({ error: errorText(failure) });
        return null;
      } finally {
        publish({ busy: false, busyLabel: '' });
      }
    },
  };
}

function errorText(failure) {
  if (failure instanceof Error) return failure.message;
  return String(failure);
}

/** 动作 → 具体端点（组件只调 store.run，端点细节留在这里）。 */
export const actions = {
  state: fetchState,
  switchAccount: (uid, opts = {}) => api('/api/switch', { uid, dryRun: opts.dryRun === true }, opts),
  refreshCredentials: (uid, opts = {}) => api('/api/refresh', { uid }, opts),
  refreshAllCredentials: (opts = {}) => api('/api/refresh', { all: true }, opts),
  removeAccount: (uid, opts = {}) => api('/api/account/remove', { uid }, opts),
  labelAccount: (uid, label, opts = {}) => api('/api/account/label', { uid, label }, opts),
  scanLogin: (opts = {}) => api('/api/login/scan', {}, opts),
  startQr: (region, opts = {}) => api('/api/login/qr/start', { region }, opts),
  pollQr: (stateToken, makeActive, opts = {}) => api('/api/login/qr/poll', { stateToken, makeActive: makeActive === true }, opts),
  setRegion: (uid, region, opts = {}) => api('/api/account/region', { uid, region }, opts),
  codebuddyStatus: (opts = {}) => api('/api/login/codebuddy/status', undefined, opts),
  importCodebuddy: (region, makeActive, opts = {}) => api('/api/login/codebuddy', { region, makeActive: makeActive === true }, opts),
  pasteToken: (token, makeActive, opts = {}) => api('/api/login/token', { token, makeActive: makeActive === true, region: opts.region }, opts),
};

/** 轮询开关的键名：与旧 SSR 面板一致，缓存 30 秒页面可见性即可。 */
export function shouldPoll(doc = typeof document === 'undefined' ? null : document) {
  return doc === null || doc.visibilityState !== 'hidden';
}

export { STATE_KEYS };
