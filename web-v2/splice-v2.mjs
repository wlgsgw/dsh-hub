#!/usr/bin/env node
/**
 * splice-v2.mjs — 把 web-v2/{panels.js,index.js,app.css} 拼进运行副本 dist/client.js。
 *
 * bundle 里每个模块是 `__defs["X"] = function (require, module, exports) { ... }`；
 * 本脚本整块替换 panels.js / index.js / app.css.js 三个模块体，state.js / meta.js 原样保留。
 * app.css → app.css.js 数组字面量的生成规则与旧 build.mjs 一致（每行一个 JSON 字符串）。
 *
 * 用法：node splice-v2.mjs [--check]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
// 运行副本位置；换机器用 DSH_HUB_BUNDLE 环境变量指过去。
const BUNDLE_PATH =
  process.env.DSH_HUB_BUNDLE ||
  join(homedir(), '.dsh', 'profiles', 'desktop', 'node_modules', 'dsh-hub', 'dist', 'client.js');

const panelsSource = readFileSync(join(HERE, 'panels.js'), 'utf8');
const indexSource = readFileSync(join(HERE, 'index.js'), 'utf8');
const cssSource = readFileSync(join(HERE, 'app.css'), 'utf8');

/** 生成 app.css.js 模块体（不含外层 __defs 包装）。 */
function buildAppCssJs(cssText) {
  const lines = cssText.split('\n');
  const parts = [];
  for (let index = 0; index < lines.length; index += 1) {
    const isLast = index === lines.length - 1;
    parts.push('  ' + JSON.stringify(isLast ? lines[index] : lines[index] + '\n') + ',');
  }
  return [
    '/** 由 splice-v2.mjs 从 app.css 生成，请勿手改。 */',
    'const CSS = [',
    ...parts,
    '].join("");',
    '',
    'exports.default = CSS;',
    '',
  ].join('\n');
}

/** 把模块源码包进 __defs 工厂体（内容原样，调用方负责它是 CJS 形态）。 */
function wrapModule(name, body) {
  return '  __defs["' + name + '"] = function (require, module, exports) {\n' + body + '\n  };';
}

/**
 * 在 bundle 文本里替换指定模块的整块内容。
 * 边界：`  __defs["X"] = function (require, module, exports) {` 起，
 * 到下一个 `\n  };\n` 且其后紧跟 `\n  __defs[` 或 `\n  var hostRequire` 的行为止。
 */
function replaceModule(bundleText, moduleName, newBody) {
  const startMarker = '  __defs["' + moduleName + '"] = function (require, module, exports) {\n';
  const start = bundleText.indexOf(startMarker);
  if (start === -1) throw new Error('module start not found: ' + moduleName);
  const searchFrom = start + startMarker.length;
  const tail = bundleText.slice(searchFrom);
  // 模块体以一行 "  };" 结束，后面紧跟空行 + 下一个模块定义或末尾包装代码。
  const endRe = /\n  \};\n/g;
  endRe.lastIndex = 0;
  let end;
  while (true) {
    const match = endRe.exec(tail);
    if (match === null) throw new Error('module end not found: ' + moduleName);
    const rest = tail.slice(match.index + match[0].length);
    const isModuleBoundary = rest.startsWith('\n  __defs[') || rest.startsWith('\n  var hostRequire');
    if (isModuleBoundary || rest.length === 0) {
      end = searchFrom + match.index + match[0].length;
      break;
    }
  }
  return bundleText.slice(0, start) + wrapModule(moduleName, newBody) + bundleText.slice(end);
}

const check = process.argv.includes('--check');
let bundle = readFileSync(BUNDLE_PATH, 'utf8');
bundle = replaceModule(bundle, 'app.css.js', buildAppCssJs(cssSource));
bundle = replaceModule(bundle, 'panels.js', panelsSource);
bundle = replaceModule(bundle, 'index.js', indexSource);

if (check) {
  console.log('check mode: bundle rewritten in memory only');
} else {
  writeFileSync(BUNDLE_PATH, bundle, 'utf8');
  console.log('spliced: app.css.js + panels.js + index.js -> ' + BUNDLE_PATH);
}
