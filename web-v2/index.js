/**
 * DSH Hub UI v2 — index（CJS 源码，由 splice-v2.mjs 拼进 dist/client.js）。
 *
 * 页面组装 + 槽注册。三个 tab：总览 / 用量 / 管理。
 * 顶栏：状态灯 + 副标题一行（出网 · 当前账号 · 对齐 · 账号数）+ 总积分 + 刷新。
 */
const { actions, getReact, normalizeState, setReact } = require("state.js");
const CSS = require("app.css.js").default;
const { PANEL_ID, PANEL_ORDER, PANEL_NAME } = require("meta.js");

let hostRequire = null;
const LOCAL_MODULES = new Set(['state.js', 'panels.js', 'meta.js', 'index.js', 'app.css.js']);

const req = (name) => {
  if (!LOCAL_MODULES.has(name)) {
    if (typeof hostRequire === 'function') return hostRequire(name);
  }
  if (typeof __wbhRequire === 'function') return __wbhRequire(name);
  throw new Error('dsh-hub: require() 不可用，无法加载 ' + name);
};

function setHostRequire(fn) {
  hostRequire = typeof fn === 'function' ? fn : null;
}

const h = (...args) => getReact().createElement(...args);
const panelsUtils = () => req('panels.js');
const sumCreditsOf = (accounts) => panelsUtils().sumCredits(accounts);
const fmtOf = (value, digits) => panelsUtils().fmt(value, digits);
const accountNameOf = (account) => panelsUtils().accountName(account);
const hostOf = (url) => panelsUtils().hostOf(url);

/** 构建指纹：判断浏览器是否加载了新 bundle。 */
const BUILD_STAMP = "hub-v2-20261128a";

function useHook(name, ...args) {
  return getReact()[name](...args);
}

exports.setHostRequire = setHostRequire;
function useHubSnapshot(store) {
  const React = getReact();
  const subscribe = (onChange) => store.subscribe(() => onChange());
  const getSnapshot = () => store.getSnapshot();
  if (typeof React.useSyncExternalStore === 'function') {
    return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  }
  const [snapshot, setSnapshot] = React.useState(getSnapshot());
  React.useEffect(() => {
    setSnapshot(getSnapshot());
    return store.subscribe(() => setSnapshot(getSnapshot()));
  }, [store]);
  return snapshot;
}

exports.useHubSnapshot = useHubSnapshot;
function useStyles(doc = typeof document === 'undefined' ? null : document) {
  useHook('useEffect', () => {
    if (doc === null) return undefined;
    if (doc.getElementById('wbh-style') !== null) return undefined;
    const style = doc.createElement('style');
    style.id = 'wbh-style';
    style.textContent = CSS;
    doc.head.appendChild(style);
    return undefined;
  }, [doc]);
}

exports.useStyles = useStyles;
function Glyph(props) {
  const size = typeof props?.size === 'number' ? props.size : 16;
  return h(
    'svg',
    { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
    h('rect', { x: 1.5, y: 4, width: 13, height: 9, rx: 2.2, stroke: 'currentColor', strokeWidth: 1.4 }),
    h('path', { d: 'M1.5 7h13', stroke: 'currentColor', strokeWidth: 1.2, opacity: 0.55 }),
    h('circle', { cx: 11.2, cy: 10, r: 1.15, fill: 'currentColor' }),
  );
}

exports.Glyph = Glyph;
function HubPage(props) {
  useStyles();
  const store = props.store ?? defaultStore();
  const snapshot = useHubSnapshot(store);
  const [tab, setTab] = useHook('useState', props.initialTab ?? 'overview');
  const [notice, setNotice] = useHook('useState', null);

  useHook('useEffect', () => {
    store.start();
    return () => {
      store.stop();
    };
  }, [store]);

  const state = snapshot.state;
  const busy = snapshot.busy;

  const handlers = {
    onSwitch(uid) {
      setNotice(null);
      return store.run('切换中', () => actions.switchAccount(uid)).then((result) => {
        if (result === null) {
          setNotice('切换失败：' + (store.getSnapshot().error || '未知错误'));
          return null;
        }
        const name = result.accountRegion ? '（' + result.accountRegion + '）' : '';
        setNotice(
          result.verified === true
            ? '已切换' + name + '，探针 200 通过'
            : result.verified === false
              ? '已切换' + name + '并写入 token.json；探针未通（token 已由 WorkBuddy 校验）'
              : '已切换' + name + '，反代离线未验证',
        );
        return result;
      });
    },
    onRefresh(uid) {
      return store.run('刷新积分', () => actions.refreshCredentials(uid)).then((result) => {
        if (result !== null) setNotice('积分已刷新');
        return result;
      });
    },
    onRefreshAll() {
      return store.run('刷新全部积分', () => actions.refreshAllCredentials()).then((result) => {
        if (result === null) return null;
        const list = Array.isArray(result.results) ? result.results : Array.isArray(result) ? result : [];
        const ok = list.filter((item) => item && item.ok === true).length;
        const failed = list.length - ok;
        setNotice('全部刷新完成：成功 ' + ok + (failed > 0 ? '，失败 ' + failed : '') + ' · 总积分 ' + fmtOf(sumCreditsOf((store.getSnapshot().state || {}).accounts || []).left));
        return result;
      });
    },
    onRemove(account) {
      const label = accountNameOf(account);
      if (typeof globalThis.confirm === 'function' && globalThis.confirm('从 hub 移除 ' + label + '？（不动 WorkBuddy）') !== true) return;
      return store.run('移除中', () => actions.removeAccount(account.uid));
    },
    onLabel(uid, label) {
      return store.run('改标签', () => actions.labelAccount(uid, label)).then((result) => {
        if (result !== null) setNotice('标签已保存');
        return result;
      });
    },
    onScan() {
      return store.run('扫描中', () => actions.scanLogin()).then((result) => {
        if (result === null) return null;
        const saved = Array.isArray(result.accounts) ? result.accounts : result.account ? [result.account] : [];
        const names = saved.map(accountNameOf);
        setNotice('扫描完成：入库 ' + saved.length + ' 个账号' + (names.length > 0 ? '（' + names.join('、') + '）' : '') + '。不切当前反代账号。');
        return result;
      });
    },
    onScanAll() {
      return store.run('快速入库', () => actions.scanAll()).then((result) => {
        if (result === null) return null;
        const imported = Array.isArray(result.imported) ? result.imported : [];
        const skipped = Array.isArray(result.skipped) ? result.skipped : [];
        setNotice('快速入库：新增 ' + imported.length + (imported.length > 0 ? '（' + imported.map(accountNameOf).join('、') + '）' : '') + (skipped.length > 0 ? '，跳过 ' + skipped.length + '（缺 token）' : ''));
        return result;
      });
    },
    onFetchRequests() {
      return actions.proxyRequests();
    },
    onPaste(token, makeActive, region) {
      return store.run('导入中', () => actions.pasteToken(token, makeActive, { region }));
    },
    onCodebuddyStatus() {
      return actions.codebuddyStatus().catch(() => ({ codebuddy: { available: false, reason: '请求失败' } }));
    },
    onImportCodebuddy(region, makeActive) {
      return store.run('读取 CodeBuddy', () => actions.importCodebuddy(region, makeActive)).then((result) => {
        if (result !== null && typeof store.refresh === 'function') store.refresh();
        return result;
      });
    },
    onSetRegion(uid, region) {
      return store.run('修改区域', () => actions.setRegion(uid, region));
    },
    onStartQr(region) {
      return store.run('生成二维码', () => actions.startQr(region)).catch((error) => {
        setNotice('生成二维码失败：' + (error && error.message ? error.message : String(error)));
        return null;
      });
    },
    onPollQr(stateToken, makeActive) {
      return actions.pollQr(stateToken, makeActive).then((result) => {
        if (result !== null && result.status === 'ready' && typeof store.refresh === 'function') store.refresh();
        return result;
      }).catch((error) => ({ status: 'error', message: error && error.message ? error.message : String(error) }));
    },
  };

  const TABS = req('panels.js').TABS;
  const active = TABS.find((entry) => entry.id === tab) ?? TABS[0];
  const Body = active.component;

  // 顶栏副标题：出网点 · 当前账号 · 对齐状态（异常才红）· 账号数
  const proxy = state === null ? null : state.proxy;
  const subParts = [];
  let subAlert = false;
  if (state !== null) {
    const egress = proxy.health && proxy.health.credit && proxy.health.credit.baseURL ? hostOf(proxy.health.credit.baseURL) : null;
    if (proxy.health && proxy.health.up === true) {
      subParts.push('反代 ' + (proxy.health.latencyMs ?? '?') + 'ms');
      if (egress !== null) subParts.push(egress);
    } else {
      subParts.push('反代离线');
      subAlert = true;
    }
    const activeAccount = (state.accounts || []).find((account) => account.active === true) ?? null;
    subParts.push('当前 ' + (activeAccount ? accountNameOf(activeAccount) : '—'));
    if (proxy.aligned !== true) {
      subParts.push('未对齐');
      subAlert = true;
    }
    subParts.push(state.accounts.length + ' 账号');
  }
  const sum = state === null ? null : sumCreditsOf(state.accounts);
  const lowCredit = state !== null && state.alarm ? Number(state.alarm.lowCredit) || 50 : 50;

  return h(
    'div',
    { className: 'wbh-root' },
    h(
      'div',
      { className: 'wbh-head' },
      h(
        'div',
        { className: 'wbh-brand' },
        h('span', {
          className: 'wbh-dot ' + (state === null ? '' : proxy.health && proxy.health.up ? 'ok' : 'bad'),
        }),
        h(
          'div',
          null,
          h('h2', { title: '构建 ' + BUILD_STAMP }, 'DSH Hub'),
          state === null
            ? null
            : h('div', { className: 'wbh-sub' + (subAlert ? ' alert' : '') }, subParts.join(' · ')),
        ),
      ),
      h('span', { className: 'wbh-spacer' }),
      sum !== null && sum.known > 0
        ? h(
            'div',
            { className: 'wbh-head-total' + (sum.left <= lowCredit ? ' low' : '') },
            h('span', { className: 'wbh-head-total-label' }, '总积分'),
            h('b', null, fmtOf(sum.left)),
          )
        : null,
      busy ? h('span', { className: 'wbh-busy' }, snapshot.busyLabel || '处理中…') : null,
      h('button', { className: 'wbh-btn sm', disabled: busy, onClick: () => store.refresh() }, '刷新'),
    ),
    h(
      'div',
      { className: 'wbh-tabs', role: 'tablist' },
      TABS.map((entry) =>
        h(
          'button',
          {
            key: entry.id,
            role: 'tab',
            className: 'wbh-tab' + (tab === entry.id ? ' on' : ''),
            'aria-selected': tab === entry.id ? 'true' : 'false',
            onClick: () => setTab(entry.id),
          },
          entry.label,
        ),
      ),
    ),
    h(
      'div',
      { className: 'wbh-body' },
      snapshot.error === null ? null : h('div', { className: 'wbh-alert bad' }, snapshot.error),
      notice === null ? null : h('div', { className: 'wbh-note' }, notice),
      state === null
        ? h('div', { className: 'wbh-note' }, snapshot.loading ? '加载中…' : 'DSH Hub 未就绪：' + (snapshot.error ?? '等待数据'))
        : h(Body, { ...handlers, state, busy, busyLabel: snapshot.busyLabel, notice, regions: state.regions, loginUrl: props.loginUrl, onGoUsage: () => setTab('usage'), onGoAdmin: () => setTab('admin') }),
    ),
  );
}

exports.HubPage = HubPage;
let sharedStore = null;
function defaultStore(options) {
  if (sharedStore === null) sharedStore = req('state.js').createHubStore(options);
  return sharedStore;
}

exports.defaultStore = defaultStore;
function resetStore() {
  if (sharedStore !== null) sharedStore.stop();
  sharedStore = null;
}

exports.resetStore = resetStore;
function mount(el, options = {}) {
  if (options.react !== undefined) setReact(options.react);
  const React = getReact();
  const ReactDOM = options.reactDom ?? globalThis.ReactDOM;
  if (ReactDOM === undefined || ReactDOM === null || typeof ReactDOM.createRoot !== 'function') {
    throw new Error('DSH Hub mount(): 需要 ReactDOM.createRoot（React 18+）');
  }
  const store = options.store ?? req('state.js').createHubStore(options.storeOptions);
  const root = ReactDOM.createRoot(el);
  root.render(h(HubPage, { store, loginUrl: options.loginUrl, initialTab: options.initialTab }));
  return {
    unmount() {
      store.stop();
      root.unmount();
    },
  };
}

exports.mount = mount;
function bindReact() {
  try {
    const impl = req('react');
    if (impl !== null && impl !== undefined && typeof impl.createElement === 'function') {
      setReact(impl);
      return true;
    }
  } catch {
    /* 宿主未提供 require('react')：退回 globalThis */
  }
  try {
    getReact();
    return true;
  } catch {
    return false;
  }
}

function apply(ctx, config) {
  bindReact();
  const store = defaultStore({ intervalMs: config && Number.isFinite(config.pollMs) ? config.pollMs : undefined });
  ctx.slots.inject('sidebar.panellist', () =>
    ctx.slots.register(
      { name: 'sidebar.panellist', id: PANEL_ID, order: PANEL_ORDER, label: 'DSH Hub', inject: () => ({}) },
      Glyph,
    ),
  );
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, inject: () => ({}) }, HubPage));
  if (typeof ctx.effect === 'function') ctx.effect(() => () => store.stop(), 'dsh-hub: poller');
}

exports.apply = apply;
const name = PANEL_ID;

exports.name = name;
exports.default = { name: PANEL_ID, apply, HubPage, Glyph, mount };

exports.actions = actions;
exports.normalizeState = normalizeState;
exports.setReact = setReact;
exports.PANEL_ID = PANEL_ID;
exports.PANEL_NAME = PANEL_NAME;
exports.PANEL_ORDER = PANEL_ORDER;
exports.CSS = CSS;
