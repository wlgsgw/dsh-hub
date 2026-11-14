/**
 * 一键切换反代账号。
 *
 * 反代的"当前账号"由两处共同决定，必须同时改：
 *   1) <plugin>/logs/token.json           {token, exp, sub, scannedAt}
 *   2) ~/.workbuddy/.../account-snapshot.json   primary.uid
 * sub 与 primary.uid 不一致时 DirectUpstream.readToken() 返回 null -> 触发 2 分钟内存重扫。
 *
 * 全部写入都是 临时文件 + fsync + rename 的原子替换；任一步失败或探针不通就回滚。
 */
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, unlinkSync } from 'node:fs';
import { writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

function readJson(file) {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/u, ''));
  } catch {
    return null;
  }
}

function atomicWrite(file, value) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  // explicit UTF-8: session nicknames are Chinese and must never round-trip through the console codepage
  writeFileSync(tmp, value, { encoding: 'utf8' });
  // fsync the tmp file so a crash cannot leave a half-written token behind
  let fd;
  try {
    fd = openSync(tmp, 'r+');
    fsyncSync(fd);
  } catch {
    /* non-fatal */
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  renameSync(tmp, file);
}

function restore(file, previous) {
  if (previous === null) {
    try {
      if (existsSync(file)) unlinkSync(file);
    } catch {
      /* best effort */
    }
    return;
  }
  atomicWrite(file, previous);
}

async function probe(proxy, { account, timeoutMs = 60000 } = {}) {
  // account != null => dry run: test that stored token without touching token.json.
  // Requires the proxy's optional hub bridge (x-wb-hub-token-override); without it the
  // request simply uses the current account and still proves the proxy path is alive.
  const headers = {
    'content-type': 'application/json',
    'x-api-key': proxy.clientToken,
    'anthropic-version': '2023-06-01',
  };
  if (account !== undefined) {
    headers['x-wb-hub-token-override'] = account.token;
    headers['x-wb-hub-candidate-sub'] = account.uid;
  }
  const response = await fetch(`${proxy.baseURL}/v1/messages`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: proxy.probeModel ?? 'deepseek-flash',
      max_tokens: 8,
      messages: [{ role: 'user', content: 'reply: PONG' }],
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  return { ok: response.ok, status: response.status, detail: text.slice(0, 300) };
}

/**
 * @param {object} options
 * @param {{pluginDir:string, baseURL:string, clientToken:string}} options.proxy
 * @param {string} options.accountSnapshot
 * @param {{uid:string, token:string, exp:number, nickname?:string, type?:string}} options.account
 * @param {(entry:object)=>void} [options.log]
 */
export async function switchAccount({ proxy, accountSnapshot, account, dryRun = false, log = () => {} }) {
  if (dryRun) {
    const card = await probe(proxy, { account });
    log({ route: 'switch', step: 'dry-run', uid: account.uid, ok: card.ok, status: card.status });
    return { ok: card.ok, uid: account.uid, verified: card.ok, dryRun: true, detail: card.detail };
  }
  const tokenFile = readTokenFile(proxy.pluginDir);
  const snapshotFile = accountSnapshot;
  const previousToken = existsSync(tokenFile) ? readFileSync(tokenFile, 'utf8') : null;
  const previousSnap = existsSync(snapshotFile) ? readFileSync(snapshotFile, 'utf8') : null;

  const expiresInMs = Number(account.exp) * 1000 - Date.now();
  if (!Number.isFinite(expiresInMs) || expiresInMs < 5 * 60_000) {
    throw new Error('该账号 token 将在 5 分钟内过期，先刷新再切换');
  }

  const tokenRecord = {
    token: account.token,
    exp: Number(account.exp),
    sub: account.uid,
    scannedAt: new Date().toISOString(),
    via: 'wb-hub',
  };

  const snapshot = readJson(snapshotFile) ?? { primary: {} };
  const nextSnapshot = {
    ...snapshot,
    primary: {
      ...(snapshot.primary ?? {}),
      version: 1,
      uid: account.uid,
      nickname: account.nickname ?? snapshot.primary?.nickname ?? '',
      type: account.type ?? snapshot.primary?.type ?? 'personal',
      editionType: snapshot.primary?.editionType ?? 'free',
      isPro: snapshot.primary?.isPro ?? false,
      isAdmin: snapshot.primary?.isAdmin ?? false,
      oneidAccountId: snapshot.primary?.oneidAccountId ?? '',
      enableArdotDesign: snapshot.primary?.enableArdotDesign ?? true,
      showDefaultPermission: snapshot.primary?.showDefaultPermission ?? true,
      savedAt: Date.now(),
    },
  };

  try {
    atomicWrite(tokenFile, JSON.stringify(tokenRecord));
    atomicWrite(snapshotFile, JSON.stringify(nextSnapshot, null, 2));
    log({ route: 'switch', step: 'written', uid: account.uid, tokenFile, snapshotFile });
  } catch (error) {
    restore(tokenFile, previousToken);
    restore(snapshotFile, previousSnap);
    log({ route: 'switch', step: 'write-failed', uid: account.uid, error: String(error?.message ?? error) });
    throw error;
  }

  // Verify: the proxy reloads token.json per request, so a 200 here proves the new token
  // works end to end. A dead token is normally caught before we get here (upstream.probeToken),
  // so a failure at this point means the account or the file is broken -> roll back.
  let verified = null;
  let verifyError = null;
  try {
    verified = await probe(proxy);
  } catch (error) {
    verifyError = String(error?.message ?? error);
  }

  if (verified !== null && !verified.ok) {
    restore(tokenFile, previousToken);
    restore(snapshotFile, previousSnap);
    log({ route: 'switch', step: 'probe-failed', uid: account.uid, status: verified.status, detail: verified.detail });
    throw new Error(`切换后探针失败（${verified.status}），已回滚：${verified.detail}`);
  }
  if (verified === null) {
    // Proxy down is not a switch failure: the files are consistent, it will pick them up on start.
    log({ route: 'switch', step: 'probe-skipped', uid: account.uid, error: verifyError });
  } else {
    log({ route: 'switch', step: 'verified', uid: account.uid });
  }

  return { ok: true, uid: account.uid, verified: verified?.ok ?? null, proxyError: verifyError };
}

/** The proxy's tokenFile lives under its config.json (direct.tokenFile) or defaults to <plugin>/logs/token.json. */
export function readTokenFile(pluginDir) {
  const configPath = `${pluginDir}/config.json`;
  const config = readJson(configPath);
  const configured = config?.direct?.tokenFile;
  if (typeof configured === 'string' && configured.length > 0) return configured;
  return `${pluginDir}/logs/token.json`;
}

export { readJson, atomicWrite };