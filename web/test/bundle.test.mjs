/**
 * bundle 冒烟：把 build.mjs 产出的 client.js 放进一个 vm 上下文里执行，
 * 验证它确实是"注册型组合脚本"（window.__ModuleLoader__.load + factory 返回 {name, apply}），
 * 并且 apply() 注册的两个槽 id/key 与 lead 的 dist/client.js 完全一致。
 *
 *   node dsh-hub/web/test/bundle.test.mjs [bundlePath]
 */
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const HERE = dirname(fileURLToPath(import.meta.url));
const TARGET = process.argv[2] === undefined
  ? resolve(HERE, '../../dist/client.js')
  : resolve(process.cwd(), process.argv[2]);

const source = await readFile(TARGET, 'utf8');

const registrations = [];
const ctx = {
  React: {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: (value) => [value, () => {}],
    useEffect: () => {},
    useRef: (value) => ({ current: value ?? null }),
    useSyncExternalStore: () => ({ state: null, error: null, loading: true, busy: false }),
  },
};
const sandbox = {
  console,
  window: {
    __ModuleLoader__: {
      load(registration) {
        registrations.push(registration);
      },
    },
  },
  require: (name) => {
    if (name === 'react') return ctx.React;
    throw new Error('unexpected require: ' + name);
  },
  globalThis: { React: ctx.React },
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
};
sandbox.globalThis = sandbox;

vm.createContext(sandbox);
vm.runInContext(source, sandbox, { filename: TARGET });

assert.equal(registrations.length, 1, '组合脚本必须恰好注册一次');
const registration = registrations[0];
assert.equal(typeof registration.factory, 'function');

const exported = registration.factory((name) => {
  if (name === 'react') return ctx.React;
  throw new Error('factory requested unexpected module: ' + name);
});
assert.equal(module_ok(exported), true, 'factory 必须返回 { name, apply }');

/** vm 里创建的对象原型来自另一个 realm，不能拿 node 侧的对象字面量深比，只做形状检查。 */
function module_ok(value) {
  return value !== null && typeof value === 'object' && typeof value.apply === 'function';
}

const slots = [];
const pluginCtx = {
  slots: {
    inject(name, factory) {
      factory();
    },
    register(options) {
      slots.push({ name: options.name, id: options.id, key: options.key, order: options.order, label: options.label });
      return { options };
    },
  },
  effect(factory) {
    const dispose = factory();
    if (typeof dispose === 'function') dispose();
  },
};
exported.apply(pluginCtx);

assert.equal(slots.length, 2, '必须注册两个槽');
assert.deepEqual(
  slots.map((slot) => [slot.name, slot.id ?? slot.key]),
  [['sidebar.panellist', 'dsh-hub'], ['main', 'dsh-hub']],
);
assert.equal(slots[0].label, 'DSH Hub');
assert.equal(typeof slots[0].order, 'number');

console.log('bundle ok: ' + TARGET);
console.log('  id      ', registration.id);
console.log('  module  ', exported.name);
console.log('  slots   ', JSON.stringify(slots));
