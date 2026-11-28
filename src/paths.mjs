/**
 * Path resolution for ~ shortcuts (Windows / cross-platform).
 * Every other module goes through here so a relocated home stays a one-line change.
 */
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';

export const HERE = fileURLToPath(new URL('.', import.meta.url));
export const ROOT = resolve(HERE, '..');

export function expandHome(value) {
  if (typeof value !== 'string' || value.length === 0) return value;
  if (value === '~') return homedir();
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(homedir(), value.slice(2));
  return value;
}

export function readConfig(file = process.env.WB_HUB_CONFIG || join(ROOT, 'dsh-hub.json')) {
  // 首次装载时不炸宿主：缺配置就退回示例 + 内置默认值，面板里 /__status 会如实报告 configFile。
  const candidate = existsSync(file) ? file : existsSync(join(ROOT, 'dsh-hub.json.example')) ? join(ROOT, 'dsh-hub.json.example') : file;
  const raw = existsSync(candidate) ? JSON.parse(readFileSync(candidate, 'utf8')) : {};
  const home = expandHome(raw.home ?? '~/.dsh/wb-hub');
  // pluginDir 也必须先展开 ~：否则 "~/.dsh/wb-proxy" 会被 resolve 成 <包目录>/~/.dsh/wb-proxy，
  // 一键切换写 token.json 时直接 ENOENT，面板上表现为"账号切不动"。
  const rawProxyDir = raw.proxy?.pluginDir ?? '~/.dsh/wb-proxy';
  const expandedProxyDir = expandHome(rawProxyDir);
  const proxyDir = isAbsolute(expandedProxyDir) ? expandedProxyDir : resolve(ROOT, expandedProxyDir);
  return {
    ...raw,
    configFile: candidate,
    home,
    // clientToken 在配置里写在 proxy.clientToken 下，但 server 各处按 cfg.clientToken 读取。
    // 这里提升到顶层并保留 proxy 下的原值，避免面板注入空 token 导致所有 API 401。
    clientToken: raw.clientToken ?? raw.proxy?.clientToken ?? '',
    proxy: { ...(raw.proxy ?? {}), pluginDir: proxyDir },
    workbuddy: {
      home: expandHome(raw.workbuddy?.home ?? '~/.workbuddy'),
      accountSnapshot: expandHome(
        raw.workbuddy?.accountSnapshot ?? '~/.workbuddy/storage/skeleton/account-snapshot.json',
      ),
      db: expandHome(raw.workbuddy?.db ?? '~/.workbuddy/workbuddy.db'),
    },
  };
}

// hub reload marker: 2026-11-21 19:41 (reload to pick up pluginDir)
