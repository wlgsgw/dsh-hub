/**
 * DSH Hub — 页面组装 + 槽注册（ESM）。
 *
 * 导出三样：
 *   HubPage         主区域页面（5 个 tab）
 *   apply(ctx)      宿主客户端插件入口：注册 sidebar.panellist + main 两个槽
 *   mount(el, opts) 独立挂载：给老 iframe 版面板 / 本地调试页复用同一套组件
 *
 * 槽契约（本机安装包实测，见 .agent-tmp/team-brief-facts-2.md）：
 *   sidebar.panellist  kind=list   owner props { size, active }   元数据 { id, order, label }
 *   main               kind=keyed  元数据 { key }，key 必须与侧栏那条 id 相同
 *   → 两处都用 PANEL_ID = 'dsh-hub'。
 *
 * 模块边界（决定 build.mjs 怎么写）：
 *   · state.js / panels.js 依赖很轻，用 ESM import（单测直接 import 真实文件）；
 *   · 本文件是入口，宿主加载后必须立刻可用，所以它对内用 __require()——宿主 boot 会提供
 *     CommonJS 风格的 require，build.mjs 在 bundle 里也注册了同名模块。这样 apply()
 *     永远不会踩到打包器改写的命名空间对象，也不会出现 TDZ。
 *
 * React 依赖：宿主先把 'react' 交给 require（或在 globalThis.React 上放一份），本模块
 * 通过 state.js 的 getReact() 取，不直接 import 'react'，因此 node 下也能加载做单测。
 */
import { actions, getReact, normalizeState, setReact } from './state.js';
import CSS from './app.css.js';
import { PANEL_ID, PANEL_ORDER, PANEL_NAME } from './meta.js';

/** 宿主 boot 交下来的 require（factory 的第一个参数）；apply 时写入。 */
let hostRequire = null;

/** 包内模块（打包器注册表里有的名字），不走宿主 require。 */
const LOCAL_MODULES = new Set(['state.js', 'panels.js', 'meta.js', 'index.js', 'app.css.js']);

/**
 * 入口专用 require：
 *   · 包内模块 → 打包器注册表（__wbhRequire）；
 *   · 真实依赖（react）→ 宿主的 factory require，退回 __wbhRequire。
 */
const req = (name) => {
  if (!LOCAL_MODULES.has(name)) {
    if (typeof hostRequire === 'function') return hostRequire(name);
  }
  if (typeof __wbhRequire === 'function') return __wbhRequire(name);
  throw new Error('dsh-hub: require() 不可用，无法加载 ' + name);
};

/** factory 里把宿主 require 交给入口模块。 */
export function setHostRequire(fn) {
  hostRequire = typeof fn === 'function' ? fn : null;
}

const h = (...args) => getReact().createElement(...args);

/** 构建指纹：每次 build 重写，用来判断浏览器是否加载了新 bundle。 */
const BUILD_STAMP = "rmwq1c8kz";

function useHook(name, ...args) {
  return getReact()[name](...args);
}

/** 订阅 store：React 18 用 useSyncExternalStore，老版本退回 useState + subscribe。 */
export function useHubSnapshot(store) {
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

/** 样式只注入一次；宿主卸载重挂也不会重复堆 style 标签。 */
export function useStyles(doc = typeof document === 'undefined' ? null : document) {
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

/** 侧栏图标：沿用旧 SSR 面板的视觉（卡片 + 磁条 + LED）。 */
export function Glyph(props) {
  const size = typeof props?.size === 'number' ? props.size : 16;
  return h(
    'svg',
    { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
    h('rect', { x: 1.5, y: 4, width: 13, height: 9, rx: 2.2, stroke: 'currentColor', strokeWidth: 1.4 }),
    h('path', { d: 'M1.5 7h13', stroke: 'currentColor', strokeWidth: 1.2, opacity: 0.55 }),
    h('circle', { cx: 11.2, cy: 10, r: 1.15, fill: 'currentColor' }),
  );
}

/**
 * 页面主体。
 * @param {{store?: object, loginUrl?: string, initialTab?: string}} props
 */
export function HubPage(props) {
  useStyles();
  const store = props.store ?? defaultStore();
  const snapshot = useHubSnapshot(store);
  const [tab, setTab] = useHook('useState', props.initialTab ?? 'accounts');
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
        if (result === null) return;
        setNotice(
          result.verified === true
            ? '已切换，探针 200 通过'
            : result.verified === false
              ? '已切换，但探针失败'
              : '已切换，反代离线未验证',
        );
      });
    },
    onRefresh(uid) {
      return store.run('刷新积分', () => actions.refreshCredentials(uid));
    },
    onRemove(account) {
      const label = account.label || account.nickname || account.uid;
      if (typeof globalThis.confirm === 'function' && globalThis.confirm('从 hub 移除 ' + label + '？（不动 WorkBuddy）') !== true) return;
      return store.run('移除中', () => actions.removeAccount(account.uid));
    },
    onScan() {
      return store.run('扫描中', () => actions.scanLogin());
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
      // 轮询不占用全局 busy，失败时把错误交给卡片自己显示
      return actions.pollQr(stateToken, makeActive).then((result) => {
        if (result !== null && result.status === 'ready' && typeof store.refresh === 'function') store.refresh();
        return result;
      }).catch((error) => ({ status: 'error', message: error && error.message ? error.message : String(error) }));
    },
  };

  const TABS = req('panels.js').TABS;
  const active = TABS.find((entry) => entry.id === tab) ?? TABS[0];
  const Body = active.component;
  const bodyProps = {
    state,
    busy,
    notice,
    onSwitch: handlers.onSwitch,
    onRefresh: handlers.onRefresh,
    onRemove: handlers.onRemove,
    onScan: handlers.onScan,
    onPaste: handlers.onPaste,
    onStartQr: handlers.onStartQr,
    onPollQr: handlers.onPollQr,
    onSetRegion: handlers.onSetRegion,
    onCodebuddyStatus: handlers.onCodebuddyStatus,
    onImportCodebuddy: handlers.onImportCodebuddy,
    regions: state === null ? [] : state.regions,
  };
  const lowCredit = state !== null && state.alarm ? state.alarm.lowCredit : 50;

  return h(
    'div',
    { className: 'wbh-root' },
    h(
      'div',
      { className: 'wbh-head' },
      h('h2', null, 'DSH Hub'),
      h('span', { className: 'wbh-pill', title: '构建指纹' }, BUILD_STAMP),
      state === null
        ? null
        : h('span', { className: 'wbh-pill ' + (state.proxy.health.up ? 'ok' : 'bad') }, '反代 ' + (state.proxy.health.up ? '在线' : '离线')),
      state === null
        ? null
        : h('span', { className: 'wbh-pill ' + (state.proxy.aligned ? 'ok' : 'warn') }, state.proxy.aligned ? '账号对齐' : '账号不一致'),
      state === null ? null : h('span', { className: 'wbh-pill' }, state.accounts.length + ' 个账号'),
      state === null || state.credits === null
        ? null
        : h('span', { className: 'wbh-pill ' + (state.credits.left <= lowCredit ? 'warn' : 'ok') }, '剩余 ' + state.credits.left.toFixed(2)),
      h('span', { className: 'wbh-spacer' }),
      busy ? h('span', { className: 'wbh-note' }, snapshot.busyLabel || '处理中…') : null,
      h('button', { className: 'wbh-btn', disabled: busy, onClick: () => store.refresh() }, '刷新'),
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
      snapshot.error === null ? null : h('div', { className: 'wbh-err' }, snapshot.error),
      notice === null ? null : h('div', { className: 'wbh-note' }, notice),
      state === null
        ? h('div', { className: 'wbh-note' }, snapshot.loading ? '加载中…' : 'DSH Hub 未就绪：' + (snapshot.error ?? '等待数据'))
        : h(Body, { ...handlers, ...bodyProps, loginUrl: props.loginUrl }),
    ),
  );
}

/** 单例 store：同一页面里不同挂载点共享轮询与错误态。 */
let sharedStore = null;
export function defaultStore(options) {
  if (sharedStore === null) sharedStore = req('state.js').createHubStore(options);
  return sharedStore;
}
/** 测试用：丢弃单例。 */
export function resetStore() {
  if (sharedStore !== null) sharedStore.stop();
  sharedStore = null;
}

/**
 * 独立挂载（iframe 版 / 手写调试页）：React 与 ReactDOM 由调用方注入。
 * @returns {{ unmount: () => void }}
 */
export function mount(el, options = {}) {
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

/** 从宿主 require 取 React 并注入；宿主没给就退回 globalThis.React。 */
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

/** 客户端插件入口：两个槽、同一个 id，注册即生效。 */
export function apply(ctx, config) {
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

export const name = PANEL_ID;

export default { name: PANEL_ID, apply, HubPage, Glyph, mount };

export { actions, normalizeState, setReact, PANEL_ID, PANEL_NAME, PANEL_ORDER, CSS };
