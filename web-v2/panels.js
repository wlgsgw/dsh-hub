/**
 * DSH Hub UI v2 — panels（CJS 源码，由 splice-v2.mjs 拼进 dist/client.js）。
 *
 * 三个 tab：总览（账号+积分+实时请求）/ 用量（流量+消耗）/ 管理（登录+维护+系统状态）。
 * 设计基准：Linear/Vercel 控制台 —— 安静的外壳、醒目的数据；高频操作一屏直达。
 */
const { getReact } = require("state.js");

const h = (...args) => getReact().createElement(...args);
const Pill = (props) => h('span', { className: 'wbh-pill ' + (props.tone || '') }, props.children);
const Dot = (props) => h('i', { className: 'wbh-dot ' + (props.tone || ''), title: props.title || '' });

function fmt(n, d) {
  const value = Number(n);
  if (!Number.isFinite(value)) return '—';
  return value.toLocaleString('zh-CN', { maximumFractionDigits: d === undefined ? 2 : d });
}

exports.fmt = fmt;
function short(ms) {
  try {
    return new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '—';
  }
}

exports.short = short;
function shortDay(ms) {
  try {
    return new Date(ms).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  } catch {
    return '—';
  }
}

exports.shortDay = shortDay;

/** 全部账号积分合计；没刷新过的号是「未知」，不摊平进总量。 */
function sumCredits(accounts) {
  const list = Array.isArray(accounts) ? accounts : [];
  const sum = { left: 0, total: 0, used: 0, known: 0, unknown: 0 };
  for (const account of list) {
    const credits = account === null || account === undefined ? null : account.credits;
    const left = credits === null || credits === undefined ? NaN : Number(credits.left);
    if (!Number.isFinite(left)) {
      sum.unknown += 1;
      continue;
    }
    const total = Number(credits.total);
    const used = Number(credits.used);
    sum.known += 1;
    sum.left += left;
    sum.total += Number.isFinite(total) ? total : 0;
    sum.used += Number.isFinite(used) ? used : 0;
  }
  return sum;
}

exports.sumCredits = sumCredits;

/** 当前反代账号置顶，其余按剩余积分降序，未知垫底。 */
function sortAccounts(accounts) {
  const list = Array.isArray(accounts) ? accounts : [];
  return list.slice().sort((a, b) => {
    if ((a.active === true) !== (b.active === true)) return a.active === true ? -1 : 1;
    const leftA = Number(a.credits === null || a.credits === undefined ? NaN : a.credits.left);
    const leftB = Number(b.credits === null || b.credits === undefined ? NaN : b.credits.left);
    const keyA = Number.isFinite(leftA) ? leftA : -Infinity;
    const keyB = Number.isFinite(leftB) ? leftB : -Infinity;
    if (keyA !== keyB) return keyB - keyA;
    return String(a.nickname || a.uid || '').localeCompare(String(b.nickname || b.uid || ''), 'zh-CN');
  });
}

exports.sortAccounts = sortAccounts;

const REGION_LABEL = { cn: '国内', intl: '国际', global: '全球' };
exports.REGION_LABEL = REGION_LABEL;

function regionCls(region) {
  return region === 'intl' ? 'intl' : region === 'global' ? 'global' : 'cn';
}

exports.regionCls = regionCls;

function accountName(account) {
  return (account && (account.label || account.nickname)) || String((account && account.uid) || '').slice(0, 8) || '—';
}

exports.accountName = accountName;

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return url || '—';
  }
}

exports.hostOf = hostOf;

/** 折叠区：管理页的低频动作全部收进来，默认合上。 */
function Collapse(props) {
  const React = getReact();
  const [open, setOpen] = React.useState(props.defaultOpen === true);
  return h(
    'div',
    { className: 'wbh-collapse' + (open ? ' on' : '') },
    h(
      'button',
      { className: 'wbh-collapse-head', onClick: () => setOpen(!open) },
      h('span', { className: 'wbh-collapse-arrow' }, open ? '▾' : '▸'),
      h('span', { className: 'wbh-collapse-title' }, props.title),
      props.hint ? h('span', { className: 'wbh-collapse-hint' }, props.hint) : null,
    ),
    open ? h('div', { className: 'wbh-collapse-body' }, props.children) : null,
  );
}

exports.Collapse = Collapse;

/* ══════════════════════════ 总览 ══════════════════════════ */

function tile(key, value, label) {
  return h('div', { className: 'wbh-tile', key }, h('b', null, value), h('span', null, label));
}

/** 当前账号 hero：大数字 + 进度条 + 模型路由一行。 */
function Hero(props) {
  const state = props.state;
  const active = (state.accounts || []).find((account) => account.active === true) ?? null;
  const credits = active === null ? null : active.credits;
  const lowCredit = state.alarm ? Number(state.alarm.lowCredit) || 50 : 50;
  const ratio = credits && Number(credits.total) > 0
    ? Math.max(0, Math.min(1, Number(credits.left) / Number(credits.total)))
    : 0;
  const proxy = state.proxy || {};
  return h(
    'div',
    { className: 'wbh-card wbh-hero' + (active ? '' : ' empty') },
    h(
      'div',
      { className: 'wbh-hero-head' },
      h('span', { className: 'wbh-label' }, '当前账号'),
      active ? h(Pill, { tone: 'region wbh-r-' + regionCls(active.region) }, REGION_LABEL[active.region] || active.region) : null,
      state.checkin
        ? h(Pill, { tone: state.checkin.todayCheckedIn ? 'ok' : 'warn', title: '连续 ' + state.checkin.streakDays + ' 天 · 今日 +' + fmt(state.checkin.todayCredit) }, state.checkin.todayCheckedIn ? '今日已签' : '今日未签')
        : null,
      h('span', { className: 'wbh-spacer' }),
      h('button', { className: 'wbh-btn ghost sm', onClick: props.onGoAdmin }, '管理'),
    ),
    active === null
      ? h('div', { className: 'wbh-hero-empty' }, '没有启用中的账号 —— 到「管理」页添加，或在下面的列表里点「切换」。')
      : h(
          'div',
          null,
          h('div', { className: 'wbh-hero-name' }, accountName(active), h('span', { className: 'wbh-dim' }, ' · ' + String(active.uid).slice(0, 8))),
          h(
            'div',
            { className: 'wbh-hero-number' + (credits && Number.isFinite(Number(credits.left)) && Number(credits.left) <= lowCredit ? ' low' : '') },
            credits && Number.isFinite(Number(credits.left)) ? fmt(credits.left) : '—',
            h('span', { className: 'wbh-hero-denom' }, credits && Number.isFinite(Number(credits.total)) ? ' / ' + fmt(credits.total) + ' 积分' : ' 积分未知'),
          ),
          h('div', { className: 'wbh-bar' }, h('i', { className: ratio * 100 < 10 ? 'low' : '', style: { width: (ratio * 100).toFixed(1) + '%' } })),
          h(
            'div',
            { className: 'wbh-meta row' },
            h('span', null, (credits && credits.planName) || '套餐未知'),
            Number.isFinite(Number(credits === null || credits === undefined ? void 0 : credits.used)) ? h('span', null, '已用 ' + fmt(credits.used)) : null,
            proxy.routingSummary ? h('span', { title: proxy.routingSummary }, proxy.routingSummary) : null,
          ),
        ),
  );
}

/** 账号行：状态点 + 名字 + 剩余 + 到期 + 切换。 */
function AccountRow(props) {
  const account = props.account;
  const credits = account.credits;
  const left = credits && Number.isFinite(Number(credits.left)) ? fmt(credits.left) : '—';
  const expHours = Number(account.expiresInHours);
  return h(
    'div',
    { className: 'wbh-acc-row' + (account.active ? ' on' : '') + (account.broken ? ' broken' : '') },
    h('span', { className: 'wbh-region-tag wbh-r-' + regionCls(account.region) }, REGION_LABEL[account.region] || account.region),
    h('span', { className: 'wbh-acc-name', title: account.uid }, accountName(account)),
    h('span', { className: 'wbh-acc-credit' + (account.broken ? ' low' : '') }, left),
    h('span', { className: 'wbh-acc-exp' + (Number.isFinite(expHours) && expHours < 48 ? ' low' : '') }, Number.isFinite(expHours) ? expHours + 'h' : ''),
    account.active
      ? h(Pill, { tone: 'ok' }, '使用中')
      : h('button', {
          className: 'wbh-btn sm primary',
          disabled: props.busy === true,
          title: '写入 token.json + account-snapshot 并探针校验',
          onClick: () => props.onSwitch(account.uid),
        }, props.busyLabel === '切换中' ? '切换中…' : '切换'),
  );
}

/** 最近请求迷你流：30 分钟小柱 + 最后 6 条。 */
function MiniRequests(props) {
  const React = getReact();
  const [data, setData] = React.useState(null);
  const busyRef = React.useRef(false);
  const fetcher = props.onFetchRequests;

  const load = React.useCallback(() => {
    if (busyRef.current === true || typeof fetcher !== 'function') return Promise.resolve(null);
    busyRef.current = true;
    return Promise.resolve()
      .then(fetcher)
      .then((result) => { if (result !== null && result !== undefined) setData(result); })
      .catch(() => {})
      .finally(() => { busyRef.current = false; });
  }, [fetcher]);

  React.useEffect(() => { load(); }, [load]);
  React.useEffect(() => {
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') load().catch(() => {});
    }, 8000);
    return () => clearInterval(timer);
  }, [load]);

  const requests = Array.isArray(data && data.requests) ? data.requests : [];
  const now = Date.now();
  const buckets = [];
  for (let index = 29; index >= 0; index -= 1) {
    const end = now - index * 60_000;
    buckets.push({ start: end - 60_000, count: 0, fail: 0 });
  }
  for (const item of requests) {
    const at = new Date(item.at).getTime();
    if (!Number.isFinite(at)) continue;
    for (const bucket of buckets) {
      if (at >= bucket.start && at < bucket.start + 60_000) {
        bucket.count += 1;
        if (Number(item.status) >= 400) bucket.fail += 1;
        break;
      }
    }
  }
  const maxCount = Math.max(1, ...buckets.map((bucket) => bucket.count));
  const SERVED = { direct: '积分直连', wbipc: '中转', 'deepseek-key': 'key', 'quota-blocked': '冷却', 'upstream-error': '失败' };

  return h(
    'div',
    { className: 'wbh-card' },
    h(
      'div',
      { className: 'wbh-card-head' },
      h('span', { className: 'wbh-label' }, '实时请求'),
      h('span', { className: 'wbh-spacer' }),
      h('button', { className: 'wbh-btn ghost sm', onClick: props.onGoUsage }, '全部 →'),
    ),
    h(
      'div',
      { className: 'wbh-flow mini' },
      buckets.map((bucket, index) =>
        h('i', {
          key: index,
          className: bucket.fail > 0 ? 'fail' : '',
          style: { height: Math.max(1, Math.round((bucket.count / maxCount) * 24)) + 'px' },
          title: bucket.count + ' 次/分' + (bucket.fail > 0 ? '（失败 ' + bucket.fail + '）' : ''),
        }),
      ),
    ),
    requests.length === 0
      ? h('div', { className: 'wbh-note' }, '暂无请求 —— 反代重启后缓冲清空，发起一次对话再看。')
      : h(
          'div',
          { className: 'wbh-mini-list' },
          requests.slice(0, 6).map((item, index) =>
            h(
              'div',
              { className: 'wbh-mini-row', key: (item.at || '') + ':' + index, title: item.error || '' },
              h('span', { className: 'wbh-mini-time' }, short(new Date(item.at).getTime())),
              h('span', { className: 'wbh-mini-model' }, (item.requestedModel || '—') + (item.upstreamModel && item.upstreamModel !== item.requestedModel ? ' → ' + item.upstreamModel : '')),
              h('span', { className: 'wbh-dim' }, SERVED[item.servedBy] || item.servedBy || '—'),
              h('span', { className: 'wbh-mini-status ' + (Number(item.status) >= 400 ? 'bad' : 'ok') }, String(item.status ?? '—')),
              h('span', { className: 'wbh-dim' }, item.ms !== null && item.ms !== undefined ? (Number(item.ms) / 1000).toFixed(1) + 's' : ''),
            ),
          ),
        ),
  );
}

function OverviewTab(props) {
  const state = props.state;
  const proxy = state.proxy || {};
  const sum = sumCredits(state.accounts);
  const lowCredit = state.alarm ? Number(state.alarm.lowCredit) || 50 : 50;
  const ordered = sortAccounts(state.accounts);
  return h(
    'div',
    null,
    proxy.aligned !== true
      ? h('div', { className: 'wbh-alert' }, 'token 与 WorkBuddy 登录态不一致（' + (proxy.token && proxy.token.sub || '—') + ' / ' + (proxy.snapshot && proxy.snapshot.uid || '—') + '）：下次请求会触发约 2 分钟内存重扫，在下面列表点一次「切换」即对齐。')
      : null,
    proxy.health && proxy.health.up !== true
      ? h('div', { className: 'wbh-alert bad' }, '反代离线（连续 ' + (proxy.health.attempts ?? '?') + ' 次失败）：' + (proxy.health.error || '不可达') + '。请求会全部失败，先起反代。')
      : null,
    h(
      'div',
      { className: 'wbh-grid-2' },
      h(Hero, { state, onGoAdmin: props.onGoAdmin }),
      h(
        'div',
        { className: 'wbh-card wbh-totals' },
        h('span', { className: 'wbh-label' }, '全部账号'),
        h(
          'div',
          { className: 'wbh-totals-row' },
          h('b', { className: sum.left <= lowCredit ? 'low' : '' }, fmt(sum.left)),
          h('span', { className: 'wbh-dim' }, '总剩余' + (sum.unknown > 0 ? ' · ' + sum.unknown + ' 个未知' : '')),
        ),
        h(
          'div',
          { className: 'wbh-totals-row' },
          h('b', null, fmt(sum.used)),
          h('span', { className: 'wbh-dim' }, '总已用'),
        ),
        h(
          'div',
          { className: 'wbh-totals-row' },
          h('b', null, String(state.accounts.length)),
          h('span', { className: 'wbh-dim' }, '账号'),
        ),
        h('div', { className: 'wbh-row' }, h('button', { className: 'wbh-btn sm', disabled: props.busy === true, onClick: props.onRefreshAll }, '刷新全部积分')),
      ),
    ),
    h(
      'div',
      { className: 'wbh-card' },
      h(
        'div',
        { className: 'wbh-card-head' },
        h('span', { className: 'wbh-label' }, '账号与切换'),
        h('span', { className: 'wbh-dim' }, '剩余 · 到期'),
      ),
      ordered.length === 0
        ? h('div', { className: 'wbh-note' }, '还没有账号 —— 到「管理」页扫描或添加。')
        : h('div', { className: 'wbh-acc-list' }, ordered.map((account) => h(AccountRow, { key: account.uid, account, busy: props.busy, busyLabel: props.busyLabel, onSwitch: props.onSwitch }))),
      proxy.health && proxy.health.credit && proxy.health.credit.baseURL
        ? h('div', { className: 'wbh-meta row' }, h('span', null, '出网 ' + hostOf(proxy.health.credit.baseURL)), h('span', null, '通道 ' + (proxy.health.credit.mode || '—')))
        : null,
    ),
    h(MiniRequests, { onFetchRequests: props.onFetchRequests, onGoUsage: props.onGoUsage }),
  );
}

exports.OverviewTab = OverviewTab;

/* ══════════════════════════ 用量 ══════════════════════════ */

function RequestsPanel(props) {
  const React = getReact();
  const [data, setData] = React.useState(null);
  const [error, setError] = React.useState(null);
  const [auto, setAuto] = React.useState(true);
  const busyRef = React.useRef(false);
  const fetcher = props.onFetchRequests;

  const load = React.useCallback(() => {
    if (busyRef.current === true || typeof fetcher !== 'function') return Promise.resolve(null);
    busyRef.current = true;
    return Promise.resolve()
      .then(fetcher)
      .then((result) => { if (result !== null && result !== undefined) { setData(result); setError(null); } })
      .catch((failure) => setError(failure && failure.message ? failure.message : String(failure)))
      .finally(() => { busyRef.current = false; });
  }, [fetcher]);

  React.useEffect(() => { load(); }, [load]);
  React.useEffect(() => {
    if (auto !== true) return undefined;
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') load().catch(() => {});
    }, 4000);
    return () => clearInterval(timer);
  }, [auto, load]);

  const requests = Array.isArray(data && data.requests) ? data.requests : [];
  const now = Date.now();
  const recent5 = requests.filter((item) => now - new Date(item.at).getTime() <= 300_000);
  const failed5 = recent5.filter((item) => Number(item.status) >= 400);
  const avgMs = recent5.length > 0 ? Math.round(recent5.reduce((sum, item) => sum + (Number(item.ms) || 0), 0) / recent5.length) : 0;
  const buckets = [];
  for (let index = 29; index >= 0; index -= 1) {
    const end = now - index * 60_000;
    buckets.push({ start: end - 60_000, count: 0, fail: 0 });
  }
  for (const item of requests) {
    const at = new Date(item.at).getTime();
    if (!Number.isFinite(at)) continue;
    for (const bucket of buckets) {
      if (at >= bucket.start && at < bucket.start + 60_000) {
        bucket.count += 1;
        if (Number(item.status) >= 400) bucket.fail += 1;
        break;
      }
    }
  }
  const maxCount = Math.max(1, ...buckets.map((bucket) => bucket.count));
  const SERVED = { direct: '积分直连', wbipc: '积分中转', 'deepseek-key': 'key 通道', 'quota-blocked': '额度冷却', 'upstream-error': '上游失败' };
  const servedTone = (item) => {
    if (Number(item.status) >= 400 || item.servedBy === 'upstream-error' || item.servedBy === 'quota-blocked') return 'bad';
    if (item.servedBy === 'deepseek-key') return 'warn';
    return 'ok';
  };

  return { data, error, auto, setAuto, load, requests, recent5, failed5, avgMs, buckets, maxCount, SERVED, servedTone, now };
}

/** 用量 = 实时流量（反代视角）+ 30 天趋势（账本视角）。 */
function UsageTab(props) {
  const state = props.state;
  const usage = state.usage;
  const rq = RequestsPanel(props);
  const totals = usage.sources.proxy.totals || {};
  const days = usage.daily.slice(-30);
  let maxReq = 1;
  let maxCredit = 1;
  for (const day of days) {
    if (day.proxyRequests > maxReq) maxReq = day.proxyRequests;
    if (day.workbuddyCredit > maxCredit) maxCredit = day.workbuddyCredit;
  }
  return h(
    'div',
    null,
    h(
      'div',
      { className: 'wbh-tiles' },
      tile('r5', fmt(rq.recent5.length, 0), '5 分钟请求'),
      tile('f5', fmt(rq.failed5.length, 0), '5 分钟失败'),
      tile('avg', rq.avgMs > 0 ? fmt(rq.avgMs, 0) + ' ms' : '—', '平均耗时'),
      tile('treq', fmt(usage.today.proxyRequests, 0), '今日请求'),
      tile('terr', fmt(usage.today.proxyErrors, 0), '今日失败'),
      tile('tcredit', fmt(usage.today.workbuddyCredit), '今日积分消耗'),
      tile('unexp', fmt(usage.today.unexplained), '未对账差额'),
    ),
    h(
      'div',
      { className: 'wbh-flow' },
      rq.buckets.map((bucket, index) =>
        h('i', {
          key: index,
          className: bucket.fail > 0 ? 'fail' : '',
          style: { height: Math.max(1, Math.round((bucket.count / rq.maxCount) * 56)) + 'px' },
          title: new Date(bucket.start).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) + ' · ' + bucket.count + ' 次' + (bucket.fail > 0 ? '（失败 ' + bucket.fail + '）' : ''),
        }),
      ),
    ),
    h('div', { className: 'wbh-flow-scale' }, h('span', null, '30 分钟前'), h('span', null, '峰值 ' + rq.maxCount + ' 次/分'), h('span', null, '现在')),
    h(
      'div',
      { className: 'wbh-row' },
      h('button', { className: 'wbh-btn sm', onClick: () => rq.load() }, '手动刷新'),
      h('label', { className: 'wbh-note' },
        h('input', { type: 'checkbox', checked: rq.auto, onChange: (event) => rq.setAuto(event.target.checked === true) }),
        ' 自动刷新（4 秒）'),
      rq.data !== null ? h('span', { className: 'wbh-dim' }, '缓冲 ' + fmt(rq.requests.length, 0) + ' 条') : null,
    ),
    rq.error !== null ? h('div', { className: 'wbh-alert bad' }, '读取失败：' + rq.error) : null,
    rq.requests.length > 0
      ? h(
          'table',
          { className: 'wbh-table' },
          h('thead', null, h('tr', null,
            h('th', null, '时间'), h('th', null, '模型'), h('th', null, '通道'), h('th', null, '状态'),
            h('th', null, '耗时'), h('th', null, '输入/输出'), h('th', null, ''))),
          h('tbody', null, rq.requests.slice(0, 50).map((item, index) =>
            h('tr', { key: (item.at || '') + ':' + index, title: item.error || '' },
              h('td', null, shortDay(new Date(item.at).getTime())),
              h('td', { className: 'wbh-mono' }, (item.requestedModel || '—') + (item.upstreamModel && item.upstreamModel !== item.requestedModel ? ' → ' + item.upstreamModel : '')),
              h('td', null, h(Pill, { tone: rq.servedTone(item) }, rq.SERVED[item.servedBy] || item.servedBy || '—')),
              h('td', null, h(Pill, { tone: Number(item.status) >= 400 ? 'bad' : 'ok' }, String(item.status ?? '—'))),
              h('td', null, item.ms !== null && item.ms !== undefined ? fmt(Number(item.ms) / 1000, 1) + 's' : '—'),
              h('td', null, (item.inputTokens !== null && item.inputTokens !== undefined ? fmt(item.inputTokens, 0) : '—') + ' / ' + (item.outputTokens !== null && item.outputTokens !== undefined ? fmt(item.outputTokens, 0) : '—')),
              h('td', null, item.stream === true ? h('span', { className: 'wbh-dim' }, 'SSE') : null),
            ))),
        )
      : h('div', { className: 'wbh-note' }, '缓冲里还没有请求（反代重启后清空）。'),
    h('div', { className: 'wbh-note' }, '通道：积分直连 / 积分中转 = WorkBuddy 席位额度；key 通道 = DeepSeek 官方 key（烧钱）；悬停失败行看原始错误。'),
    h('div', { className: 'wbh-section' }, h('span', { className: 'wbh-label' }, '30 天趋势')),
    h(
      'div',
      { className: 'wbh-chart' },
      days.map((day) =>
        h(
          'div',
          {
            key: day.day,
            className: 'wbh-col',
            title: day.day + ' · 请求 ' + day.proxyRequests + ' · 失败 ' + day.proxyErrors + ' · 积分 ' + fmt(day.workbuddyCredit),
          },
          h('i', { className: 'credit', style: { height: Math.max(1, Math.round((day.workbuddyCredit / maxCredit) * 56)) + 'px' } }),
          h('i', { style: { height: Math.max(1, Math.round((day.proxyRequests / maxReq) * 56)) + 'px' } }),
        ),
      ),
    ),
    h(
      'div',
      { className: 'wbh-note' },
      '蓝=请求 · 黄=积分消耗 · 源 ' + (usage.sources.workbuddy.available ? '库✓' : '库✗') + ' / ' + (usage.sources.proxy.available ? '日志✓ ' + fmt(totals.requests || 0, 0) + ' 条' : '日志✗') + ' / 曲线 ' + usage.sources.curve.points + ' 点 · 30 天请求 ' + fmt(totals.requests || 0, 0),
    ),
    usage.today.unexplained > 0
      ? h('div', { className: 'wbh-alert bad' }, '余额掉得比记账多 ' + fmt(usage.today.unexplained) + ' 积分：可能有别处（手机端/网页版）也在用这个号。')
      : null,
    (usage.recentMessages || []).length > 0
      ? h(
          'table',
          { className: 'wbh-table' },
          h('thead', null, h('tr', null, h('th', null, '时间'), h('th', null, '积分'), h('th', null, '模型'), h('th', null, '会话'))),
          h('tbody', null, usage.recentMessages.slice(0, 10).map((item, index) =>
            h('tr', { key: (item.sessionId || '') + ':' + index },
              h('td', null, shortDay(item.at)),
              h('td', null, fmt(item.credit)),
              h('td', null, item.model || '—'),
              h('td', { className: 'wbh-dim' }, (item.title || item.sessionId || '').slice(0, 18))),
          )),
        )
      : null,
  );
}

exports.UsageTab = UsageTab;

/* ══════════════════════════ 管理 ══════════════════════════ */

/** 从 CodeBuddy 读国际版登录态。 */
function CodebuddyCard(props) {
  const React = getReact();
  const [status, setStatus] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState('');
  const [makeActive, setMakeActive] = React.useState(true);

  const probe = () => {
    props
      .onCodebuddyStatus()
      .then((result) => { if (result !== null) setStatus(result.codebuddy ?? result); })
      .catch(() => setStatus({ available: false, reason: '无法读取 CodeBuddy 状态' }));
  };

  React.useEffect(() => { probe(); }, []);

  const doImport = () => {
    setBusy(true);
    setMessage('');
    props
      .onImportCodebuddy('global', makeActive)
      .then((result) => {
        if (result === null) return;
        const name = result.account?.label || result.account?.nickname || result.account?.uid;
        const ok = result.probe?.ok === true;
        setMessage('已导入 ' + name + (ok ? '（探针通过，剩余 ' + Number(result.probe.left ?? 0).toFixed(2) + ' 积分）' : '（探针未通过：' + (result.probe?.error ?? '未知') + '）') + (result.upstream?.ok ? '，反代已切到 ' + result.upstream.baseURL : ''));
      })
      .catch((error) => setMessage('导入失败：' + (error && error.message ? error.message : String(error))))
      .finally(() => setBusy(false));
  };

  const available = status !== null && status.available === true;
  return h(
    'div',
    null,
    status === null
      ? h('div', { className: 'wbh-note' }, '检测中…')
      : available
        ? h('div', { className: 'wbh-note' }, '已找到：' + (status.nickname || status.uid) + '（' + (status.domain || '国际版') + '）')
        : h('div', { className: 'wbh-note' }, '不可用：' + (status.reason || '请在 CodeBuddy 客户端登录后再试')),
    message.length > 0 ? h('div', { className: 'wbh-note' }, message) : null,
    h(
      'div',
      { className: 'wbh-row' },
      h('button', { className: 'wbh-btn primary sm', disabled: busy || !available || props.busy === true, onClick: doImport }, busy ? '读取中…' : '读取并保存'),
      h('button', { className: 'wbh-btn sm', disabled: busy, onClick: probe }, '重新检测'),
      h('label', { className: 'wbh-note' },
        h('input', { type: 'checkbox', checked: makeActive, onChange: (event) => setMakeActive(event.target.checked === true) }),
        ' 保存后设为当前反代账号'),
    ),
  );
}

exports.CodebuddyCard = CodebuddyCard;

/** 微信扫码卡。 */
function QrLoginCard(props) {
  const React = getReact();
  const [qr, setQr] = React.useState(null);
  const [status, setStatus] = React.useState('idle');
  const [message, setMessage] = React.useState('');
  const [makeActive, setMakeActive] = React.useState(true);
  const [region, setRegion] = React.useState(props.defaultRegion || 'cn');
  const regionRef = React.useRef(region);
  const timerRef = React.useRef(null);
  const stateRef = React.useRef({ makeActive });

  regionRef.current = region;
  stateRef.current.makeActive = makeActive;

  const stop = () => {
    if (timerRef.current !== null) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  React.useEffect(() => () => stop(), []);

  const begin = () => {
    stop();
    setStatus('loading');
    setMessage('');
    props
      .onStartQr(regionRef.current)
      .then((result) => {
        if (result === null) return;
        setQr(result);
        setStatus('waiting');
        timerRef.current = setInterval(() => {
          props
            .onPollQr(result.stateToken, stateRef.current.makeActive)
            .then((polled) => {
              if (polled === null) return;
              if (polled.status === 'waiting') return;
              if (polled.status === 'scanned') {
                setStatus('scanned');
                setMessage('已扫码，请在微信里点「允许」');
                return;
              }
              stop();
              if (polled.status === 'ready') {
                setStatus('ready');
                setMessage('已保存：' + (polled.account.label || polled.account.nickname || polled.account.uid));
                setQr(null);
                return;
              }
              if (polled.status === 'expired' || polled.status === 'cancelled') {
                setStatus('expired');
                setMessage(polled.status === 'cancelled' ? '已取消授权' : '二维码已过期');
                setQr(null);
                return;
              }
              setStatus('error');
              setMessage(polled.message || polled.error || '未知状态');
            })
            .catch((error) => {
              stop();
              setStatus('error');
              setMessage(error && error.message ? error.message : String(error));
            });
        }, 2000);
      })
      .catch((error) => {
        setStatus('error');
        setMessage(error && error.message ? error.message : String(error));
      });
  };

  const regions = Array.isArray(props.regions) && props.regions.length > 0
    ? props.regions
    : [
        { id: 'cn', label: '中国大陆' },
        { id: 'intl', label: '国际版' },
        { id: 'global', label: '全球站' },
      ];

  return h(
    'div',
    null,
    h(
      'div',
      { className: 'wbh-row' },
      h('span', { className: 'wbh-dim' }, '区域'),
      ...regions.map((item) =>
        h('button', { key: item.id, className: 'wbh-btn sm' + (region === item.id ? ' primary' : ''), onClick: () => setRegion(item.id) }, item.label)),
    ),
    qr === null
      ? h('div', { className: 'wbh-qr-placeholder' }, status === 'loading' ? '正在生成二维码…' : '点下面按钮获取二维码')
      : h('img', { className: 'wbh-qr-img', src: qr.qrDataUrl, alt: '微信扫码登录二维码', width: 200, height: 200 }),
    message.length > 0 ? h('div', { className: status === 'error' ? 'wbh-alert bad' : 'wbh-note' }, message) : null,
    h(
      'div',
      { className: 'wbh-row' },
      h('button', { className: 'wbh-btn primary sm', disabled: props.busy === true || status === 'loading', onClick: begin }, qr === null ? (status === 'expired' ? '重新获取' : '获取二维码') : '刷新二维码'),
      h('label', { className: 'wbh-note' },
        h('input', { type: 'checkbox', checked: makeActive, onChange: (event) => setMakeActive(event.target.checked === true) }),
        ' 保存后设为当前反代账号'),
    ),
  );
}

exports.QrLoginCard = QrLoginCard;

/** 粘贴 token 导入。 */
function PasteCard(props) {
  const React = getReact();
  const [region, setRegion] = React.useState('cn');
  const [makeActive, setMakeActive] = React.useState(false);
  const ref = React.useRef(null);
  const regions = Array.isArray(props.regions) && props.regions.length > 0
    ? props.regions
    : [{ id: 'cn', label: '中国大陆' }, { id: 'intl', label: '国际版' }, { id: 'global', label: '全球站' }];
  return h(
    'div',
    null,
    h(
      'div',
      { className: 'wbh-row' },
      h('span', { className: 'wbh-dim' }, '区域'),
      ...regions.map((item) =>
        h('button', { key: item.id, className: 'wbh-btn sm' + (region === item.id ? ' primary' : ''), onClick: () => setRegion(item.id) }, item.label)),
    ),
    h('textarea', { className: 'wbh-textarea', ref, placeholder: 'eyJhbGciOi... 或 Bearer eyJhbGciOi...' }),
    h(
      'div',
      { className: 'wbh-row' },
      h('button', {
        className: 'wbh-btn primary sm',
        disabled: props.busy === true,
        onClick: () => {
          const value = ref.current ? String(ref.current.value).trim() : '';
          if (value.length === 0) return;
          ref.current.value = '';
          props.onPaste(value, makeActive, region);
        },
      }, '导入'),
      h('label', { className: 'wbh-note' }, h('input', { type: 'checkbox', checked: makeActive, onChange: (event) => setMakeActive(event.target.checked === true) }), ' 同时设为反代账号'),
    ),
  );
}

exports.PasteCard = PasteCard;

/** 账号维护行：标签 / 区域 / 移除。 */
function MaintainRow(props) {
  const React = getReact();
  const [label, setLabel] = React.useState(props.account.label || '');
  const account = props.account;
  return h(
    'div',
    { className: 'wbh-acc-row maintain' },
    h('span', { className: 'wbh-region-tag wbh-r-' + regionCls(account.region) }, REGION_LABEL[account.region] || account.region),
    h('span', { className: 'wbh-acc-name', title: account.uid }, accountName(account) + (account.active ? '（当前）' : '')),
    h('input', { className: 'wbh-input wbh-maintain-label', value: label, placeholder: '标签', onChange: (event) => setLabel(event.target.value) }),
    h('button', { className: 'wbh-btn sm', disabled: props.busy === true, onClick: () => props.onLabel(account.uid, label) }, '存标签'),
    h('select', {
      className: 'wbh-select',
      value: account.region || 'cn',
      onChange: (event) => props.onSetRegion(account.uid, event.target.value),
    }, [{ id: 'cn', label: '国内' }, { id: 'intl', label: '国际' }, { id: 'global', label: '全球' }].map((item) =>
      h('option', { key: item.id, value: item.id }, item.label))),
    h('button', { className: 'wbh-btn sm danger', disabled: props.busy === true, onClick: () => props.onRemove(account) }, '移除'),
  );
}

exports.MaintainRow = MaintainRow;

/** 系统状态（诊断的精简版）。 */
function StatusCard(props) {
  const state = props.state;
  const proxy = state.proxy || {};
  const health = proxy.health || {};
  const usage = state.usage;
  const row = (key, label, ok, value) =>
    h(
      'div',
      { className: 'wbh-status-row', key },
      h('span', { className: 'wbh-status-label' }, label),
      ok === null ? h('span', { className: 'wbh-dim' }, value) : h(Dot, { tone: ok ? 'ok' : 'bad' }),
      ok === null ? null : h('span', { className: ok ? '' : 'wbh-bad-text' }, value),
    );
  return h(
    'div',
    { className: 'wbh-card' },
    h('div', { className: 'wbh-card-head' }, h('span', { className: 'wbh-label' }, '系统状态')),
    h(
      'div',
      { className: 'wbh-status-list' },
      row('proxy', '反代 8787', health.up === true, health.up === true ? '在线 · ' + (health.latencyMs ?? '?') + 'ms' : '离线（连续 ' + (health.attempts ?? '?') + ' 次）' + (health.error ? ' · ' + health.error : '')),
      row('egress', '出网点', health.up === true, (health.credit && health.credit.baseURL ? hostOf(health.credit.baseURL) + '（' + (REGION_LABEL[hostRegionOf(health.credit.baseURL)] || proxy.upstreamRegion || '—') + '）' : '—')),
      row('align', '账号对齐', proxy.aligned === true, proxy.aligned === true ? '一致' : '不一致：token=' + (proxy.token && proxy.token.sub || '—').slice(0, 8) + ' / snapshot=' + ((proxy.snapshot && proxy.snapshot.uid) || '—').slice(0, 8)),
      row('datasource', '数据源', usage.sources.workbuddy.available && usage.sources.proxy.available, (usage.sources.workbuddy.available ? '库✓' : '库✗') + ' / ' + (usage.sources.proxy.available ? '日志✓' : '日志✗') + ' / 曲线 ' + usage.sources.curve.points + ' 点'),
      row('tokenfile', 'token 文件', null, proxy.tokenFile || '—'),
      row('hub', 'hub', null, (state.hub ? state.hub.home : '—') + ' · 采样 ' + shortDay(state.at)),
    ),
  );
}

exports.StatusCard = StatusCard;

function hostRegionOf(url) {
  try {
    const host = new URL(url).host;
    if (host.endsWith('codebuddy.ai')) return 'global';
    if (host.endsWith('workbuddy.ai')) return 'intl';
    return 'cn';
  } catch {
    return '';
  }
}

function AdminTab(props) {
  const state = props.state;
  return h(
    'div',
    null,
    h(
      'div',
      { className: 'wbh-card' },
      h('div', { className: 'wbh-card-head' }, h('span', { className: 'wbh-label' }, '添加账号')),
      h(
        'div',
        { className: 'wbh-row' },
        h('button', { className: 'wbh-btn primary', disabled: props.busy === true, onClick: props.onScan }, props.busyLabel === '扫描中' ? '扫描中…' : '扫描当前登录（全量入库）'),
        h('button', { className: 'wbh-btn', disabled: props.busy === true, title: '不扫内存，读上次扫描留下的 mem-tokens.json 快速入库', onClick: props.onScanAll }, '快速入库（读缓存）'),
      ),
      h('div', { className: 'wbh-note' }, '只读进程内存，约 20–120 秒；一次收进所有本机登录过的账号，不切走当前反代账号。'),
      h(
        'div',
        { className: 'wbh-collapse-stack' },
        h(Collapse, { title: '粘贴 token', hint: 'JWT / Bearer' }, h(PasteCard, { regions: props.regions, busy: props.busy, onPaste: props.onPaste })),
        h(Collapse, { title: '微信扫码添加', hint: '自动入库' }, h(QrLoginCard, { regions: props.regions, defaultRegion: 'cn', busy: props.busy, onStartQr: props.onStartQr, onPollQr: props.onPollQr })),
        h(Collapse, { title: '读取 CodeBuddy 国际号', hint: '本地登录态直读' }, h(CodebuddyCard, { busy: props.busy, onCodebuddyStatus: props.onCodebuddyStatus, onImportCodebuddy: props.onImportCodebuddy })),
      ),
    ),
    h(
      'div',
      { className: 'wbh-card' },
      h('div', { className: 'wbh-card-head' }, h('span', { className: 'wbh-label' }, '账号维护')),
      (state.accounts || []).length === 0
        ? h('div', { className: 'wbh-note' }, '还没有账号。')
        : h('div', { className: 'wbh-acc-list' }, sortAccounts(state.accounts).map((account) =>
            h(MaintainRow, { key: account.uid, account, busy: props.busy, onLabel: props.onLabel, onSetRegion: props.onSetRegion, onRemove: props.onRemove }))),
    ),
    h(StatusCard, { state }),
  );
}

exports.AdminTab = AdminTab;

const TABS = [
  { id: 'overview', label: '总览', component: OverviewTab },
  { id: 'usage', label: '用量', component: UsageTab },
  { id: 'admin', label: '管理', component: AdminTab },
];

exports.TABS = TABS;
