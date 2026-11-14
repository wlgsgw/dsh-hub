/**
 * state.js 单测（node，无需框架）：
 *   node dsh-hub/web/test/state.test.mjs
 *
 * 覆盖：api() 的鉴权/错误态、normalizeState() 的空壳兜底、createHubStore() 的一次轮询
 * （用 fixtures/state.live.json 这份真实 /api/state 返回做 mock fetch body）、以及 5 个面板组件
 * 在假 React/假 DOM 下能否被"渲染"（只调 createElement，不碰 DOM）。
 */
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import {
  api,
  actions,
  createHubStore,
  createPoller,
  fetchState,
  normalizeState,
  setReact,
} from '../state.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, '..', 'fixtures', 'state.live.json');

/** 最小 React 假实现：组件只调 createElement / useState / useEffect / useRef。 */
function fakeReact() {
  const effects = [];
  return {
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children };
    },
    useState(initial) {
      return [typeof initial === 'function' ? initial() : initial, () => {}];
    },
    useEffect(fn) {
      effects.push(fn);
    },
    useRef(initial) {
      return { current: initial ?? null };
    },
    effects,
  };
}

function fakeResponse(json, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => json,
  };
}

const results = [];
async function check(name, task) {
  try {
    await task();
    results.push('ok   ' + name);
  } catch (error) {
    results.push('FAIL ' + name + ' → ' + (error && error.message ? error.message : error));
    process.exitCode = 1;
  }
}

const live = JSON.parse(await readFile(FIXTURE, 'utf8'));

await check('api(): 200 + ok:true 返回 json', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push([url, init]);
    return fakeResponse({ ok: true, value: 1 });
  };
  const json = await api('/api/state', undefined, { fetchImpl });
  assert.equal(json.value, 1);
  assert.equal(calls[0][0], '/dsh-hub/api/state');
  assert.equal(calls[0][1].method, undefined);
});

await check('api(): POST 带 body 且 method=POST', async () => {
  let seen = null;
  const fetchImpl = async (url, init) => {
    seen = { url, init };
    return fakeResponse({ ok: true });
  };
  await api('/api/switch', { uid: 'u-1' }, { fetchImpl });
  assert.equal(seen.init.method, 'POST');
  assert.deepEqual(JSON.parse(seen.init.body), { uid: 'u-1' });
});

await check('api(): ok:false 抛服务端 error 文案', async () => {
  const fetchImpl = async () => fakeResponse({ ok: false, error: 'token rejected: 401' });
  await assert.rejects(() => api('/api/switch', { uid: 'x' }, { fetchImpl }), /token rejected/);
});

await check('api(): HTTP 500 无非 JSON 时给出 HTTP 状态', async () => {
  const fetchImpl = async () => ({ ok: false, status: 500, json: async () => { throw new Error('bad'); } });
  await assert.rejects(() => api('/api/state', undefined, { fetchImpl }), /HTTP 500/);
});

await check('fetchState({refresh:true}) 带上 ?refresh=1', async () => {
  let url = '';
  const fetchImpl = async (input) => {
    url = input;
    return fakeResponse({ ok: true });
  };
  await fetchState({ refresh: true, fetchImpl });
  assert.equal(url, '/dsh-hub/api/state?refresh=1');
});

await check('normalizeState(): 空对象不炸，字段齐全', async () => {
  const state = normalizeState({});
  assert.deepEqual(state.accounts, []);
  assert.equal(state.proxy.aligned, false);
  assert.equal(state.proxy.health.up, false);
  assert.deepEqual(state.usage.daily, []);
  assert.equal(state.usage.today.unexplained, 0);
  assert.equal(state.usage.sources.curve.points, 0);
  assert.deepEqual(state.curve, []);
  assert.equal(state.alarm.lowCredit, 50);
});

await check('normalizeState(): 真实 /api/state 样本原样保留关键字段', async () => {
  const state = normalizeState(live);
  assert.equal(state.accounts.length, 1);
  assert.equal(state.accounts[0].active, true);
  assert.equal(state.credits.left, live.credits.left);
  assert.equal(state.credits.groups.length, 4);
  assert.equal(state.usage.daily.length, 30);
  assert.equal(state.proxy.health.up, true);
  assert.equal(state.checkin.streakDays, 11);
  assert.equal(state.usage.today.unexplained, live.usage.today.unexplained);
});

await check('createHubStore(): 一次 refresh 后 snapshot 带数据、无错误', async () => {
  const store = createHubStore({ fetchOnce: async () => live, intervalMs: 60000 });
  const seen = [];
  const off = store.subscribe(() => seen.push(store.getSnapshot()));
  const state = await store.refresh();
  off();
  assert.equal(store.getSnapshot().error, null);
  assert.equal(store.getSnapshot().loading, false);
  assert.equal(state.accounts.length, 1);
  assert.ok(seen.length >= 2, '应至少发布两次（loading → 数据）');
  store.stop();
});

await check('createHubStore(): 失败保留错误、不抛', async () => {
  const store = createHubStore({
    fetchOnce: async () => {
      throw new Error('ECONNREFUSED 8788');
    },
  });
  const state = await store.refresh();
  assert.equal(state, null);
  assert.match(store.getSnapshot().error, /ECONNREFUSED/);
  assert.equal(store.getSnapshot().state, null);
  store.stop();
});

await check('createHubStore.run(): 失败写 error 并复位 busy', async () => {
  const store = createHubStore({ fetchOnce: async () => live });
  const original = actions.switchAccount;
  const result = await store.run('切换中', async () => {
    throw new Error('proxy offline');
  });
  assert.equal(result, null);
  assert.equal(store.getSnapshot().busy, false);
  assert.match(store.getSnapshot().error, /proxy offline/);
  assert.equal(typeof original, 'function');
  store.stop();
});

await check('createPoller(): 立即 tick 且并发不叠加', async () => {
  let count = 0;
  const poller = createPoller(async () => {
    count += 1;
  }, 60000);
  await Promise.all([poller.tick(), poller.tick()]);
  assert.equal(count, 1);
  poller.stop();
});

await check('actions 表覆盖全部端点', async () => {
  const names = Object.keys(actions).sort();
  assert.deepEqual(names, [
    'codebuddyStatus',
    'importCodebuddy',
    'labelAccount',
    'pasteToken',
    'pollQr',
    'refreshAllCredentials',
    'refreshCredentials',
    'removeAccount',
    'scanLogin',
    'setRegion',
    'startQr',
    'state',
    'switchAccount',
  ]);
});

const stateModule = await import('../state.js');
const panelsModule = await import('../panels.js');
const metaModule = await import('../meta.js');

await check('panels: 五个 tab 在假 React 下都能渲染', async () => {
  setReact(fakeReact());
  const panels = panelsModule;
  assert.deepEqual(panels.TABS.map((tab) => tab.id), ['accounts', 'credits', 'usage', 'login', 'diag']);
  const state = normalizeState(live);
  const props = {
    state,
    busy: false,
    loginUrl: 'http://127.0.0.1:8788/login',
    onSwitch: () => {},
    onRefresh: () => {},
    onRemove: () => {},
    onScan: () => {},
    onPaste: () => {},
  };
  for (const tab of panels.TABS) {
    const element = tab.component(props);
    assert.ok(element !== null && element !== undefined, tab.id + ' 渲染结果为空');
  }
  // 空状态也要能渲染（accounts 为空 / credits 为 null）
  const empty = normalizeState({});
  for (const tab of panels.TABS) tab.component({ ...props, state: empty });
  // 数字格式化与时间格式化
  assert.equal(panels.fmt(12.3456), '12.35');
  assert.equal(panels.fmt(undefined), '—');
  assert.equal(panels.short(0).length > 0, true);
});

await check('index: apply() 注册两个槽且 key/id 同名', async () => {
  setReact(fakeReact());
  // index.js 是入口，按设计通过 require 门面拿模块；单测里给它一个直通 require
  globalThis.__wbhRequire = (name) => ({ 'state.js': stateModule, 'panels.js': panelsModule, 'meta.js': metaModule })[name];
  const mod = await import('../index.js');
  const registered = [];
  const ctx = {
    slots: {
      inject(name, factory) {
        registered.push(['inject', name]);
        factory();
      },
      register(options, component) {
        registered.push(['register', options.name, options.id ?? options.key, typeof component]);
        return { options };
      },
    },
    effect: (factory) => {
      registered.push(['effect']);
      const dispose = factory();
      if (typeof dispose === 'function') dispose();
    },
  };
  mod.apply(ctx);
  const rows = registered.filter((row) => row[0] === 'register');
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], ['register', 'sidebar.panellist', 'dsh-hub', 'function']);
  assert.deepEqual(rows[1], ['register', 'main', 'dsh-hub', 'function']);
  assert.equal(mod.PANEL_ID, 'dsh-hub');
  assert.equal(typeof mod.CSS, 'string');
  assert.ok(mod.CSS.includes('.wbh-root'));
  mod.resetStore();
});

console.log(results.join('\n'));
const failed = results.filter((line) => line.startsWith('FAIL')).length;
console.log('\n' + (results.length - failed) + '/' + results.length + ' passed');
