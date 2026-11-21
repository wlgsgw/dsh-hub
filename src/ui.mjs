/**
 * 单页面板 + 内嵌登录页。零依赖：一段内联 CSS + 一段原生 JS，全部由服务端拼装。
 * 所有上游数字都在服务端算好，前端只负责渲染与调用 /api/*。
 */

const CSS = `
:root {
  --bg: #0f1115; --card: #171a21; --card-2: #1d222b; --line: #2a3140;
  --fg: #e7ecf3; --dim: #8b96a8; --ok: #35c48a; --warn: #f0b429; --bad: #ef5b5b; --accent: #4c8dff;
}
@media (prefers-color-scheme: light) {
  :root { --bg: #f4f6fa; --card: #ffffff; --card-2: #f0f3f9; --line: #dde3ee; --fg: #1b2130; --dim: #63708a; }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg);
  font: 14px/1.5 "Segoe UI", "Microsoft YaHei", system-ui, sans-serif; }
header { display: flex; align-items: center; gap: 12px; padding: 16px 20px; border-bottom: 1px solid var(--line); }
header h1 { font-size: 16px; margin: 0; font-weight: 650; letter-spacing: .3px; }
header .spacer { flex: 1; }
.pill { padding: 2px 9px; border-radius: 999px; font-size: 12px; background: var(--card-2); color: var(--dim); }
.pill.ok { color: var(--ok); } .pill.bad { color: var(--bad); } .pill.warn { color: var(--warn); }
main { padding: 18px 20px 40px; display: grid; gap: 16px; max-width: 1180px; }
section { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 14px 16px; }
section h2 { margin: 0 0 10px; font-size: 13px; font-weight: 650; color: var(--dim); letter-spacing: .6px; text-transform: uppercase; }
.accounts { display: grid; gap: 10px; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); }
.account { border: 1px solid var(--line); border-radius: 10px; padding: 12px; background: var(--card-2); position: relative; }
.account.active { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent) inset; }
.account .row { display: flex; align-items: center; gap: 8px; }
.account .name { font-weight: 600; }
.account .meta { color: var(--dim); font-size: 12px; margin-top: 4px; word-break: break-all; }
.account .credit { font-size: 22px; font-weight: 700; margin-top: 8px; }
.account .credit small { font-size: 12px; color: var(--dim); font-weight: 500; }
.bar { height: 6px; border-radius: 3px; background: var(--line); overflow: hidden; margin-top: 6px; }
.bar > i { display: block; height: 100%; background: var(--ok); }
.bar > i.low { background: var(--bad); }
.actions { display: flex; gap: 6px; margin-top: 10px; flex-wrap: wrap; }
button { font: inherit; padding: 6px 12px; border-radius: 8px; border: 1px solid var(--line);
  background: var(--card); color: var(--fg); cursor: pointer; }
button:hover { border-color: var(--accent); }
button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
button:disabled { opacity: .45; cursor: default; }
input[type=text], input[type=password], textarea {
  font: inherit; width: 100%; padding: 7px 10px; border-radius: 8px; border: 1px solid var(--line);
  background: var(--bg); color: var(--fg); }
textarea { min-height: 74px; resize: vertical; font-family: ui-monospace, Consolas, monospace; font-size: 12px; }
.grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; }
.tile { background: var(--card-2); border: 1px solid var(--line); border-radius: 10px; padding: 10px 12px; }
.tile b { display: block; font-size: 20px; }
.tile span { color: var(--dim); font-size: 12px; }
table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
th, td { text-align: left; padding: 5px 6px; border-bottom: 1px solid var(--line); white-space: nowrap; }
th { color: var(--dim); font-weight: 600; }
.chart { display: flex; align-items: flex-end; gap: 3px; height: 120px; margin-top: 8px; }
.chart .col { flex: 1; display: flex; flex-direction: column; justify-content: flex-end; gap: 2px; }
.chart .col i { display: block; background: var(--accent); border-radius: 2px 2px 0 0; min-height: 1px; }
.chart .col i.credit { background: var(--warn); }
.legend { color: var(--dim); font-size: 12px; display: flex; gap: 14px; margin-top: 6px; }
.legend em { font-style: normal; display: inline-flex; align-items: center; gap: 5px; }
.legend em::before { content: ""; width: 8px; height: 8px; border-radius: 2px; background: var(--accent); }
.legend em.cream::before { background: var(--warn); }
.note { color: var(--dim); font-size: 12px; margin-top: 8px; }
.chain { margin-top: 8px; padding: 10px 12px; border-radius: 10px; background: var(--card-2);
  border: 1px solid var(--line); font-size: 12.5px; line-height: 1.7; word-break: break-all; }
.chain b { color: var(--accent); font-weight: 650; }
.chain.bad { border-color: var(--bad); box-shadow: 0 0 0 1px var(--bad) inset; }
.chain.bad b { color: var(--bad); }
.chain .warn { color: var(--bad); display: block; margin-top: 4px; font-weight: 600; }
.account.dry { border-color: var(--bad); }
.account .meta.dry { color: var(--bad); }
.err { color: var(--bad); font-size: 12.5px; margin-top: 8px; white-space: pre-wrap; }
.ok { color: var(--ok); }
.hidden { display: none !important; }
`;

const PANEL_SCRIPT = [
  "const TOKEN = __HUB_TOKEN__;",
  "const api = async (path, options = {}) => {",
  "  const response = await fetch(path, { ...options, headers: { 'content-type': 'application/json', 'x-api-key': TOKEN, ...(options.headers || {}) } });",
  "  const json = await response.json().catch(() => ({ ok: false, error: 'bad json' }));",
  "  if (!response.ok || json.ok === false) throw new Error(json.error || ('HTTP ' + response.status));",
  "  return json;",
  "};",
  "const el = (tag, cls, text) => { const node = document.createElement(tag); if (cls) node.className = cls; if (text !== undefined) node.textContent = text; return node; };",
  "const fmt = (n, d = 2) => (Number(n) || 0).toLocaleString('zh-CN', { maximumFractionDigits: d });",
  "const shortDate = (ms) => new Date(ms).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });",
  "function renderAccounts(state) {",
  "  const host = document.getElementById('accounts');",
  "  host.replaceChildren();",
  "  if (state.accounts.length === 0) host.append(el('div', 'note', '还没有账号。用下面的「扫描当前登录」或「粘贴 token」添加第一个。'));",
  "  for (const account of state.accounts) {",
  "    const card = el('div', 'account' + (account.active ? ' active' : ''));",
  "    const row = el('div', 'row');",
  "    row.append(el('span', 'name', account.label || account.nickname || account.uid.slice(0, 8)));",
  "    if (account.active) row.append(el('span', 'pill ok', '当前反代账号'));",
  "    if (account.broken) row.append(el('span', 'pill bad', 'token 已过期'));",
  "    card.append(row);",
  "    card.append(el('div', 'meta', 'uid ' + account.uid + ' · ' + account.type + (account.phone ? ' · ' + account.phone : '')));",
  "    card.append(el('div', 'meta', '来源 ' + account.obtainedBy + ' · token ' + account.tokenMask + ' · 到期 ' + (account.expiresInHours !== null ? account.expiresInHours + 'h' : '?')));",
  "    const credits = account.credits;",
  "    if (credits) {",
  "      const credit = el('div', 'credit');",
  "      credit.append(document.createTextNode(fmt(credits.left)));",
  "      credit.append(el('small', '', ' / ' + fmt(credits.total) + ' 积分'));",
  "      card.append(credit);",
  "      const ratio = credits.total > 0 ? Math.max(0, Math.min(1, credits.left / credits.total)) : 0;",
  "      const bar = el('div', 'bar');",
  "      const fill = el('i', ratio * 100 < 10 ? 'low' : '');",
  "      fill.style.width = (ratio * 100).toFixed(1) + '%';",
  "      bar.append(fill);",
  "      card.append(bar);",
  "      card.append(el('div', 'meta', '套餐 ' + (credits.planName || '—') + ' · 已用 ' + fmt(credits.used)));",
  "      const brokeLeft = Number(credits.left) <= 0;",
  "      if (brokeLeft) { card.classList.add('dry'); card.append(el('div', 'meta dry', '积分为 0：切换过去只能走 hy3（免费）或直接报额度不足')); }",
  "      const accountRegion = account.region || 'cn';",
  "      const accountRouting = accountRegion === 'cn'",
  "        ? 'deepseek-flash→deepseek-v4-flash · deepseek-v4-pro→deepseek-v4-pro · hy4→hy4 · hy3→hy3'",
  "        : 'deepseek-flash→hy4 · deepseek-v4-pro→hy4 · hy4→hy4 · hy3→hy3';",
  "      card.append(el('div', 'meta' + (brokeLeft ? ' dry' : ''), '该号额度：' + accountRouting));",
  "    } else {",
  "      card.append(el('div', 'meta', '积分未知（点刷新）'));",
  "    }",
  "    const actions = el('div', 'actions');",
  "    const switchBtn = el('button', 'primary', account.active ? '已启用' : '一键切换');",
  "    switchBtn.disabled = account.active;",
  "    switchBtn.onclick = () => doSwitch(account.uid);",
  "    const refreshBtn = el('button', '', '刷新积分');",
  "    refreshBtn.onclick = async () => {",
  "      refreshBtn.disabled = true;",
  "      try { await api('/api/refresh', { method: 'POST', body: JSON.stringify({ uid: account.uid }) }); await load(); }",
  "      catch (error) { alert(error.message); } finally { refreshBtn.disabled = false; }",
  "    };",
  "    const removeBtn = el('button', '', '移除');",
  "    removeBtn.onclick = async () => {",
  "      if (!confirm('移除 ' + (account.nickname || account.uid) + '？（只从 hub 移除，不动 WorkBuddy）')) return;",
  "      await api('/api/account/remove', { method: 'POST', body: JSON.stringify({ uid: account.uid }) });",
  "      await load();",
  "    };",
  "    actions.append(switchBtn, refreshBtn, removeBtn);",
  "    card.append(actions);",
  "    host.append(card);",
  "  }",
  "}",
  "function renderChain(state) {",
  "  const host = document.getElementById('chain');",
  "  host.replaceChildren();",
  "  const proxy = state.proxy || {};",
  "  const alive = Boolean(state.activeUid);",
  "  const regionShort = (proxy.routingRegion || proxy.accountRegion || '—').toUpperCase();",
  "  const routing = (proxy.modelRouting || []).map((item) => item.id + '→' + (item.upstreamModel || '不可用') + (item.available ? '' : '（不可用）')).join(' · ');",
  "  const who = alive ? (proxy.accountNickname || '—') + '(' + (proxy.accountUidShort || '—') + ')' : '无当前账号';",
  "  const line = el('div', 'chain');",
  "  line.append(el('b', '', '当前账号: '), document.createTextNode(who));",
  "  line.append(document.createTextNode(' · 区域: '));",
  "  line.append(el('b', '', regionShort));",
  "  line.append(document.createTextNode(' · 出网点: '));",
  "  line.append(el('b', '', proxy.upstreamBaseURL || '—'));",
  "  line.append(document.createTextNode(' · 计费模型: '));",
  "  line.append(el('b', '', routing || '—'));",
  "  if (proxy.routingRegionKnown === false && alive) line.append(el('div', 'note', '(出网点未就绪，区域按账号推断)'));",
  "  if (proxy.regionAligned === false) {",
  "    line.classList.add('bad');",
  "    line.append(el('span', 'warn', 'token 与出网点区域不一致，请求会被拒绝，请重新切换账号'));",
  "    line.append(el('div', 'note', 'token 区域 ' + (proxy.tokenRegion || 'unknown') + ' / 出网点区域 ' + (proxy.upstreamRegion || 'unknown')));",
  "  }",
  "  host.append(line);",
  "}",
  "function tile(host, label, value) { const box = el('div', 'tile'); box.append(el('b', '', value)); box.append(el('span', '', label)); host.append(box); }",
  "function renderTiles(state) {",
  "  const usage = state.usage;",
  "  const host = document.getElementById('tiles');",
  "  host.replaceChildren();",
  "  tile(host, '今日 WorkBuddy 积分', fmt(usage.today.workbuddyCredit));",
  "  tile(host, '今日余额净减少', fmt(usage.today.curveLoss));",
  "  tile(host, '今日反代请求', fmt(usage.today.proxyRequests, 0));",
  "  tile(host, '今日失败请求', fmt(usage.today.proxyErrors, 0));",
  "  tile(host, '未对账差额', fmt(usage.today.unexplained) + ' 积分');",
  "  tile(host, '30 天请求总量', fmt((usage.sources.proxy.totals || {}).requests || 0, 0));",
  "}",
  "function renderChart(state) {",
  "  const host = document.getElementById('chart');",
  "  host.replaceChildren();",
  "  const days = state.usage.daily.slice(-30);",
  "  const maxRequests = Math.max(1, ...days.map((day) => day.proxyRequests));",
  "  const maxCredit = Math.max(1, ...days.map((day) => day.workbuddyCredit));",
  "  for (const day of days) {",
  "    const col = el('div', 'col');",
  "    col.title = day.day + ' · 请求 ' + day.proxyRequests + ' · 积分 ' + fmt(day.workbuddyCredit) + ' · 输入 ' + fmt(day.proxyInputTokens, 0);",
  "    const credit = el('i', 'credit');",
  "    credit.style.height = Math.max(1, Math.round((day.workbuddyCredit / maxCredit) * 60)) + 'px';",
  "    const req = el('i', '');",
  "    req.style.height = Math.max(1, Math.round((day.proxyRequests / maxRequests) * 60)) + 'px';",
  "    col.append(credit, req);",
  "    host.append(col);",
  "  }",
  "  const sources = state.usage.sources;",
  "  const parts = [",
  "    'WorkBuddy 库: ' + (sources.workbuddy.available ? '可用' : '不可用 — ' + sources.workbuddy.reason),",
  "    '反代日志: ' + (sources.proxy.available ? '可用' : '不可用 — ' + sources.proxy.reason),",
  "    '余额曲线: ' + sources.curve.points + ' 点',",
  "  ];",
  "  if (state.usage.today.unexplained > 0) parts.push('余额掉的比记账多，可能有别处在用这个号');",
  "  document.getElementById('sources').textContent = parts.join(' · ');",
  "}",
  "function renderGroups(state) {",
  "  const host = document.getElementById('groups');",
  "  host.replaceChildren();",
  "  const credits = state.credits;",
  "  if (!credits) { host.append(el('div', 'note', '无数据')); return; }",
  "  const table = el('table');",
  "  const head = el('tr');",
  "  ['分组', '总量', '剩余', '已用'].forEach((name) => head.append(el('th', '', name)));",
  "  table.append(head);",
  "  for (const group of credits.groups) {",
  "    const row = el('tr');",
  "    row.append(el('td', '', group.name || group.kind));",
  "    row.append(el('td', '', fmt(group.total)));",
  "    row.append(el('td', '', fmt(group.left)));",
  "    row.append(el('td', '', fmt(group.used)));",
  "    table.append(row);",
  "  }",
  "  host.append(table);",
  "}",
  "function renderCheckin(state) {",
  "  const host = document.getElementById('checkin');",
  "  host.replaceChildren();",
  "  const checkin = state.checkin;",
  "  if (!checkin) { host.append(el('div', 'note', '无数据')); return; }",
  "  host.append(el('div', '', '连续 ' + checkin.streakDays + ' 天 · ' + (checkin.todayCheckedIn ? '今日已签' : '今日未签') + ' · 今日 +' + fmt(checkin.todayCredit) + ' 积分'));",
  "}",
  "function renderRecent(state) {",
  "  const host = document.getElementById('recent');",
  "  host.replaceChildren();",
  "  const items = state.usage.recentMessages || [];",
  "  if (items.length === 0) { host.append(el('div', 'note', '无记录')); return; }",
  "  const table = el('table');",
  "  const head = el('tr');",
  "  ['时间', '积分', '模型', '会话'].forEach((name) => head.append(el('th', '', name)));",
  "  table.append(head);",
  "  for (const item of items) {",
  "    const row = el('tr');",
  "    row.append(el('td', '', shortDate(item.at)));",
  "    row.append(el('td', '', fmt(item.credit)));",
  "    row.append(el('td', '', item.model || '—'));",
  "    row.append(el('td', '', (item.title || item.sessionId || '').slice(0, 18)));",
  "    table.append(row);",
  "  }",
  "  host.append(table);",
  "}",
  "function renderHeader(state) {",
  "  const proxy = document.getElementById('h-proxy');",
  "  proxy.textContent = '反代 ' + (state.proxy.health.up ? '在线' : '离线');",
  "  proxy.className = 'pill ' + (state.proxy.health.up ? 'ok' : 'bad');",
  "  proxy.title = state.proxy.health.up ? JSON.stringify(state.proxy.health.credit || {}) : (state.proxy.health.error || '');",
  "  const align = document.getElementById('h-align');",
  "  align.textContent = state.proxy.aligned ? '账号对齐' : '账号不一致';",
  "  align.className = 'pill ' + (state.proxy.aligned ? 'ok' : 'warn');",
  "  document.getElementById('h-acc').textContent = state.accounts.length + ' 个账号';",
  "  const note = document.getElementById('align-note');",
  "  note.textContent = state.proxy.aligned",
  "    ? 'token.json 的 sub 与 WorkBuddy 登录态一致（' + (state.proxy.snapshot.nickname || state.proxy.snapshot.uid) + '），反代不会触发重扫。'",
  "    : '不一致：token.json sub=' + (state.proxy.token.sub || '—') + ' / snapshot uid=' + (state.proxy.snapshot.uid || '—') + '，反代会先重扫内存（约 2 分钟失败窗口）。';",
  "}",
  "async function doSwitch(uid) {",
  "  const buttons = Array.from(document.querySelectorAll('button'));",
  "  buttons.forEach((button) => { button.disabled = true; });",
  "  try {",
  "    const result = await api('/api/switch', { method: 'POST', body: JSON.stringify({ uid }) });",
  "    await load();",
  "    let text = '已切换' + (result.verified === true ? '，探针 200 通过' : result.verified === false ? '，但探针失败' : '，反代离线未验证');",
  "    if (result.warning) text += '\\n\\n注意：' + result.warning;",
  "    alert(text);",
  "  } catch (error) {",
  "    alert('切换失败：' + error.message);",
  "  } finally {",
  "    buttons.forEach((button) => { button.disabled = false; });",
  "  }",
  "}",
  "async function load() {",
  "  const state = await api('/api/state');",
  "  renderHeader(state);",
  "  renderChain(state);",
  "  renderAccounts(state);",
  "  renderTiles(state);",
  "  renderChart(state);",
  "  renderGroups(state);",
  "  renderCheckin(state);",
  "  renderRecent(state);",
  "}",
  "const errBox = document.getElementById('login-err');",
  "document.getElementById('btn-refresh').onclick = () => load().catch((error) => alert(error.message));",
  "document.getElementById('btn-embed').onclick = () => window.open('/login?token=' + encodeURIComponent(TOKEN), '_blank', 'width=520,height=760');",
  "document.getElementById('btn-scan').onclick = async (event) => {",
  "  const button = event.target;",
  "  button.disabled = true; button.textContent = '扫描中…';",
  "  try {",
  "    const result = await api('/api/login/scan', { method: 'POST', body: '{}' });",
  "    await load();",
  "    errBox.classList.add('hidden');",
  "    alert('已导入 ' + (result.account.nickname || result.account.uid) + '（' + Math.round(result.ms / 1000) + 's）');",
  "  } catch (error) {",
  "    errBox.classList.remove('hidden');",
  "    errBox.textContent = error.message;",
  "  } finally { button.disabled = false; button.textContent = '扫描当前登录'; }",
  "};",
  "document.getElementById('btn-paste').onclick = async (event) => {",
  "  const button = event.target;",
  "  const token = document.getElementById('tok').value.trim();",
  "  if (!token) return;",
  "  button.disabled = true;",
  "  try {",
  "    await api('/api/login/token', { method: 'POST', body: JSON.stringify({ token, makeActive: document.getElementById('paste-active').checked }) });",
  "    document.getElementById('tok').value = '';",
  "    errBox.classList.add('hidden');",
  "    await load();",
  "  } catch (error) {",
  "    errBox.classList.remove('hidden');",
  "    errBox.textContent = error.message;",
  "  } finally { button.disabled = false; }",
  "};",
  "load().catch((error) => { document.getElementById('align-note').textContent = '加载失败：' + error.message; });",
  "setInterval(() => load().catch(() => {}), 30000);",
];

function renderPanel({ clientToken }) {
  const hubToken = JSON.stringify(clientToken ?? '');
  const panelScript = PANEL_SCRIPT.map((line) => line.replace('__HUB_TOKEN__', hubToken)).join('');
  return [
  '<!doctype html>',
  '<html lang="zh-CN"><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width,initial-scale=1">',
  '<title>WB Hub · WorkBuddy 反代账号中枢</title>',
  '<style>' + CSS + '</style></head>',
  '<body>',
  '<header><h1>WB Hub</h1>',
  '  <span id="h-proxy" class="pill">反代 …</span>',
  '  <span id="h-align" class="pill">账号对齐 …</span>',
  '  <span id="h-acc" class="pill">…</span>',
  '  <span class="spacer"></span>',
  '  <button id="btn-refresh">刷新</button>',
  '</header>',
  '<main>',
  '  <section><h2>当前账号 → 区域 → 可用模型（只读）</h2><div id="chain"></div></section>',
  '  <section><h2>账号</h2><div id="accounts" class="accounts"></div><div class="note" id="align-note"></div></section>',
  '  <section><h2>今日 / 近 30 天消耗</h2><div class="tiles" id="tiles"></div><div class="chart" id="chart"></div>',
  '    <div class="legend"><em>反代请求数</em><em class="cream">WorkBuddy 积分</em></div><div class="note" id="sources"></div></section>',
  '  <section class="grid2"><div><h2>积分明细（当前账号）</h2><div id="groups"></div>',
  '    <h2 style="margin-top:14px">签到</h2><div id="checkin"></div></div>',
  '    <div><h2>最近消耗（WorkBuddy 会话）</h2><div id="recent" style="max-height:260px;overflow:auto"></div></div></section>',
  '  <section><h2>登录 / 添加账号</h2><div class="grid2">',
  '    <div><div class="note">L0 · 扫描当前 WorkBuddy 登录态（只读内存，约 20–120 秒）</div>',
  '      <div class="actions"><button id="btn-scan">扫描当前登录</button></div>',
  '      <div class="note" style="margin-top:14px">L2 · 内嵌登录页（登录完成后回来点「扫描当前登录」收口）</div>',
  '      <div class="actions"><button id="btn-embed">打开内嵌登录</button></div></div>',
  '    <div><div class="note">L1 · 粘贴 token（JWT 或 Bearer …），可顺手设为当前反代账号</div>',
  '      <textarea id="tok" placeholder="eyJhbGciOi... 或 Bearer eyJhbGciOi..."></textarea>',
  '      <div class="actions"><button id="btn-paste" class="primary">导入</button>',
  '        <label class="note"><input type="checkbox" id="paste-active"> 同时设为反代账号</label></div></div>',
  '  </div><div class="err hidden" id="login-err"></div></section>',
  '</main>',
  '  <script>', panelScript, '</script>',
  '  </body></html>',
  ].join('\n');
}

function renderLoginHelper({ clientToken, baseURL }) {
  const hubToken = JSON.stringify(clientToken ?? '');
  const lines = [
    '<!doctype html>',
    '<html lang="zh-CN"><head><meta charset="utf-8"><title>WB Hub · 登录</title>',
    '<style>' + CSS,
    'body { background: var(--bg); }',
    'iframe { width: 100%; height: calc(100vh - 150px); border: 0; border-radius: 10px; background: #fff; }',
    '.wrap { padding: 12px 14px; }',
    '</style></head>',
    '<body>',
    '<div class="wrap">',
    '  <div style="display:flex;gap:8px;align-items:center">',
    '    <b style="font-size:14px">登录 WorkBuddy</b>',
    '    <span class="note" style="flex:1">在下面的页面登录后，点右侧按钮把登录态收进 hub。</span>',
    '    <button id="collect" class="primary">我已登录，导入</button>',
    '  </div>',
    '  <div class="note" style="margin:6px 0 10px">收口方式是只读扫描本机 WorkBuddy 进程里的 token，不会修改任何登录态。若 WorkBuddy 未运行，请先启动它。</div>',
    '  <iframe src="' + baseURL + '/" referrerpolicy="no-referrer"></iframe>',
    '  <div class="err hidden" id="err"></div>',
    '</div>',
    '<script>',
    'const TOKEN = ' + hubToken + ';',
    "document.getElementById('collect').onclick = async (event) => {",
    '  const button = event.target;',
    "  button.disabled = true; button.textContent = '扫描中…';",
    '  try {',
    "    const response = await fetch('/api/login/scan', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': TOKEN }, body: '{}' });",
    '    const json = await response.json();',
    "    if (!response.ok || json.ok === false) throw new Error(json.error || 'failed');",
    "    button.textContent = '导入成功：' + (json.account.nickname || json.account.uid);",
    '  } catch (error) {',
    "    document.getElementById('err').classList.remove('hidden');",
    "    document.getElementById('err').textContent = error.message;",
    '    button.disabled = false;',
    "    button.textContent = '我已登录，导入';",
    '  }',
    '};',
    '</script>',
    '</body></html>',
  ];
  return lines.join('\n');
}

export { renderPanel, renderLoginHelper };