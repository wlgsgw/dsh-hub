# DSH Hub

把 WorkBuddy 反代账号中枢做成 **DeepSeek Harness（DSH）插件**：左侧侧栏一个图标，点开就是账号库、一键切换、积分余额和三源对账的消耗曲线。

**服务跑在 DSH 宿主进程内**，挂在同源前缀路由 `/dsh-hub` 上 —— 不再需要第二个 `node server.mjs` 进程，不额外占端口，hub token 也不下发到浏览器。

![DSH Hub 侧栏面板](docs/preview.svg)

## 装

```powershell
# 方式一：插件面板
#   DSH → 插件 → 添加插件 → 选本地目录（本仓库根目录）

# 方式二：命令行安装（profile 内的 plugin_manager）
#   install_bundle(target: "<本仓库绝对路径>")
```

装完重启 DSH（bundle patch 只在启动时装配），左侧侧栏会多出 **DSH Hub** 图标（order 35，紧挨 Purge 之后）。

## 换机 / 其他用户安装（兼容性说明）

本插件不含任何用户绝对路径，可直接在任意用户目录安装。安装后按下面顺序确认即可：

1. **无需改代码**：包内 `src/`、`web/`、`dist/client.js` 已是完整且自洽的版本（区域判定、原子回滚、模型路由齐全）。若从旧版本升级，务必用本目录整体覆盖，不要只替换个别文件——旧版 `src/health.mjs` 缺 `hostRegion/regionConsistent` 等导出，会导致宿主加载即报错、面板空白。
2. **配置路径**：`dsh-hub.json` 全部用 `~` 展开，装到谁机器上就指向谁的 home：
   - `home` → `<用户>/.dsh/wb-hub`（账号库）
   - `proxy.pluginDir` → `<用户>/.dsh/wb-proxy`（反代插件目录；若你的反代装在别处，改这一项为实际路径或写 `~` 开头路径）
   - `workbuddy.*` → `<用户>/.workbuddy/...`
   也可以用环境变量 `WB_HUB_CONFIG` 指到自定义配置文件。
3. **反代地址**：`proxy.baseURL` 默认 `http://127.0.0.1:8787`。若本机反代端口不同，改这里。
4. **前端产物**：UI v2（2026-11-28 起）源码在 `web-v2/`（三 tab：总览/用量/管理），改完执行 `node web-v2/splice-v2.mjs` 拼进 `dist/client.js`，详见 `web-v2/README.md`。旧版 `web/`（五 tab）保留作参考，不再与产物同步。
5. **平台差异**：Windows 支持 L0 内存扫描（`scan-token.ps1`）；macOS / Linux 上该方式不可用，请用扫码登录或粘贴 token（L1/L2）。其余功能三平台一致。
6. **自检**：换机后跑 `node scripts/smoke.mjs`（服务冒烟）与工作区根目录的 `hub-fix-linkcheck.mjs` / `hub-fix-selftest.mjs`（区域与回滚），全部 PASS 即为兼容。诊断脚本支持 `HUB_SRC=<插件src目录>` 或第一个参数指定源码路径。

## 区域（国内版 / 国际版）

WorkBuddy 有多套独立部署，账号与积分**互不通用**，token 也不能跨区使用：

| 区域 id | 站点 | 反代出网点 |
|---|---|---|
| `cn` | www.workbuddy.cn | copilot.tencent.com |
| `intl` | www.workbuddy.ai | www.workbuddy.ai |
| `global` | www.codebuddy.ai | www.codebuddy.ai |

三者的 realm / billing / signin 路径完全一致，只是 host 不同，所以同一套代码换 baseURL 即可。
每个账号记录带 `region` 字段，积分查询、token 探针、反代切换都按它选端点。

### 从 CodeBuddy 客户端直接读取国际版账号（不用扫码）

国际版登录在 **CodeBuddy** 客户端里（`CodeBuddy.exe`），扫码流程不适用。dsh-hub 直接读它的本地登录态：

```
%APPDATA%\CodeBuddy\Local State
  └─ os_crypt.encrypted_key  →  DPAPI(CurrentUser) → AES-256 密钥
%APPDATA%\CodeBuddy\User\globalStorage\state.vscdb
  └─ secret://{tencent-cloud.coding-copilot / planning-genie.new.accessToken}
      → v10 块：'v10' + 12B nonce + ciphertext + 16B tag
      → AES-256-GCM 解密 → { account, auth:{accessToken,refreshToken} }
```

面板「账号」栏第一张卡就是入口：**读取并保存**，可勾选直接设为当前反代账号。
只读，不修改 CodeBuddy 任何状态。

### 反代上游随区域切换

切号成功后 dsh-hub 会调反代的

```
POST http://127.0.0.1:8787/admin/direct-upstream
x-api-key: <proxy.clientToken>
{"baseURL":"https://www.codebuddy.ai"}
```

把出网点挪到同一片云；失败只记日志，不回滚账号切换。

### 扫码登录（国内版 / 全球站）

微信扫码全链路无浏览器依赖：OneID `social/wechat/login` → `qrconnect` → 长轮询 →
`social/wechat/callback` → WorkBuddy `signin/verify` → `signin/finalize`，拿到 access_token 入库。

## 配置

服务读包根目录的 `dsh-hub.json`；没有就从 `dsh-hub.json.example` 复制一份：

```powershell
Copy-Item dsh-hub.json.example dsh-hub.json
```

| 段 | 键 | 说明 |
|---|---|---|
| `home` | | 账号库目录，默认 `~/.dsh/wb-hub`（`accounts.json` + `credits/<uid>.jsonl`） |
| `proxy` | `pluginDir` | 反代插件目录，默认 `~/.dsh/wb-proxy`；切换时写它的 `logs/token.json` |
| `proxy` | `baseURL` | 反代地址，默认 `http://127.0.0.1:8787` |
| `workbuddy` | `accountSnapshot` / `db` | WorkBuddy 的 `account-snapshot.json` 与 `workbuddy.db` |
| `api` | `baseURL` | WorkBuddy 开放接口，默认 `https://www.workbuddy.cn` |
| `poll` | `creditsMs` | 后台积分轮询间隔，默认 5 分钟（最小 1 分钟） |
| `alarm` | `lowCredit` | 低积分告警阈值 |

路径支持 `~`。也可以用环境变量 `WB_HUB_CONFIG` 指到别处的配置文件。

插件自己的配置（`cordis.patch.yml` 里那条 `dsh-hub`）只有一个可选 `log` 函数：

```yaml
- insert:
    - id: dsh-hub
      name: 'dsh-hub'
      config:
        log: !!js (entry) => console.log('[dsh-hub]', entry)
```

## 面板做什么

| 页签 | 内容 |
|---|---|
| 账号 | 账号卡（别名、来源、过期时间、积分），一键切换，刷新积分，删除，改别名 |
| 登录 | 微信扫码（生成二维码 → 轮询 → 自动入库）、L0 内存扫描、L1 粘贴 token |
| 消耗 | WorkBuddy 库 `session_usage.credit_json` + 反代 `logs/proxy-*.jsonl` + 余额曲线差分，三源对账 |
| 反代 | 反代 `/healthz`、`token.json` 与 `account-snapshot.json` 一致性判定 |
| 曲线 | 当前账号 5 分钟粒度的余额历史与差值 |

## 端点

全部同源，走宿主前缀路由，宿主侧注入 `x-api-key`：

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/dsh-hub/` | 面板 HTML（服务端渲染版，`/login` 内嵌登录页也在这里） |
| GET | `/dsh-hub/__status` | 插件自检：配置路径、账号数、轮询间隔 |
| GET | `/dsh-hub/api/state[?refresh=1]` | 一次拿全：账号 + 积分 + 消耗 + 反代健康 |
| POST | `/dsh-hub/api/switch` | `{uid, dryRun?}` 原子切换 |
| POST | `/dsh-hub/api/refresh` | `{uid}` 或 `{all:true}` |
| POST | `/dsh-hub/api/login/qr/start` | 扫码登录：建会话，返回 data-URL 二维码 |
| POST | `/dsh-hub/api/login/qr/poll` | 扫码登录：轮询状态，命中即入库 |
| POST | `/dsh-hub/api/login/scan` | L0：扫描 WorkBuddy 进程里的 token |
| POST | `/dsh-hub/api/login/token` | L1：`{token, makeActive?}` |
| POST | `/dsh-hub/api/account/label` | `{uid,label}` |
| POST | `/dsh-hub/api/account/remove` | `{uid}` |

## 一键切换的算法

```
1. 反代可达？                    否 → 503，不动文件
2. token 被 WorkBuddy 接受？      否 → 409，不动文件
3. 原子写 proxy/logs/token.json   {token, exp, sub, scannedAt, via}
4. 原子写 account-snapshot.json   primary = {uid, nickname, …}
5. 经反代发一次 8 token 探针 → 非 200 则两个文件回滚
6. 成功：更新账号库 activeUid，前端 30 秒内刷新
```

## 目录

| 路径 | 作用 |
|---|---|
| `lib/index.js` | 宿主半边：`webServer.register({ kind: 'prefix', path: '/dsh-hub' })` |
| `src/server.mjs` | 服务入口：`createHubService()`，导出 handler / describe / start，**不监听端口** |
| `src/store.mjs` | 账号库 `accounts.json`、JWT 解析、脱敏视图 |
| `src/switch.mjs` | 原子写 token.json + snapshot，探针 + 回滚 |
| `src/upstream.mjs` | WorkBuddy 接口：积分汇总 / 账号列表 / 签到 / token 有效性 |
| `src/usage.mjs` | 三源消耗聚合 |
| `src/health.mjs` | 反代健康 + token/snapshot 一致性 |
| `src/login.mjs` `src/qrsignin.mjs` | L0 内存扫描 / L1 粘贴 / 扫码登录 |
| `src/ui.mjs` | 服务端渲染面板（零依赖内联 CSS/JS） |
| `web/` | 侧栏面板源码（React 组件 + 数据层），`node web/build.mjs` 产出 `dist/client.js` |
| `dist/client.js` | 构建产物，已被宿主拼进 `/plugins/dsh-hub/client.js` |

改了 `web/` 里的东西要重新构建：

```powershell
node dsh-hub\web\build.mjs        # 写 dist/client.js
node dsh-hub\web\build.mjs --check # 只校验产物与源码一致
```

## 开发自检

```powershell
node scripts/smoke.mjs            # 进程内 handler 冒烟：/、/healthz、/api/state
node web/test/state.test.mjs      # 数据层 + 五个面板的假 React 渲染
node web/test/bundle.test.mjs     # 产物契约：id、两个槽、无顶层 ESM
```

## 运行时数据（不进仓库）

`~/.dsh/wb-hub/accounts.json`、`~/.dsh/wb-hub/credits/<uid>.jsonl`。里面的 token 只在宿主进程内使用，面板只拿脱敏后的掩码。

## 关掉与回滚

- 插件面板里关掉 `dsh-hub`：停止后台积分轮询与 `/dsh-hub` 路由，不删任何文件。
- 彻底移除：从 profile 的 `dsh.profile.bundles` 与 `dependencies` 删掉 `dsh-hub`，删 `<profile>/node_modules/dsh-hub`，重启 DSH。

## License

MIT
