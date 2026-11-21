#!/usr/bin/env node
/**
 * dsh-hub/web → dsh-hub/dist/client.js
 *
 * 宿主要的不是 ESM，而是"组合脚本"：把若干包文件按顺序拼成一段，用
 * window.__ModuleLoader__.load({ id, factory }) 注册。所以这里做一个最小打包器：
 *
 *   1. 每个模块包成 (function (require, module, exports) { ... })()，模块内的 ESM
 *      import/export 由 toCjs() 就地改写成 require / exports.*（保守实现：认不出的写法
 *      直接报错，不产出坏包）；
 *   2. 运行时 require：'react' → globalThis.React（也接受外层 require('react')），
 *      其余名字从模块注册表里按 CommonJS 语义执行（同步、带缓存）；
 *   3. 入口 index.js 通过 __wbhRequire() 取模块，最后注册 factory。
 *
 * 为什么要拼字符串：样式单一来源必须来自 app.css，而把多行字符串直接写进源码会在
 * node / PowerShell 各层反复被引号与转义咬到。JSON.stringify 生成的是单行、无换行的
 * 字面量，任何校验工具都不会误判。
 *
 * 用法：
 *   node dsh-hub/web/build.mjs                        # 写 ../dist/client.js
 *   node dsh-hub/web/build.mjs --out .agent-tmp/x.js  # 换输出路径（相对 cwd）
 *   node dsh-hub/web/build.mjs --check                # 只校验产物是否与源码一致
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const MODULES = ['state.js', 'panels.js', 'meta.js', 'app.css.js', 'index.js'];
const ENTRY = 'index.js';
const PACKAGE_ID = 'dsh-hub';

const args = process.argv.slice(2);
const outIndex = args.indexOf('--out');
const OUT = outIndex >= 0 ? resolve(process.cwd(), args[outIndex + 1]) : resolve(HERE, '../dist/client.js');
const CHECK_ONLY = args.includes('--check');

const IMPORT_RE = /^import\s+(.+?)\s+from\s+'(\.[^']+)';\s*$/u;

/** app.css → app.css.js；两者永远同步。 */
/**
 * 每行 CSS 输出成一个短字符串字面量再 join：单行不超过 200 字符，
 * 这样任何下游工具（编辑器、复制粘贴、代理脚本）都不会把长单行截断。
 */
async function syncCss() {
  const css = await readFile(join(HERE, 'app.css'), 'utf8');
  const lines = css.split('\n');
  const parts = [];
  for (let index = 0; index < lines.length; index += 1) {
    const isLast = index === lines.length - 1;
    parts.push('  ' + JSON.stringify(isLast ? lines[index] : lines[index] + '\n') + ',');
  }
  const body = [
    '/** 由 build.mjs 从 app.css 自动生成，请勿手改。 */',
    'const CSS = [',
    ...parts,
    '].join("");',
    '',
    'export default CSS;',
    '',
  ].join('\n');
  await writeFile(join(HERE, 'app.css.js'), body, 'utf8');
  return css.length;
}

/**
 * ESM → CJS 的最小改写（打包用）：import 变 require，export 变 exports.*。
 * 支持：import {a,b} / import X / import * as NS、export const|let|var|function|class、
 * export { a, b }、export default。多行对象字面量的 export const 用括号深度判断结束。
 */
function toCjs(source, file) {
  const out = [];
  const pending = [];
  const lines = source.split('\n');
  let depth = 0;
  let waiting = null;

  const flush = () => {
    for (const name of pending.splice(0)) out.push('exports.' + name + ' = ' + name + ';');
  };
  const scan = (text) => {
    for (const char of text) {
      if (char === '{' || char === '(' || char === '[') depth += 1;
      if (char === '}' || char === ')' || char === ']') depth -= 1;
    }
  };

  for (const line of lines) {
    const importMatch = line.match(IMPORT_RE);
    if (importMatch !== null) {
      const spec = importMatch[1].trim();
      const target = importMatch[2].replace(/^\.\//u, '');
      const required = 'require(' + JSON.stringify(target) + ')';
      const namespace = spec.match(/^\*\s+as\s+([A-Za-z_$][\w$]*)$/u);
      const named = spec.match(/^\{([^}]*)\}$/u);
      const plain = spec.match(/^([A-Za-z_$][\w$]*)$/u);
      if (namespace !== null) out.push('const ' + namespace[1] + ' = ' + required + ';');
      else if (named !== null) {
        const names = named[1].split(',').map((item) => item.trim()).filter(Boolean);
        out.push('const { ' + names.join(', ') + ' } = ' + required + ';');
      } else if (plain !== null) out.push('const ' + plain[1] + ' = ' + required + '.default;');
      else throw new Error(file + ': 不支持的 import 写法 → ' + line);
      continue;
    }
    if (/^import\b/u.test(line)) throw new Error(file + ': 不支持多行 / 副作用 import → ' + line);
    if (/^export\s+\*/u.test(line) || /^export\s*\{[^}]*\}\s*from/u.test(line)) {
      throw new Error(file + ': 不支持 re-export → ' + line);
    }

    if (/^export\s+default\s+/u.test(line)) {
      flush();
      out.push(line.replace(/^export\s+default\s+/u, 'exports.default = '));
      continue;
    }

    const named = line.match(/^export\s+(async\s+function|function|const|let|var|class)\s+([A-Za-z_$][\w$]*)/u);
    if (named !== null) {
      flush();
      const body = line.replace(/^export\s+/u, '');
      out.push(body);
      waiting = named[2];
      depth = 0;
      scan(body);
      if (depth <= 0 && !/[{[(]\s*$/u.test(body)) {
        pending.push(waiting);
        waiting = null;
      }
      continue;
    }

    const list = line.match(/^export\s*\{([^}]*)\};?\s*$/u);
    if (list !== null) {
      flush();
      for (const name of list[1].split(',').map((item) => item.trim()).filter(Boolean)) {
        const alias = name.split(/\s+as\s+/u);
        out.push('exports.' + (alias[1] ?? alias[0]) + ' = ' + alias[0] + ';');
      }
      continue;
    }
    if (/^export\b/u.test(line)) throw new Error(file + ': 不支持的 export 写法 → ' + line);

    out.push(line);
    if (waiting !== null) {
      scan(line);
      if (depth <= 0) {
        pending.push(waiting);
        waiting = null;
      }
    }
  }
  flush();
  return out.join('\n');
}

/** 运行时注入器：与宿主 factory(require) 一致的 CommonJS 语义。 */
const RUNTIME = [
  '  var __defs = Object.create(null);',
  '  var __cache = Object.create(null);',
  '',
  '  function __nodeRequire(name, hostRequire) {',
  '    var hit = __cache[name];',
  '    if (hit !== undefined) return hit.exports;',
  '    if (name === "react") {',
  '      var seed = typeof hostRequire === "function" ? hostRequire("react") : (typeof require === "function" ? require("react") : globalThis.React);',
  '      if (seed === undefined || seed === null) throw new Error("dsh-hub: react is not available");',
  '      globalThis.React = seed;',
  '      __cache[name] = { exports: seed };',
  '      return seed;',
  '    }',
  '    var def = __defs[name];',
  '    if (def === undefined) throw new Error("dsh-hub: unknown module " + name);',
  '    var mod = { exports: {} };',
  '    __cache[name] = mod;',
  '    def(__nodeRequire, mod, mod.exports);',
  '    return mod.exports;',
  '  }',
  '',
  '  // 入口门面：ESM 的 default 导出折回 require 习惯（含 named 合并）。',
  '  function __wbhRequire(name, hostRequire) {',
  '    var exported = __nodeRequire(name, hostRequire);',
  '    if (exported !== null && typeof exported === "object" && exported.default !== undefined) {',
  '      var merged = Object.assign({}, exported.default);',
  '      Object.assign(merged, exported);',
  '      return merged;',
  '    }',
  '    return exported;',
  '  }',
  '  globalThis.__wbhRequire = __wbhRequire;',
].join('\n');

/** 每次构建都改写 index.js 的 BUILD_STAMP，让页面能看出加载的是哪一版。 */
async function stampBuild() {
  const entry = join(HERE, 'index.js');
  const text = await readFile(entry, 'utf8');
  const next = 'r' + Date.now().toString(36);
  const updated = text.replace(/const BUILD_STAMP = "[^"]*";/, 'const BUILD_STAMP = "' + next + '";');
  if (updated !== text) await writeFile(entry, updated, 'utf8');
  return next;
}

async function bundle() {
  await stampBuild();
  const cssBytes = await syncCss();
  const parts = [];
  // 先登记模块工厂，再立即执行（等价于旧 dist/client.js 的顺次 IIFE）
  for (const file of MODULES) parts.push('  __defs[' + JSON.stringify(file) + '] = function (require, module, exports) {\n');
  parts.length = 0;

  const chunks = [];
  for (const file of MODULES) {
    const source = await readFile(join(HERE, file), 'utf8');
    const converted = toCjs(source, file);
    // 拆成数组 + join：避免任何外层工具把多行模板当成可插值文本
    chunks.push(
      '  __defs[' + JSON.stringify(file) + '] = function (require, module, exports) {',
      converted,
      '  };',
      '',
    );
  }

  const head = [
    '// dsh-hub — DSH Hub client bundle.',
    '// generated by dsh-hub/web/build.mjs — 不要手改；改源码请改 dsh-hub/web/*.js 后重新构建。',
    '//',
    '// 宿主契约：本文件被拼进 /plugins/dsh-hub/client.js??<ids>&rev=... 的组合脚本，必须',
    '// 通过 window.__ModuleLoader__.load({ id, factory }) 注册；文件里不能出现顶层 ESM import/export。',
    '// 槽：sidebar.panellist { id: "dsh-hub", label: "DSH Hub", order: 35 } + main { key: "dsh-hub" }。',
    '',
    '(function () {',
    '  var PACKAGE_ID = ' + JSON.stringify(PACKAGE_ID) + ';',
    RUNTIME,
    '',
  ].join('\n');

  const tail = [
    '',
    '  var hostRequire = typeof __dshRequire__ === "function" ? __dshRequire__ : null;',
'  var entry = __wbhRequire(' + JSON.stringify(ENTRY) + ', hostRequire);',
    '  window.__ModuleLoader__.load({',
    '    id: PACKAGE_ID,',
    '    factory: function (require) {',
'      __dshRequire__ = require;',
    '      var module = { exports: {} };',
    '      if (typeof entry.setHostRequire === "function") entry.setHostRequire(require);',
  '      module.exports = { name: entry.PANEL_ID || "dsh-hub", inject: ["slots"], apply: entry.apply };',
    '      return module.exports;',
    '    },',
    '  });',
    '})();',
    '',
  ].join('\n');

  const code = head + chunks.join('\n') + tail;
  if (CHECK_ONLY) {
    const existing = await readFile(OUT, 'utf8').catch(() => '');
    // BUILD_STAMP 每次 build 都会由 Date.now() 重写，属于构建指纹而非源码内容；
    // 比对时归一化，避免"刚 build 完 check 就失败"的假阴性。
    const normalize = (text) => text.replace(/const BUILD_STAMP = "[^"]*";/gu, 'const BUILD_STAMP = "<stamp>";');
    if (normalize(existing) !== normalize(code)) {
      process.exitCode = 1;
      process.stdout.write('build --check: ' + OUT + ' 与源码不一致，需要重新构建\n');
      return;
    }
    process.stdout.write('build --check: 一致 (' + code.length + ' chars, css ' + cssBytes + ' bytes)\n');
    return;
  }
  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, code, 'utf8');
  process.stdout.write('build: ' + OUT + ' (' + code.length + ' chars, ' + MODULES.length + ' modules)\n');
}

await bundle();
