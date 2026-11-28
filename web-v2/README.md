# web-v2 — UI v2 源码（权威）

2026-11-28 起面板 UI 重构为三 tab（总览 / 用量 / 管理），源码以本目录为准。
旧的 `web/`（五 tab 版：账号/积分/消耗/登录/诊断）保留作参考，但**不再与 `dist/client.js` 同步**。

## 文件

| 文件 | 作用 |
| --- | --- |
| `panels.js` | 三个 tab 的全部组件（CJS 模块体，与 bundle 内形态一致） |
| `index.js` | 页面组装 + 槽注册 + 顶栏（CJS 模块体） |
| `app.css` | 样式（拼接时自动生成 app.css.js 数组字面量） |
| `splice-v2.mjs` | 把上面三个文件整块拼进运行副本 `dist/client.js`（state.js / meta.js 原样保留） |

## 改 UI 的流程

```bash
# 1) 改 web-v2/{panels.js,index.js,app.css}
# 2) 拼进 bundle（默认路径 ~/.dsh/profiles/desktop/node_modules/dsh-hub/dist/client.js，
#    换机器用 DSH_HUB_BUNDLE 环境变量指定）
node web-v2/splice-v2.mjs
# 3) headless 渲染断言（在 default-workspace 下）
node hub-requests-render-test.mjs   # 27 断言：三 tab / 告警态 / 整页
node hub-diag-render-test.mjs      # 管理页系统状态在线/离线两态
# 4) 重启 DeepSeek Harness 生效（in-process 插件，模块已加载旧的）
```

## 设计约定

- 设计语言：Linear / Vercel 控制台 —— 安静的外壳、醒目的数据；暗色优先 + 跟随宿主 `--dsw-*` 变量。
- 高频操作（切换账号、刷新积分、看流量）一屏直达；低频动作（粘贴 token / 扫码 / CodeBuddy 导入）收进管理页折叠区。
- 顶栏只有状态灯 + 一行副标题（`反代 4ms · copilot.tencent.com · 当前 菠少 · 7 账号`，异常变红）+ 总积分大数字。
- 改 `index.js` 时同步更新 `BUILD_STAMP`（如 `hub-v2-20261128a`），用于确认浏览器加载了新 bundle。
