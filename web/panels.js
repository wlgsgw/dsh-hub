/**
 * DSH Hub — 五个面板组件（ESM，React 通过 globalThis.React / setReact 注入）。
 *
 *   AccountsTab  账号卡列表：一键切换 / 刷新积分 / 移除
 *   CreditsTab   积分看板：剩余/总量/已用/套餐 + 分组进度条 + 签到
 *   UsageTab     消耗视图：今日 tiles + 30 天双柱状图 + 未对账差额 + 最近会话表
 *   LoginTab     登录：L0 扫描 / L1 粘贴 / L2 内嵌入口
 *   DiagnosticTab 诊断：反代 8787 健康、token/snapshot 一致性、数据源可用性
 *
 * 约定：组件只读 props.state（normalizeState 之后的形状）、props.busy 与回调；
 * 所有动作由外层 HubPage 通过 state.js 的 store.run 注入，组件内不发请求。
 */
import { getReact } from './state.js';

const h = (...args) => getReact().createElement(...args);
const Pill = (props) => h('span', { className: 'wbh-pill ' + (props.tone || '') }, props.children);

export function fmt(n, d) {
  const value = Number(n);
  if (!Number.isFinite(value)) return '—';
  return value.toLocaleString('zh-CN', { maximumFractionDigits: d === undefined ? 2 : d });
}

export function short(ms) {
  try {
    return new Date(ms).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '—';
  }
}

function tile(key, value, label) {
  return h('div', { className: 'wbh-tile', key }, h('b', null, value), h('span', null, label));
}

/** 一个分组一条进度条：剩余占比 < 10% 变红。 */
function GroupRow(props) {
  const group = props.group;
  const ratio = group.total > 0 ? Math.max(0, Math.min(1, group.left / group.total)) : 0;
  return h(
    'div',
    { className: 'wbh-group', key: group.kind },
    h(
      'div',
      { className: 'wbh-group-head' },
      h('span', null, group.name || group.kind),
      h('span', { className: 'wbh-meta' }, fmt(group.left) + ' / ' + fmt(group.total) + ' 剩余'),
    ),
    h('div', { className: 'wbh-bar' }, h('i', { className: ratio * 100 < 10 ? 'low' : '', style: { width: (ratio * 100).toFixed(1) + '%' } })),
  );
}

/** 区域列表：优先用服务端下发的，缺失时用内置默认（保证按钮一定出现）。 */
export function regionList(regions) {
  return Array.isArray(regions) && regions.length > 0
    ? regions
    : [
        { id: 'cn', label: '中国大陆' },
        { id: 'intl', label: '国际版 WorkBuddy' },
        { id: 'global', label: 'CodeBuddy 全球站' },
      ];
}

/** 区域徽标文案。 */
export function REGION_LABEL(region) {
  if (region === 'intl') return '国际版';
  if (region === 'global') return '全球站';
  return '国内版';
}

export function AccountCard(props) {
  const account = props.account;
  const credits = account.credits;
  const ratio = credits && credits.total > 0 ? Math.max(0, Math.min(1, credits.left / credits.total)) : 0;
  const disabled = props.busy === true;
  return h(
    'div',
    { className: 'wbh-card' + (account.active ? ' on' : '') },
    h(
      'div',
      { className: 'wbh-card-head' },
      h(Pill, { tone: account.region === 'cn' ? '' : 'info' }, REGION_LABEL(account.region)),
      h('b', null, account.label || account.nickname || String(account.uid).slice(0, 8)),
      account.active ? h(Pill, { tone: 'ok' }, '当前反代账号') : null,
      account.broken ? h(Pill, { tone: 'bad' }, 'token 过期') : null,
      credits && credits.left <= (props.lowCredit ?? 50) ? h(Pill, { tone: 'warn' }, '积分告警') : null,
    ),
    h('div', { className: 'wbh-meta' }, 'uid ' + account.uid + ' · ' + (account.phone || account.type || '')),
    h(
      'div',
      { className: 'wbh-meta' },
      '来源 ' +
        account.obtainedBy +
        ' · token ' +
        account.tokenMask +
        ' · 到期 ' +
        (account.expiresInHours === null || account.expiresInHours === undefined ? '?' : account.expiresInHours + 'h'),
    ),
    credits
      ? h(
          'div',
          null,
          h('div', { className: 'wbh-credit' }, fmt(credits.left), h('small', null, ' / ' + fmt(credits.total) + ' 积分')),
          h('div', { className: 'wbh-bar' }, h('i', { className: ratio * 100 < 10 ? 'low' : '', style: { width: (ratio * 100).toFixed(1) + '%' } })),
          h('div', { className: 'wbh-meta' }, '套餐 ' + (credits.planName || '—') + ' · 已用 ' + fmt(credits.used)),
        )
      : h('div', { className: 'wbh-meta' }, '积分未知（点「刷新积分」拉一次）'),
    h(
      'div',
      { className: 'wbh-row' },
      h(
        'button',
        {
          className: 'wbh-btn primary',
          disabled: account.active === true || disabled,
          onClick: () => props.onSwitch(account.uid),
        },
        account.active ? '已启用' : '一键切换',
      ),
      h('button', { className: 'wbh-btn', disabled, onClick: () => props.onRefresh(account.uid) }, '刷新积分'),
      h('button', { className: 'wbh-btn', disabled, onClick: () => props.onRemove(account) }, '移除'),
    ),
  );
}

/**
 * 扫码登录卡片：微信扫码 → 自动入库 → 可选直接设为当前反代账号。
 * 二维码由 hub 后端渲染成 data URL，本组件只负责显示与轮询。
 */
/**
 * 从 CodeBuddy（国际版客户端）直接读登录态，不需要扫码。
 * 状态由 /api/login/codebuddy/status 提供；导入时后端解密 state.vscdb。
 */
export function CodebuddyCard(props) {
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
        setMessage(
          '已导入 ' + name + (ok ? '（探针通过，剩余 ' + Number(result.probe.left ?? 0).toFixed(2) + ' 积分）' : '（探针未通过：' + (result.probe?.error ?? '未知') + '）') +
          (result.upstream?.ok ? '，反代已切到 ' + result.upstream.baseURL : ''),
        );
      })
      .catch((error) => setMessage('导入失败：' + (error && error.message ? error.message : String(error))))
      .finally(() => setBusy(false));
  };

  const available = status !== null && status.available === true;
  return h(
    'div',
    { className: 'wbh-qr-card' },
    h('div', { className: 'wbh-qr-head' },
      h('b', null, '从 CodeBuddy 读取国际版账号'),
      h('span', { className: 'wbh-meta' }, '直接读本地客户端已登录的账号，不用扫码')),
    status === null
      ? h('div', { className: 'wbh-note' }, '检测中…')
      : available
        ? h('div', { className: 'wbh-note' },
            '已找到：' + (status.nickname || status.uid) + '（' + (status.domain || '国际版') + '）')
        : h('div', { className: 'wbh-note' }, '不可用：' + (status.reason || '请在 CodeBuddy 客户端登录后再试')),
    message.length > 0 ? h('div', { className: 'wbh-note' }, message) : null,
    h('div', { className: 'wbh-row' },
      h('button', { className: 'wbh-btn primary', disabled: busy || !available || props.busy === true, onClick: doImport },
        busy ? '读取中…' : '读取并保存'),
      h('button', { className: 'wbh-btn', disabled: busy, onClick: probe }, '重新检测'),
      h('label', { className: 'wbh-note' },
        h('input', { type: 'checkbox', checked: makeActive, onChange: (event) => setMakeActive(event.target.checked === true) }),
        ' 保存后立即设为当前反代账号')),
    h('div', { className: 'wbh-note' },
      '只读 CodeBuddy 的本地登录状态（AES-GCM 解密 + DPAPI 取密钥），不改动客户端本身。'),
  );
}

export function QrLoginCard(props) {
  const React = getReact();
  const [qr, setQr] = React.useState(null);
  const [status, setStatus] = React.useState('idle');
  const [message, setMessage] = React.useState('');
  const [makeActive, setMakeActive] = React.useState(true);
  const [region, setRegion] = React.useState(props.defaultRegion || 'cn');
  const regionRef = React.useRef(region);

  regionRef.current = region;
  const timerRef = React.useRef(null);
  const stateRef = React.useRef({ makeActive });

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
                setMessage('已保存：' + (polled.account.label || polled.account.nickname || polled.account.uid) + (polled.switchError ? '（切换失败：' + polled.switchError + '）' : stateRef.current.makeActive ? '，并已设为当前账号' : ''));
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

  return h(
    'div',
    { className: 'wbh-qr-card' },
    h('div', { className: 'wbh-qr-head' },
      h('b', null, '扫码添加账号'),
      h('span', { className: 'wbh-meta' }, '微信扫码授权，自动保存到 hub')),
    h('div', { className: 'wbh-row' },
      h('span', { className: 'wbh-meta' }, '区域'),
      ...regionList(props.regions).map((item) =>
        h('button', {
          key: item.id,
          className: 'wbh-btn' + (region === item.id ? ' primary' : ''),
          onClick: () => setRegion(item.id),
        }, item.label))),
    region === 'cn'
      ? null
      : h('div', { className: 'wbh-note' }, '国际版与国内版账号、积分互不通用：扫码后在 ' + (region === 'intl' ? 'www.workbuddy.ai' : 'www.codebuddy.ai') + ' 侧使用。'),
    qr === null
      ? h('div', { className: 'wbh-qr-placeholder' }, status === 'loading' ? '正在生成二维码…' : '点下面的按钮获取二维码')
      : h('img', { className: 'wbh-qr-img', src: qr.qrDataUrl, alt: '微信扫码登录二维码', width: 200, height: 200 }),
    message.length > 0
      ? h('div', { className: status === 'error' ? 'wbh-err' : 'wbh-note' }, message)
      : null,
    h('div', { className: 'wbh-row' },
      h('button', { className: 'wbh-btn primary', disabled: props.busy === true || status === 'loading', onClick: begin },
        qr === null ? (status === 'expired' ? '重新获取二维码' : '获取二维码') : '刷新二维码'),
      h('label', { className: 'wbh-note' },
        h('input', { type: 'checkbox', checked: makeActive, onChange: (event) => setMakeActive(event.target.checked === true) }),
        ' 保存后立即设为当前反代账号')),
    h('div', { className: 'wbh-note' },
      '扫码后会先用探针验证 token，通过才写入 token.json；验证失败时账号仍会保存，可稍后手动切换。'),
  );
}

export function AccountsTab(props) {
  const state = props.state;
  const proxy = state.proxy;
  return h(
    'div',
    null,
    h(CodebuddyCard, {
      busy: props.busy,
      onCodebuddyStatus: props.onCodebuddyStatus,
      onImportCodebuddy: props.onImportCodebuddy,
    }),
    h(QrLoginCard, {
      busy: props.busy,
      regions: props.state.regions,
      defaultRegion: props.defaultRegion,
      onStartQr: props.onStartQr,
      onPollQr: props.onPollQr,
    }),
    state.accounts.length === 0
      ? h('div', { className: 'wbh-note' }, '还没有账号。用上面的扫码添加，或到「登录」页扫描当前 WorkBuddy 登录态、粘贴 token。')
      : h(
          'div',
          { className: 'wbh-cards' },
          state.accounts.map((account) =>
            h(AccountCard, {
              key: account.uid,
              account,
              busy: props.busy,
              lowCredit: state.alarm ? state.alarm.lowCredit : 50,
              onSwitch: props.onSwitch,
              onRefresh: props.onRefresh,
              onRemove: props.onRemove,
              onSetRegion: props.onSetRegion,
            }),
          ),
        ),
    h(
      'div',
      { className: 'wbh-note' },
      proxy.aligned
        ? 'token.json 与 WorkBuddy 登录态一致（' + (proxy.snapshot.nickname || proxy.snapshot.uid || '—') + '），反代不会触发重扫。'
        : '不一致：token.json sub=' +
            (proxy.token.sub || '—') +
            ' / snapshot uid=' +
            (proxy.snapshot.uid || '—') +
            '，反代会先重扫内存（约 2 分钟失败窗口）。',
    ),
    h(
      'div',
      { className: 'wbh-note' },
      'hub 数据目录 ' + (state.hub ? state.hub.home : '—') + ' · 面板端口 ' + (state.hub ? state.hub.port : '—'),
    ),
  );
}

export function CreditsTab(props) {
  const state = props.state;
  const credits = state.credits;
  const checkin = state.checkin;
  if (!credits) return h('div', { className: 'wbh-note' }, '暂无积分数据，先点右上角「刷新」。');
  const ratio = credits.total > 0 ? Math.max(0, Math.min(1, credits.left / credits.total)) : 0;
  return h(
    'div',
    null,
    h(
      'div',
      { className: 'wbh-tiles' },
      tile('left', fmt(credits.left), '剩余积分'),
      tile('total', fmt(credits.total), '周期总量'),
      tile('used', fmt(credits.used), '本期已用'),
      tile('plan', credits.planName || '—', credits.isPaidUser ? '付费套餐' : '免费套餐'),
    ),
    h('div', { className: 'wbh-note' }, '当前账号总量进度 ' + (ratio * 100).toFixed(1) + '%'),
    h('div', { className: 'wbh-bar', style: { marginTop: 4 } }, h('i', { className: ratio * 100 < 10 ? 'low' : '', style: { width: (ratio * 100).toFixed(1) + '%' } })),
    h(
      'div',
      { style: { marginTop: 14 } },
      h('table', { className: 'wbh-table' },
        h('thead', null, h('tr', null, h('th', null, '分组'), h('th', null, '总量'), h('th', null, '剩余'), h('th', null, '已用'), h('th', null, '进度'))),
        h('tbody', null, (credits.groups || []).map((group) => {
          const groupRatio = group.total > 0 ? Math.max(0, Math.min(1, group.left / group.total)) : 0;
          return h('tr', { key: group.kind },
            h('td', null, group.name || group.kind),
            h('td', null, fmt(group.total)),
            h('td', null, fmt(group.left)),
            h('td', null, fmt(group.used)),
            h('td', { style: { width: 120 } }, h('div', { className: 'wbh-bar' }, h('i', { className: groupRatio * 100 < 10 ? 'low' : '', style: { width: (groupRatio * 100).toFixed(1) + '%' } }))));
        })),
      ),
    ),
    (credits.packages || []).length === 0
      ? null
      : h(
          'div',
          { className: 'wbh-note' },
          '积分包：' + credits.packages.map((item) => item.code.slice(-8) + ' ' + fmt(item.left) + '/' + fmt(item.total)).join(' · '),
        ),
    checkin
      ? h(
          'div',
          { className: 'wbh-checkin' },
          h(Pill, { tone: checkin.todayCheckedIn ? 'ok' : 'warn' }, checkin.todayCheckedIn ? '今日已签' : '今日未签'),
          h('span', { className: 'wbh-note', style: { marginLeft: 8 } },
            '连续 ' + checkin.streakDays + ' 天 · 今日 +' + fmt(checkin.todayCredit) + ' · 累计签到奖励 ' + fmt(checkin.totalCredits)),
        )
      : h('div', { className: 'wbh-note' }, '签到状态不可用（当前账号 token 失效或接口未返回）'),
  );
}

export function UsageTab(props) {
  const usage = props.state.usage;
  const days = usage.daily.slice(-30);
  let maxReq = 1;
  let maxCredit = 1;
  for (const day of days) {
    if (day.proxyRequests > maxReq) maxReq = day.proxyRequests;
    if (day.workbuddyCredit > maxCredit) maxCredit = day.workbuddyCredit;
  }
  const totals = usage.sources.proxy.totals || {};
  return h(
    'div',
    null,
    h(
      'div',
      { className: 'wbh-tiles' },
      tile('credit', fmt(usage.today.workbuddyCredit), '今日 WorkBuddy 积分'),
      tile('loss', fmt(usage.today.curveLoss), '今日余额净减少'),
      tile('req', fmt(usage.today.proxyRequests, 0), '今日反代请求'),
      tile('err', fmt(usage.today.proxyErrors, 0), '今日失败'),
      tile('unexplained', fmt(usage.today.unexplained), '未对账差额'),
      tile('total30', fmt(totals.requests || 0, 0), '30 天请求总量'),
    ),
    h(
      'div',
      { className: 'wbh-chart' },
      days.map((day) =>
        h(
          'div',
          {
            key: day.day,
            className: 'wbh-col',
            title:
              day.day +
              ' · 请求 ' + day.proxyRequests +
              ' · 失败 ' + day.proxyErrors +
              ' · 积分 ' + fmt(day.workbuddyCredit) +
              ' · 输入 ' + fmt(day.proxyInputTokens, 0),
          },
          h('i', { className: 'credit', style: { height: Math.max(1, Math.round((day.workbuddyCredit / maxCredit) * 56)) + 'px' } }),
          h('i', { style: { height: Math.max(1, Math.round((day.proxyRequests / maxReq) * 56)) + 'px' } }),
        ),
      ),
    ),
    h(
      'div',
      { className: 'wbh-note' },
      '蓝=反代请求 · 黄=WorkBuddy 积分 · 源：' +
        (usage.sources.workbuddy.available ? '库✓' : '库✗(' + usage.sources.workbuddy.reason + ')') +
        ' / ' +
        (usage.sources.proxy.available ? '日志✓' : '日志✗(' + usage.sources.proxy.reason + ')') +
        ' / 曲线 ' + usage.sources.curve.points + ' 点',
    ),
    usage.today.unexplained > 0
      ? h('div', { className: 'wbh-err' }, '余额掉得比记账多 ' + fmt(usage.today.unexplained) + ' 积分：可能有别处（手机端/网页版）也在用这个号。')
      : null,
    h(
      'table',
      { className: 'wbh-table', style: { marginTop: 12 } },
      h('thead', null, h('tr', null, h('th', null, '时间'), h('th', null, '积分'), h('th', null, '模型'), h('th', null, '会话'))),
      h('tbody', null,
        usage.recentMessages.length === 0
          ? h('tr', null, h('td', { colSpan: 4, className: 'wbh-note' }, '无记录'))
          : usage.recentMessages.slice(0, 20).map((item, index) =>
              h('tr', { key: item.sessionId + ':' + index },
                h('td', null, short(item.at)),
                h('td', null, fmt(item.credit)),
                h('td', null, item.model || '—'),
                h('td', null, (item.title || item.sessionId || '').slice(0, 16))),
            )),
    ),
  );
}

export function LoginTab(props) {
  const refs = getReact().useRef(null);
  const [pasteRegion, setPasteRegion] = getReact().useState('cn');
  const activeRef = getReact().useRef(null);
  const pastedRef = getReact().useRef(null);
  void refs;
  const busy = props.busy === true;
  return h(
    'div',
    null,
    h('div', { className: 'wbh-note' }, 'L0 · 扫描当前 WorkBuddy 登录态（只读进程内存，约 20–120 秒）'),
    h('div', { className: 'wbh-row' },
      h('button', { className: 'wbh-btn primary', disabled: busy, onClick: props.onScan }, busy ? '处理中…' : '扫描当前登录')),
    h('div', { className: 'wbh-note', style: { marginTop: 16 } }, 'L1 · 粘贴 token（JWT 或 Bearer …）'),
    h('div', { className: 'wbh-row' },
      h('span', { className: 'wbh-meta' }, '区域'),
      ...regionList(props.regions).map((item) =>
        h('button', {
          key: item.id,
          className: 'wbh-btn' + (pasteRegion === item.id ? ' primary' : ''),
          onClick: () => setPasteRegion(item.id),
        }, item.label))),
    h('textarea', { className: 'wbh-textarea', ref: pastedRef, placeholder: 'eyJhbGciOi... 或 Bearer eyJhbGciOi...' }),
    h('div', { className: 'wbh-row' },
      h('button', {
        className: 'wbh-btn primary',
        disabled: busy,
        onClick: () => {
          const value = pastedRef.current ? String(pastedRef.current.value).trim() : '';
          if (value.length === 0) return;
          pastedRef.current.value = '';
          props.onPaste(value, activeRef.current ? activeRef.current.checked === true : false, pasteRegion);
        },
      }, '导入'),
      h('label', { className: 'wbh-note' }, h('input', { type: 'checkbox', ref: activeRef }), ' 同时设为反代账号')),
    h('div', { className: 'wbh-note', style: { marginTop: 16 } },
      'L2 · 完整登录页（登录完成后回来点 L0 收口）：',
      h('a', { href: props.loginUrl || '/dsh-hub/login', target: '_blank', rel: 'noreferrer' }, ' 打开 DSH Hub 登录页')),
    h('div', { className: 'wbh-note' },
      '说明：L0 只读内存，不改任何登录态；L1 的 token 只在 hub 本地落盘（0600）。'),
  );
}

export function DiagnosticTab(props) {
  const state = props.state;
  const proxy = state.proxy;
  const health = proxy.health || {};
  const usage = state.usage;
  const upstream = state.upstreamAccounts || { available: false, reason: 'missing' };
  const row = (key, label, value) => h('tr', { key }, h('td', null, label), h('td', null, value));
  return h(
    'div',
    null,
    h('table', { className: 'wbh-table' },
      h('tbody', null,
        row('proxy', '反代' + (proxy.url ? ' · ' + proxy.url : ''), health.up ? h(Pill, { tone: 'ok' }, '在线') : h(Pill, { tone: 'bad' }, '离线 ' + (health.error || ''))),
        row('mode', '通道', h('span', null, (health.credit && health.credit.mode) || '—', health.credit && health.credit.direct ? ' · direct' : '', health.credit && health.credit.fallbackToKey === false ? '' : ' · 可回落 key')),
        row('models', '模型', h('span', { className: 'wbh-meta' }, (health.models || []).join(' ') || '—')),
        row('align', '账号对齐', proxy.aligned ? h(Pill, { tone: 'ok' }, 'yes') : h(Pill, { tone: 'warn' }, 'no')),
        row('sub', 'token.json sub', h('span', { className: 'wbh-meta' }, proxy.token.sub || (proxy.token.present ? '不可解析' : '文件缺失'))),
        row('snap', 'snapshot uid', h('span', { className: 'wbh-meta' }, proxy.snapshot.uid || '缺失')),
        row('tokenfile', 'token 文件', h('span', { className: 'wbh-meta' }, proxy.tokenFile || '—')),
        row('accounts', '账号数', String(state.accounts.length)),
        row('upstream', '上游账号接口', upstream.available ? h(Pill, { tone: 'ok' }, '可用 ×' + (upstream.accounts || []).length) : h(Pill, { tone: 'bad' }, '不可用 — ' + upstream.reason)),
        row('db', 'WorkBuddy 库', usage.sources.workbuddy.available ? h(Pill, { tone: 'ok' }, '可用') : h(Pill, { tone: 'bad' }, '不可用 — ' + usage.sources.workbuddy.reason)),
        row('logs', '反代日志', usage.sources.proxy.available ? h(Pill, { tone: 'ok' }, '可用 · ' + fmt((usage.sources.proxy.totals || {}).requests || 0, 0) + ' 请求') : h(Pill, { tone: 'bad' }, '不可用 — ' + usage.sources.proxy.reason)),
        row('curve', '余额曲线', usage.sources.curve.points + ' 点（每 5 分钟一次，30 天窗口）'),
        row('checkin', '签到接口', state.checkin ? h(Pill, { tone: 'ok' }, '可用 · streak ' + state.checkin.streakDays) : h(Pill, { tone: 'warn' }, '无数据')),
        row('hub', 'hub 目录', h('span', { className: 'wbh-meta' }, state.hub ? state.hub.home : '—')),
        row('at', '状态采样', short(state.at)),
      ),
    ),
    proxy.aligned
      ? null
      : h('div', { className: 'wbh-err' }, 'token.json 与 snapshot 不一致：下一次请求会触发约 2 分钟的内存重扫。到「账号」页点一次「一键切换」即对齐。'),
    h('div', { className: 'wbh-note' },
      '诊断口径：反代在线 = 配置的 proxy.baseURL/healthz 可达；账号对齐 = token.json.sub 与 snapshot.primary.uid 相等；数据源可用性只看本地文件/接口能否打开，不影响页面其它部分。'),
  );
}

export const TABS = [
  { id: 'accounts', label: '账号', component: AccountsTab },
  { id: 'credits', label: '积分', component: CreditsTab },
  { id: 'usage', label: '消耗', component: UsageTab },
  { id: 'login', label: '登录', component: LoginTab },
  { id: 'diag', label: '诊断', component: DiagnosticTab },
];

export { GroupRow };
