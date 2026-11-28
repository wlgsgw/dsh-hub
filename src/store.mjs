/**
 * Account store: ~/.dsh/wb-hub/accounts.json
 *
 * One record per WorkBuddy account. Tokens never leave this process except as a
 * redacted mask; the panel only ever receives metadata + credit numbers.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { writeFileSync as writeFileRaw } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { inferRegion, normalizeRegion } from './regions.mjs';

const EMPTY = { version: 1, activeUid: null, accounts: [] };

/**
 * Always write UTF-8 explicitly. Node itself is encoding-safe, but a caller or a child
 * console that speaks GBK must never be able to mangle a nickname into mojibake.
 */
export function writeUtf8(file, value) {
  writeFileRaw(file, value, { encoding: 'utf8' });
}

export function decodeJwtPayload(token) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

export function maskToken(token) {
  if (typeof token !== 'string' || token.length < 16) return '***';
  return `${token.slice(0, 8)}…${token.slice(-6)}`;
}

export class AccountStore {
  #loadedMtime = 0;

  constructor(home) {
    this.home = home;
    this.file = join(home, 'accounts.json');
    this.creditsDir = join(home, 'credits');
    mkdirSync(this.creditsDir, { recursive: true });
    this.data = this.#load();
    this.#loadedMtime = this.#currentMtime();
  }

  /** accounts.json 的当前 mtime；读不到（不存在/被锁）返回 0。 */
  #currentMtime() {
    try {
      return statSync(this.file).mtimeMs;
    } catch {
      return 0;
    }
  }

  /**
   * 文件被别的进程改过（独立导入脚本 / 另一个 DSH 窗口）就先重读再动内存。
   * 没有这道闸，内存里的旧列表会在下一次 #save() 时把外部新导入的账号抹掉 ——
   * 2026-11-28 菠少入库两分钟后就被积分轮询 save() 冲掉，就是这个坑。
   */
  #reloadIfChanged() {
    const mtime = this.#currentMtime();
    if (mtime === 0 || mtime === this.#loadedMtime) return;
    const fresh = this.#load();
    this.data = fresh;
    this.#loadedMtime = mtime;
  }

  #load() {
    if (!existsSync(this.file)) return structuredClone(EMPTY);
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8'));
      return {
        version: parsed.version ?? 1,
        activeUid: parsed.activeUid ?? null,
        accounts: Array.isArray(parsed.accounts) ? parsed.accounts : [],
      };
    } catch {
      return structuredClone(EMPTY);
    }
  }

  #save() {
    // 写盘前最后一次对账：别的进程可能刚好在读取与写入之间导入了新账号。
    this.#reloadIfChanged();
    const tmp = `${this.file}.${randomUUID()}.tmp`;
    writeUtf8(tmp, JSON.stringify(this.data, null, 2));
    try {
      chmodSync(tmp, 0o600);
    } catch {
      /* best effort on filesystems without POSIX modes */
    }
    renameSync(tmp, this.file);
    this.#loadedMtime = this.#currentMtime();
  }

  list() {
    this.#reloadIfChanged();
    return this.data.accounts.map((account) => this.#publicView(account));
  }

  /** 按区域取账号（不传则不筛）。 */
  listByRegion(region) {
    this.#reloadIfChanged();
    const wanted = region === undefined ? null : normalizeRegion(region);
    return this.data.accounts
      .filter((account) => wanted === null || normalizeRegion(account.region) === wanted)
      .map((account) => this.#publicView(account));
  }

  /** 每个区域各有多少账号，面板用来画切换标。 */
  regionCounts() {
    this.#reloadIfChanged();
    const counts = {};
    for (const account of this.data.accounts) {
      const region = normalizeRegion(account.region);
      counts[region] = (counts[region] ?? 0) + 1;
    }
    return counts;
  }

  setRegion(uid, region) {
    const account = this.raw(uid);
    if (account === null) throw new Error('unknown uid ' + uid);
    account.region = normalizeRegion(region);
    this.#save();
    return this.#publicView(account);
  }

  raw(uid) {
    this.#reloadIfChanged();
    return this.data.accounts.find((account) => account.uid === uid) ?? null;
  }

  active() {
    return this.data.activeUid === null ? null : this.raw(this.data.activeUid);
  }

  #publicView(account) {
    const remainingMs = Number(account.exp) * 1000 - Date.now();
    return {
      region: normalizeRegion(account.region),
      uid: account.uid,
      nickname: account.nickname ?? '',
      uin: account.uin ?? '',
      phone: account.phone ?? '',
      type: account.type ?? 'personal',
      label: account.label ?? '',
      exp: account.exp ?? null,
      expiresInHours: Number.isFinite(remainingMs) ? Math.round(remainingMs / 36000) / 100 : null,
      tokenMask: maskToken(account.token),
      hasRefreshToken: typeof account.refreshToken === 'string' && account.refreshToken.length > 0,
      obtainedBy: account.obtainedBy ?? 'unknown',
      obtainedAt: account.obtainedAt ?? null,
      credits: account.lastCredits ?? null,
      active: account.uid === this.data.activeUid,
      broken: Number(account.exp) * 1000 <= Date.now(),
    };
  }

  /** Insert or update by uid; refreshes token/exp when a newer token is supplied. */
  upsert(record, { makeActive = false } = {}) {
    this.#reloadIfChanged();
    const payload = decodeJwtPayload(record.token);
    if (payload === null) throw new Error('token is not a JWT');
    const uid = record.uid ?? payload.sub;
    if (typeof uid !== 'string' || uid.length === 0) throw new Error('token has no sub (uid)');
    const existing = this.data.accounts.find((account) => account.uid === uid);
    const next = {
      uid,
      nickname: record.nickname ?? payload.nickname ?? existing?.nickname ?? '',
      uin: record.uin ?? existing?.uin ?? '',
      phone: record.phone ?? existing?.phone ?? '',
      type: record.type ?? existing?.type ?? 'personal',
      label: record.label ?? existing?.label ?? '',
      token: record.token,
      refreshToken: record.refreshToken ?? existing?.refreshToken ?? '',
      exp: Number(payload.exp ?? record.exp ?? 0) || null,
      obtainedAt: Date.now(),
      obtainedBy: record.obtainedBy ?? 'unknown',
      region: inferRegion({
        region: record.region ?? existing?.region,
        payload,
        baseURL: record.baseURL,
      }),
      lastCredits: existing?.lastCredits ?? null,
    };
    if (existing === undefined) this.data.accounts.push(next);
    else Object.assign(existing, next);
    if (makeActive) this.data.activeUid = uid;
    this.#save();
    return this.#publicView(existing ?? next);
  }

  setActive(uid) {
    if (this.raw(uid) === null) throw new Error(`unknown uid ${uid}`);
    this.data.activeUid = uid;
    this.#save();
  }

  setLabel(uid, label) {
    const account = this.raw(uid);
    if (account === null) throw new Error(`unknown uid ${uid}`);
    account.label = String(label ?? '').slice(0, 40);
    this.#save();
  }

  remove(uid) {
    this.data.accounts = this.data.accounts.filter((account) => account.uid !== uid);
    if (this.data.activeUid === uid) this.data.activeUid = null;
    this.#save();
  }

  setCredits(uid, credits) {
    const account = this.raw(uid);
    if (account === null) return;
    account.lastCredits = credits;
    this.#save();
  }

  creditsLogFile(uid) {
    return join(this.creditsDir, `${uid}.jsonl`);
  }
}