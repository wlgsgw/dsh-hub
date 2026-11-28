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
import { inferRegion } from './regions.mjs';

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

/**
 * 读反代当前的出网点（DirectUpstream 的 credit.baseURL），失败返回 null。
 * 回滚 token 时必须把它一并还原：只回滚 token 不回滚 baseURL，
 * 就会留下「global 出网点 + CN token」的组合，之后每条请求都是 401。
 */
export async function readUpstreamBaseURL(proxy) {
  try {
    const response = await fetch(proxy.baseURL.replace(/\/+$/u, '') + '/healthz', {
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) return null;
    const body = await response.json().catch(() => ({}));
    const baseURL = body?.credit?.baseURL ?? body?.direct?.baseURL ?? null;
    return typeof baseURL === 'string' && baseURL.length > 0 ? baseURL : null;
  } catch {
    return null;
  }
}

/**
 * 探针模型按出网点区域分组，按顺序试：任何一支 200 就证明「token 可用 + 反代链路通」。
 * 只押一个模型会误判：CN 出网点上混元系（hy4/hy3/hy4-flash）经常因为账号没有该模型权益
 * 直接 502 no_key_channel，而 deepseek 系是好的；海外出网点反过来（deepseek 被改写成 hy4）。
 * 误判的代价是整次切换被回滚 —— 面板上就是「切不动账号」。
 */
const PROBE_MODELS = {
  cn: ['deepseek-flash', 'deepseek-v4-pro', 'hy4-flash', 'hy4', 'hy3'],
  intl: ['hy4', 'hy4-flash', 'hy3', 'deepseek-flash'],
  global: ['hy4', 'hy4-flash', 'hy3', 'deepseek-flash'],
};

function probeModelsFor(proxy, region = 'cn') {
  const configured = Array.isArray(proxy?.probeModels)
    ? proxy.probeModels.filter((model) => typeof model === 'string' && model.length > 0)
    : typeof proxy?.probeModel === 'string' && proxy.probeModel.length > 0
      ? [proxy.probeModel]
      : [];
  if (configured.length > 0) return configured;
  return PROBE_MODELS[region] ?? PROBE_MODELS.cn;
}

async function probeOnce(proxy, { account, model, timeoutMs = 60000 } = {}) {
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
      model,
      max_tokens: 8,
      // 全球站（codebuddy.ai）要求首条必须是 system，否则 400 code 11128 'first message is not system prompt'，
      // 探针必然失败 → 误判切换失败 → 回滚 token（baseURL 不回滚）→ 留下 global 出网点 + CN token 的必 401 状态。
      // 顶层 system 由反代转成 messages[0]（Anthropic 风格）。
      system: 'You are a helpful assistant.',
      messages: [{ role: 'user', content: 'reply: PONG' }],
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  return { ok: response.ok, status: response.status, model, detail: text.slice(0, 300) };
}

/** 依次试该区域的探针模型，第一个 200 即成功；全失败时把最后一次的失败原样带回。 */
async function probe(proxy, { account, region = 'cn', timeoutMs = 60000 } = {}) {
  const models = probeModelsFor(proxy, region);
  const failures = [];
  for (const model of models) {
    let card;
    try {
      card = await probeOnce(proxy, { account, model, timeoutMs });
    } catch (error) {
      failures.push({ ok: false, status: 0, model, detail: String(error?.message ?? error) });
      continue;
    }
    if (card.ok) return { ...card, tried: models };
    failures.push(card);
    // 401/403 是 token 本身被拒，换模型没用，直接判失败。
    if (card.status === 401 || card.status === 403) break;
  }
  const last = failures[failures.length - 1] ?? { ok: false, status: 0, detail: 'no probe model' };
  return { ...last, ok: false, tried: models, failures };
}

/**
 * @param {object} options
 * @param {{pluginDir:string, baseURL:string, clientToken:string}} options.proxy
 * @param {string} options.accountSnapshot
 * @param {{uid:string, token:string, exp:number, nickname?:string, type?:string}} options.account
 * @param {(entry:object)=>void} [options.log]
 */
/** 反代 direct 通道应按区域走：CN → copilot.tencent.com，海外 → www.workbuddy.ai。 */
const REGION_UPSTREAM = {
  cn: 'https://copilot.tencent.com',
  intl: 'https://www.workbuddy.ai',
  global: 'https://www.codebuddy.ai',
};

/**
 * 把反代的 direct.baseURL 切到该账号所属区域。
 * 失败不抛：账号切换本身已经完成，上游没切过去只影响出网，不该把切换回滚掉。
 */
export async function alignUpstream(proxy, region, log = () => {}) {
  const target = REGION_UPSTREAM[region] ?? REGION_UPSTREAM.cn;
  try {
    const response = await fetch(proxy.baseURL.replace(/\/+$/u, '') + '/admin/direct-upstream', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': proxy.clientToken ?? '',
      },
      body: JSON.stringify({ baseURL: target }),
      signal: AbortSignal.timeout(8000),
    });
    if (response.ok) {
      const body = await response.json().catch(() => ({}));
      log({ route: 'align-upstream', region, baseURL: body.baseURL ?? target, ok: true });
      return { ok: true, baseURL: body.baseURL ?? target };
    }
    const detail = await response.text().catch(() => '');
    log({ route: 'align-upstream', region, status: response.status, detail: detail.slice(0, 200) });
    return { ok: false, status: response.status, detail: detail.slice(0, 200) };
  } catch (error) {
    log({ route: 'align-upstream', region, error: String(error?.message ?? error) });
    return { ok: false, error: String(error?.message ?? error) };
  }
}

export async function switchAccount({ proxy, accountSnapshot, account, dryRun = false, log = () => {} }) {
  if (dryRun) {
    const card = await probe(proxy, { account, region: account.region ?? 'cn' });
    log({ route: 'switch', step: 'dry-run', uid: account.uid, ok: card.ok, status: card.status });
    return { ok: card.ok, uid: account.uid, verified: card.ok, dryRun: true, detail: card.detail };
  }
  // 先记下当前出网点，再动任何东西：后面 switchAccount 会 align 到新区域，
  // 一旦探针失败必须能把它指回原区域（见下方 probe-failed 分支）。
  const previousUpstream = await readUpstreamBaseURL(proxy);
  const previousRegion = previousUpstream === null ? null : inferRegion({ baseURL: previousUpstream });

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
    // 显式选中的账号：告诉反代不要再拿 WorkBuddy 客户端的 uid 来校验/覆盖这条记录。
    pinned: true,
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

  // 先把反代出网点对齐到该账号所属区域，再探针。
  // 顺序反了的话，探针会把 codebuddy.ai 的 token 发到 copilot.tencent.com，
  // 报 Insufficient Balance，然后整个切换被误判为失败而回滚。
  const alignResult = await alignUpstream(proxy, account.region ?? 'cn', log);

  // Verify: the proxy reloads token.json per request, so a 200 here proves the new token
  // works end to end. A dead token is normally caught before we get here (upstream.probeToken),
  // so a failure at this point means the account or the file is broken -> roll back.
  let verified = null;
  let verifyError = null;
  try {
    verified = await probe(proxy, { region: account.region ?? 'cn' });
  } catch (error) {
    verifyError = String(error?.message ?? error);
  }

  const authFailure = verified !== null && !verified.ok && (verified.status === 401 || verified.status === 403);
  if (authFailure) {
    restore(tokenFile, previousToken);
    restore(snapshotFile, previousSnap);
    // 上游必须一起回滚：token 已经还原成旧账号，出网点却还停在新区域的话，
    // 旧 token 会被发到别的大陆，整条链路立刻变成 401（实测连续 95 条）。
    let upstreamRestored = null;
    if (previousRegion === null) {
      log({
        route: 'switch',
        step: 'upstream-restored',
        uid: account.uid,
        region: null,
        baseURL: null,
        ok: false,
        skipped: '切换前读不到原出网点（/healthz 不可用）',
      });
    } else {
      const rollback = await alignUpstream(proxy, previousRegion, log);
      upstreamRestored = { region: previousRegion, baseURL: previousUpstream, ok: rollback.ok };
      log({
        route: 'switch',
        step: 'upstream-restored',
        uid: account.uid,
        region: previousRegion,
        baseURL: previousUpstream,
        ok: rollback.ok,
      });
    }
    log({ route: 'switch', step: 'probe-failed', uid: account.uid, status: verified.status, detail: verified.detail });
    const upstreamNote = upstreamRestored === null
      ? '上游未能确认回滚（切换前 /healthz 不可读）'
      : `上游已回滚到 ${upstreamRestored.region}${upstreamRestored.ok ? '' : '（回滚请求未成功，请手动确认）'}`;
    throw new Error(`切换后探针失败（${verified.status}），已回滚：${verified.detail}；${upstreamNote}`);
  }
  if (verified !== null && !verified.ok) {
    // 非鉴权失败（400/402/429/502，典型如 CN 出网点上该账号没有混元系权益 → 探针模型 502 no_key_channel）：
    // token 已在 Gate 2 由 WorkBuddy 校验，token.json 与 snapshot 也已经原子写入并一致，
    // 不能因为"这个探针模型不可用"就回滚整次切换 —— 否则面板上就是永远切换失败。
    log({ route: 'switch', step: 'probe-inconclusive', uid: account.uid, status: verified.status, model: verified.model, detail: verified.detail });
  }
  if (verified === null) {
    // Proxy down is not a switch failure: the files are consistent, it will pick them up on start.
    log({ route: 'switch', step: 'probe-skipped', uid: account.uid, error: verifyError });
  } else {
    log({ route: 'switch', step: 'verified', uid: account.uid });
  }

  return { ok: true, uid: account.uid, verified: verified?.ok ?? null, proxyError: verifyError, upstream: alignResult };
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