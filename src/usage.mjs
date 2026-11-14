/**
 * 积分消耗量聚合（三源合一）。
 *
 *  1) WorkBuddy 本地库 session_usage.credit_json   -> {messageId: credit}，逐条消息
 *  2) 反代日志 logs/proxy-YYYY-MM-DD.jsonl        -> 每请求 model / mode / usage
 *  3) 本插件余额快照 credits/<uid>.jsonl          -> 5 分钟粒度余额曲线（差分 = 消耗）
 *
 * 库只以 readOnly 打开，避免和正在运行的 WorkBuddy 抢写锁；打不开就自动降级为
 * "仅反代日志"模式，面板上标注数据源缺失，而不是整体报错。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const DAY_MS = 86_400_000;

function dayKey(ms) {
  const date = new Date(ms);
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function eachDay(days, endMs = Date.now()) {
  const out = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) out.push(dayKey(endMs - offset * DAY_MS));
  return out;
}

/** credit_json = {"<messageId>": <credit>} */
export function sumCreditJson(value) {
  if (typeof value !== 'string' || value.length === 0) return 0;
  try {
    const parsed = JSON.parse(value);
    if (parsed === null || typeof parsed !== 'object') return 0;
    return Object.values(parsed).reduce((sum, item) => sum + (Number(item) || 0), 0);
  } catch {
    return 0;
  }
}

export function readWorkbuddyUsage(dbPath, days = 30) {
  if (!existsSync(dbPath)) return { available: false, reason: 'workbuddy.db not found', daily: {}, messages: [] };
  let DatabaseSync;
  try {
    ({ DatabaseSync } = process.getBuiltinModule('node:sqlite'));
  } catch {
    return { available: false, reason: 'node:sqlite unavailable (Node < 22)', daily: {}, messages: [] };
  }
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
  } catch (error) {
    return { available: false, reason: `cannot open db: ${error.message}`, daily: {}, messages: [] };
  }
  try {
    const since = Date.now() - days * DAY_MS;
    const rows = db
      .prepare(
        'select s.id, s.title, s.model, s.cwd, u.updated_at, u.credit_json ' +
          'from session_usage u left join sessions s on s.id = u.session_id ' +
          'where u.updated_at >= ? order by u.updated_at desc',
      )
      .all(since);
    const daily = {};
    const messages = [];
    for (const row of rows) {
      const credit = sumCreditJson(row.credit_json);
      if (credit <= 0) continue;
      const key = dayKey(Number(row.updated_at));
      daily[key] = Math.round(((daily[key] ?? 0) + credit) * 100) / 100;
      messages.push({
        at: Number(row.updated_at),
        sessionId: row.id,
        title: row.title ?? '',
        model: row.model ?? '',
        credit: Math.round(credit * 100) / 100,
      });
    }
    return { available: true, reason: null, daily, messages };
  } catch (error) {
    return { available: false, reason: `query failed: ${error.message}`, daily: {}, messages: [] };
  } finally {
    try {
      db.close();
    } catch {
      /* ignore */
    }
  }
}

export function readProxyUsage(pluginDir, days = 30) {
  const logDir = join(pluginDir, 'logs');
  if (!existsSync(logDir)) return { available: false, reason: 'logs/ not found', daily: {}, totals: {} };
  const wanted = new Set(eachDay(days).map((day) => `proxy-${day}.jsonl`));
  const daily = {};
  const totals = { requests: 0, inputTokens: 0, outputTokens: 0, errors: 0, direct: 0, wbipc: 0, http: 0 };
  for (const name of readdirSync(logDir)) {
    if (!name.startsWith('proxy-') || !name.endsWith('.jsonl')) continue;
    if (!wanted.has(name)) continue;
    let content;
    try {
      content = readFileSync(join(logDir, name), 'utf8');
    } catch {
      continue;
    }
    for (const line of content.split('\n')) {
      if (line.length === 0) continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      const at = Date.parse(entry.ts ?? '');
      if (!Number.isFinite(at)) continue;
      const key = dayKey(at);
      const bucket = (daily[key] ??= { requests: 0, inputTokens: 0, outputTokens: 0, errors: 0, byMode: {} });
      bucket.requests += 1;
      totals.requests += 1;
      const status = Number(entry.status ?? 0);
      if (status >= 400) {
        bucket.errors += 1;
        totals.errors += 1;
      }
      const usage = entry.usage ?? {};
      const input = Number(usage.input_tokens ?? 0) || 0;
      const output = Number(usage.output_tokens ?? 0) || 0;
      bucket.inputTokens += input;
      bucket.outputTokens += output;
      totals.inputTokens += input;
      totals.outputTokens += output;
      const mode = entry.mode ?? entry.route ?? 'unknown';
      bucket.byMode[mode] = (bucket.byMode[mode] ?? 0) + 1;
      if (mode === 'direct' || mode === 'wbipc' || mode === 'http') totals[mode] += 1;
    }
  }
  return { available: true, reason: null, daily, totals };
}

export function readCreditCurve(file, days = 30) {
  if (!existsSync(file)) return [];
  const since = Date.now() - days * DAY_MS;
  const points = [];
  try {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (line.length === 0) continue;
      try {
        const point = JSON.parse(line);
        if (Number(point.ts) >= since) points.push(point);
      } catch {
        /* skip broken line */
      }
    }
  } catch {
    return [];
  }
  return points.sort((a, b) => a.ts - b.ts);
}

/** 余额曲线差分：两个采样点之间掉了多少积分。 */
export function creditDeltas(points) {
  const out = [];
  for (let index = 1; index < points.length; index += 1) {
    const delta = points[index - 1].left - points[index].left;
    if (delta > 0) out.push({ at: points[index].ts, delta: Math.round(delta * 100) / 100 });
  }
  return out;
}

/** 汇总给面板：近 N 天 每日[积分/请求/错误] + 今日合计 + 数据源健康。 */
export function buildUsageReport({ workbuddy, proxyUsage, curve, days = 30 }) {
  const daily = eachDay(days).map((day) => ({
    day,
    workbuddyCredit: workbuddy.daily[day] ?? 0,
    proxyRequests: proxyUsage.daily[day]?.requests ?? 0,
    proxyErrors: proxyUsage.daily[day]?.errors ?? 0,
    proxyInputTokens: proxyUsage.daily[day]?.inputTokens ?? 0,
    proxyOutputTokens: proxyUsage.daily[day]?.outputTokens ?? 0,
  }));
  const today = daily.at(-1) ?? { workbuddyCredit: 0, proxyRequests: 0 };
  const measured = creditDeltas(curve).filter((item) => Date.now() - item.at < DAY_MS);
  const measuredToday = Math.round(measured.reduce((sum, item) => sum + item.delta, 0) * 100) / 100;
  return {
    days,
    daily,
    today: {
      workbuddyCredit: today.workbuddyCredit,
      proxyRequests: today.proxyRequests,
      proxyErrors: today.proxyErrors,
      curveLoss: measuredToday,
      unexplained: Math.round(Math.max(0, measuredToday - today.workbuddyCredit) * 100) / 100,
    },
    sources: {
      workbuddy: { available: workbuddy.available, reason: workbuddy.reason },
      proxy: { available: proxyUsage.available, reason: proxyUsage.reason, totals: proxyUsage.totals },
      curve: { points: curve.length },
    },
    recentMessages: workbuddy.messages.slice(0, 30),
  };
}
