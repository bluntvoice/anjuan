# 案卷（AnJuan）跨会话进度交接单（HANDOFF）

> 本文件用于跨会话、桌面/手机协同或新开发者接手时快速对齐最新状态。每次完成重要里程碑并提交后，请同步刷新第 1、3 节。

---

## 1. 基线与交接

2026-12-31 更新能力补齐基于 `0004ba3`，版本仍为 `1.1.0`，变更留在隔离工作树。未提交、推送、打包或发布。

2026-12-30 的 Windows 手动更新工作以 `origin/main` 的 `3481bf2`、软件版本 `1.1.0` 为基线，未升版、打标签或发布。下表保留 2026-12-27 的历史交付记录，其安装包和回归数字不代表本轮验收。

| 项目 | 当前值 |
| --- | --- |
| 源码仓库路径 | `D:\CodexData\AnJuan` |
| 远程 GitHub 仓库 | `https://github.com/bluntvoice/anjuan`（`origin`） |
| 当前活跃分支 | `feat/enterprise-p0-p1` |
| 已提交代码基线 | 本轮提交后更新（**本地提交，尚未推送远程**） |
| 最新 Windows 安装包 | `D:\CodexData\AnJuan-delivery\enterprise-p0-p1\candidate-<commit>\candidate\anjuan-2.12.6-x64-setup.exe` |
| 对应 AGPL 源码归档 | `D:\CodexData\AnJuan-delivery\enterprise-p0-p1\candidate-<commit>\candidate\anjuan-2.12.6-src.zip` |
| 本机已安装位置 | `D:\工具\anjuan`（静默升级，用户数据独立存放不受升级影响） |
| 自动化门禁状态 | `check-release-readiness.js`、`test-original-ui.js`、`test-multi-currency.js`、`run-dual-runtime-suite.cjs`（Node + Electron **56/56**，零外联）全绿 |

---

## 2. 核心目录与关键文件地图

```text
D:\CodexData\AnJuan/
├── AGENTS.md                            # 仓库级工程红线与协作约束（必读）
├── docs/
│   ├── PRD.md                           # 案卷产品需求文档（功能规格、边界与路线图）
│   ├── HANDOFF.md                       # 本交接单
│   └── WINDOWS-RELEASING.md             # Windows x64 构建、门禁与发布准备手册
├── ACKNOWLEDGEMENTS.md · LICENSE · LICENSES/
├── server.js                            # Express 后端入口（企业身份模式挂载 phase2Router）
├── electron/
│   ├── main.js                          # Electron 主进程（Windows 无菜单栏、窗口图标绑定）
│   └── backend-env.js                   # 桌面端后端环境变量安全隔离
├── build/
│   ├── anjuan-icon.svg                  # 原创竖式 A4 双叠案卷袋矢量图标源
│   ├── icon.ico · icon.icns · icon.png  # 7 帧标准多分辨率 Windows 图标与 macOS 图标
│   ├── windows.json                     # Windows NSIS 打包配置
│   └── windows-installer.nsh            # 安装守护与安装后 SHChangeNotify 刷新图标缓存
├── src/
│   ├── migrations/001..032              # 上游固定迁移（只读不可修改）
│   ├── local-migrations/001..012        # 001..011 保持原样，012 新增三类裁判结果
│   ├── middleware/auth.js               # 鉴权与 pageAuth businessPages 白名单
│   ├── routes/phase2.js                 # 企业模式核心业务路由（含案件看板与统计总览）
│   ├── lib/provenance/                  # 纯 Node 原文照录、删减风险预警与冲突判定库
│   ├── lib/fact-chronology.js           # 案件看板后端投影、材料/来源/裁决服务
│   ├── lib/fact-chronology-export.js    # 案件看板单文件离线 HTML 导出（默认脱敏）
│   ├── lib/case-overview.js             # 统计总览聚合计算
│   ├── lib/overview-export-html.js      # 统计总览单文件离线 HTML 导出
│   └── lib/overview-export-xlsx.js      # 原生 Excel 案件台账与汇总统计
├── public/
│   ├── case.html · cases.html · index.html · calendar.html · overview.html
│   ├── case-board.html                  # V8 案件看板独立全宽页（时间线/矩阵/经过/待审）
│   ├── profile.html · users.html · login.html
│   └── css/
│       ├── vendor/basecoat.min.css      # 离线 Basecoat MIT 组件层
│       ├── style.css · modern-ui.css · overview.css · case-board.css
└── tools/
    ├── test-provenance.js               # 原文溯源与 4 组变异守卫测试
    ├── phase2/test-original-ui.js       # 原生前端 DOM 与请求契约测试
    └── phase5/
        ├── check-release-readiness.js   # 发布就绪、依赖锁、合规与隐私扫描门禁
        ├── test-fact-chronology.js      # 案件看板全链路端到端测试
        ├── run-dual-runtime-suite.cjs   # Node + Electron 全量双运行时回归套件
        └── build-release-candidate.cjs  # Windows 安装包 + AGPL 源码包构建脚本
```

---

## 3. 里程碑与当前待办交接

### 关于页双日志与服务器版本检查（2026-12-31）

- `src/lib/app-changelog.js` 从程序根目录读取当前版本日志。两份桌面打包清单与 Dockerfile 均须包含 `CHANGELOG.md`。桌面新版卡片和弹窗共用更新器状态。
- `src/lib/server-update-check.js` 仅由服务器管理员手动发起，只读查询正式版元数据。同步追踪器排除该 POST，避免触发同步或推进修订。测试通过 `app.locals.updateCheckRequest` 注入离线响应，严禁把请求地址交给浏览器配置。
- 回归入口为 `tools/phase2/test-release-notes.js`、`tools/phase2/test-original-ui.js`、`tools/phase5/test-server-remote-access.js` 及已加入双运行时套件的 `tools/phase5/test-app-changelog-and-server-update.js`。部署页 CSP 的皮肤脚本摘要须与内联内容同步，保留零连接约束。
- 服务器常规变更由 IT 在部署页生成 Compose 或 systemd 升级及回滚命令。真实 GitHub 访问、Linux 变更演练与 Windows 安装升级须另行验收。
- 本轮 Node 24.19.0 与 Electron 43.10.1 双运行时合成回归通过 66/66，套件未检测到外联。独立服务器访问测试首次发现基线部署页 CSP 摘要失配，按实际皮肤脚本重算后原断言通过。390px 隔离渲染使用合成响应，三套皮肤均无横向溢出；初次测量将滚动条计入正文宽度，复测按实际可用宽度核对。以上均为自动验证。

### Windows 软件内更新与发布（2026-12-30 基线）

- `electron/windows-updater.cjs` 管理状态和文件。所有登录角色从「关于」手动查询 GitHub 正式版，另行点击下载。默认离线，后台不自动检查，Windows 上游自动更新保持禁用。仅主窗口同源主帧可读状态，仅关于页可操作。跨页胶囊返回 `/about.html#update`，浏览器显示服务端版本和升级指引。
- `server.js` 回复备份、恢复和同步忙碌查询，超时或忙碌时保留安装包。安装包未代码签名，下载与启动前均校验 SHA-256，仅确认完整性。启动失败保留案卷运行。
- `tools/windows/test-windows-updater.js` 与 `tools/phase2/test-release-notes.js` 已加入双运行时套件。另跑 `tools/phase2/test-original-ui.js` 覆盖三角色、跨页状态和服务器降级。动态发布入口和人工门禁见[发布手册](WINDOWS-RELEASING.md)。
- 待实机验证 GitHub 实际资产与重定向、三套皮肤、安装向导、覆盖升级、旧数据及进程退出。`InstallGuard.cs` 已升级为严格 SemVer 解析以兼容 `-alpha.N`、`-beta.N`、`-rc.N` 预发布后缀并通过 `test-install-guard.ps1` 回归；正式工作流尚未经真实发布验证。

### 案件档案与裁判结果（工作树，未提交）

- 本地迁移 `001`–`012` 仍保留 `user_version = 32`。`012_case_disposition_items.sql` 仅新增空表和索引，旧案不从摘要推断逐项结果。案件接口按 `judgment_items`、`mediation_items`、`ruling_items` 分别替换，省略保留，空数组清空。每类最多 100 项，每项最多 1000 码点。关键词检索包含诉请和三类结果，遵循案件可见范围。四类逐项文本同时写满时可能超过 1 MiB，仅多人版建案及单案编辑的 JSON 上限为 2 MiB。
- 新建与编辑共用 `bindIntakeTabs`、`bindCaseClaims`。详情页保留状态、下一 DDL、分区导航、归属时间调整和关联案件，财务摘要按原币逐笔列示。程序阶段由 `case-stage-timeline.js` 只读派生，参考提示不参与法定 DDL 计算。
- 回归入口包括 `tools/phase2/test-case-stage-timeline.js`、`tools/phase2/test-original-ui.js`、`tools/phase5/test-case-profile-layout.js` 和下节的金额专项。待实机核对升级、备份恢复及同步。

### 分项诉讼请求、多笔标的和统计归属时间（工作树）

- 本地迁移 `010` 保持 `user_version = 32`，存量非空标的按原币回填为首笔。案件接口的 `claims` 与 `claim_items` 按数组整体替换，省略则保留，旧接口显式提交 `claim_amount` 仍会改为单笔或清空。
- 本地迁移 `011_case_finance_multi_currency.sql` 将裁判或调解、回款或赔付、风险敞口的非空旧值按原币回填至 `case_amount_items`，保留零元。接口按类替换 `award_items`、`settled_items`、`exposure_items`，数组优先，旧标量只读写主币种合计。显式写旧标量会替换该类全部明细，空值清空。只改主币种时，原本仅含旧主币种的明细跟随变更，独立外币和混合明细保留原币。统计、离线 HTML、XLSX 和兼容 CSV 共用原币分组。
- 案件的 `claim_amount_fen` 仅代表主币种合计。统计标的使用 `claim_by_currency`，含多个币种的汇总不提供混合标量。手动归属字段为 `attributed_at`，清空恢复默认口径。
- 双运行时套件已纳入 `tools/phase5/test-claims-multi-amount-attribution.js`。另跑 `tools/phase5/test-multi-currency.js`、`tools/phase2/test-original-ui.js` 及 `tools/test-bidirectional-sync.js`。安装和覆盖升级待另行验收。

### 会话与登录策略（工作树，未提交）
- 会话有效期为 24 小时，认证请求每隔至少 1 小时可续期。升级前签发的会话同样受最后续期时间限制。管理员通过 `GET/PATCH /api/users/session-policy` 管理 `settings.auth_single_session`，默认关闭，无新增迁移。开启后从下次成功登录起替换同账号旧会话，事务提交后断开旧连接。
- 回归入口为 `tools/phase1/test-identity-service.js`、`tools/phase1/test-identity-http.js`、`tools/phase1/test-auth-revocation-streams.js`、`tools/test-auth-security.js` 和 `tools/phase2/test-original-ui.js`。升级验收时用两个独立客户端核对互斥开关及旧会话失效，检查今日页「近期 DDL」标题旁无空计数。

### 个人昵称与工作台界面（工作树，未提交）
- 三种角色均可通过用户中心或账号管理修改本人昵称。`PATCH /api/auth/profile` 校验账号版本并记录审计，保留现有会话。只读角色仍无法修改案件、共享设置及其他账号。
- 顶栏使用内联铃铛图标。今日页统一「近期待办」「DDL 覆盖」，统计总览与离线报告共用窄屏筛选布局，高危分项合并至风险敞口卡底部。
- 回归入口为 `tools/phase1/test-identity-http.js`、`tools/phase2/test-original-ui.js`、`tools/phase5/test-multi-currency.js`。实机验收时核对改名后继续操作、手机筛选展开及多币种折算展示。

### 局域网共享（2026-12-31，ad44 未提交）

- 基于同一 `0004ba3` 工作树继续开发，保留上一轮双日志、管理员只读版本检查与部署升级指引。版本仍为 `1.1.0`，未新增依赖或迁移。
- `server.js` 保留原监听器。`src/lib/lan-share.js` 负责独立监听、网卡识别、来源校验、持久化与停机。`src/routes/lan-share.js` 执行管理员校验和审计。用户中心仅在管理员登录后加载操作面板，保存时通过 If-Match 校验已读配置。同步追踪忽略共享配置请求。
- 运行 `node tools/phase5/test-lan-share.js` 和双运行时套件，另跑原界面、远程访问、双向同步与桌面回归。专项测试使用一次性合成数据库，短时绑定测试端口，仅从本机回环发请求。Windows 可同时绑定回环和通配地址的相同端口，首次以回环占位未产生预期冲突，现明确拒绝主端口，并使用通配监听器验证 EADDRINUSE。
- 本轮 11 项指定门禁通过，Node 24.19.0 与 Electron 43.10.1 共 68/68，未检测到外联。独立双向同步 9 个场景通过。无头 Edge 在 390px 和 1440px 验证三套皮肤，模拟剪贴板验证复制内容，另用真实临时服务验证点击启停、刷新和端口释放。
- 启动补测首次遇到 Node fetch 拒绝系统随机端口（bad port）。重新分配后，预览、远程、测试、正常桌面和配置损坏五种启动场景均通过。实机待验收项包括同事设备经真实 WiFi 登录、Windows 防火墙策略、休眠唤醒与安装版重启。不得为测试自动放行防火墙或操作真实案件库。

### 可选服务器部署与手机访问（工作树，未提交）
- 所有登录角色可从用户中心或关于进入 `/deploy.html`。`public/js/deploy-config.js` 的 `deployment(input)` 默认生成 IT 交付清单，传入 `workflow: 'ai'` 生成临时权限申请单、代部署指令与共同验收项。`markdown(plan)` 按所选方式打包。两种方式共用参数校验与六项审核，页面保持 `connect-src 'none'`，不调用 AI 或业务 API。
- 调整部署指引时运行 `tools/phase2/test-original-ui.js` 与 `tools/phase5/test-server-remote-access.js`。检查两种方式间的参数保留、无效输入禁用下载、两份独立文档与整包的一致性。个人试用不配置反代，不按生产 HTTPS 验收。
- [Ubuntu / Docker 部署指南](SERVER-DEPLOYMENT.md)涵盖 `tools/init-admin.js` 首次建号、`ANJIAN_PUBLIC_ORIGIN` 来源校验、HTTPS 反代与受限 HTTP 试用。Windows 桌面端隔离服务端变量，主服务仅监听本机，另可按管理员配置开启局域网共享。未新增数据库迁移。
- 新增独立检查 `node tools/phase5/test-server-remote-access.js`，在回环连接上模拟外部 Host、Origin 与代理头。原 56 项双运行时套件单独运行。真实 Linux 容器、域名证书和手机触控仍须部署后验收。

### 已完成并提交至 `a51ca74`
- 企业版底座：多账号身份与行级数据范围权限、企业归属与诉讼量化指标、律师费与其他案件费用、时间线 CRUD、统计总览及离线导出、备份恢复。
- 轻量化瘦身：彻底移除内置 DSH 运行时与 66 个专用文件/测试（零残留）。
- 路线 A 诉讼可视化迁移：纯 Node `src/lib/provenance/`（含变异守卫）+ `008_fact_chronology.sql` + V8 案件看板全链路 + 脱敏/含原文离线 HTML 导出。
- 图标与桌面体验：原创竖式 A4 封闭双叠案卷袋图标（黑底白线）、7 帧多分辨率 `build/icon.ico`、修复桌面图标显示与 `InstallGuard` 兼容问题、移除 Windows 菜单栏、5 项 UI 精修、统计总览标题精简、开源联合归属声明。
- 约束与交接文档：`AGENTS.md`、`docs/PRD.md`、`docs/HANDOFF.md`（本轮新建，待合入提交）。

### 已完成并提交至 `13ebfd5`
- 全站视觉与「统计总览」极简炭黑高定风格统一：炭黑主按钮、纯白发丝卡片头、圆角跑道条、日历全圆点发丝标签与今日数字胶囊、案件页头「下一 DDL」重构、账号管理 4 列等高网格与用户中心对齐修复；
- 企业法务建案与程序事件体验升级：居中建案弹窗（首屏聚焦案名，现与编辑共用五组目录）、默认民事且「类型 → 程序 → 阶段」联动过滤、记程序事件按案类过滤（民事默认仅展示民事及通用，展开按民事 → 行政 → 刑事分组）；
- 术语统一与信息降噪：全站「死线 → DDL」「致命 → 紧急」「企业法务分工 → 人员分工」「代理律所合作 / 代理律所 → 承办律所」「企业法务负责人 → 负责人」，删除无意义说明文案；
- 独立「关于」页（`/about.html`，位于顶栏「用户中心」旁，含作者六朝声、开源地址 `https://github.com/bluntvoice/anjuan`、fork 来源与完整开源贡献声明）；
- 案件看板双轨融合（支持叠加程序事件与 DDL 及离线导出）已落地；按企业法务现阶段定位，在案件详情页默认隐藏「事实记录 / 案件看板」入口（底层代码与 `008` 迁移保留）。

### 本轮新增（多币种与细节精修）
- **「期限跑道」改名「近期 DDL」**，同时在前端隐藏「审批或合同编号」录入与展示（保留数据库列与 CSV 安全导出兼容）；
- **多币种全链路支持（方案 A + 口径 1）**：
  - 新增本地迁移 `009_multi_currency.sql`（存量数据无损回填 `CNY`，保持 `user_version = 32`），为 `cases`、`case_expenses`、`fee_items` 均增加 `currency` 约束字段；
  - 支持 12 种常用币种并按常用顺序排列：`CNY`、`USD`、`EUR`、`JPY`、`HKD`、`GBP`、`SGD`、`AUD`、`CHF`、`KRW`、`THB`、`VND`；
  - 新建/编辑案件采用紧凑「币种前缀 + 标的额」组合输入，裁判/调解额、已回款/赔付、风险敞口自动同步案件主币种标签；
  - 律师费与诉讼费/保全费等其他案件费用默认继承案件主币种，同时支持逐笔覆盖为其他币种，合计区按原币分币种展示；
  - **统计总览与离线导出全面适配多币种**：新增币种筛选器与「币种分布」点击联动胶囊；默认关闭联网时按原币分币种汇总（人民币优先，绝不跨币种相加）；
  - **统计总览导出 Excel（工作树变更）**：工具栏调用 `GET /api/case-overview/export.xlsx`，按权限与筛选生成「案件台账」「汇总统计」。台账保留原币与逐项诉请，汇总仅读取本地汇率快照。`export.csv` 保留兼容。专项回归 `tools/phase5/test-overview-xlsx.js` 已纳入双运行时套件。
  - **可选官方汇率联网换算（默认关闭）**：管理员可在「用户中心」开启，开启后每日首次打开统计总览或手动点击「刷新汇率」时，自动向中国人民银行授权中国外汇交易中心（10 种外币中间价）与中国银行外汇牌价（越南盾折算价）只读拉取并本地缓存；以 `BigInt` 有理数精确折合人民币汇总展示顶部 KPI 与图表，下方案件台账保留原币，底部 `口径说明` 动态更新汇率日期与来源，离线 HTML 导出内嵌快照零外联。

### 下一阶段待规划
- 独立瘦身轮：清理已在服务端 `403` 关停的 12 个旧个人律师前端文件（`fees/contacts/stats/share-repairs/phase2` HTML 及对应 JS，约 3,840 行）；
- 案件看板导出可编辑 Word（`.docx`）大事记与 Excel（`.xlsx`）事实母表；
- 统计总览导出可编辑 PPTX 汇报稿；
- 法律关系与母子案 SVG 图谱；
- 按需轻量外部 LLM 草稿抽取（强制经 `src/lib/provenance/` 校验入待审区）；
- 验收完毕后清理过时的 `docs/agent-gates.md` 与根目录 `企业法务版进度简报.md`，升级版本号并推送至 `origin`。

---

## 4. 常用命令速查

```powershell
# 进入仓库
Set-Location D:\CodexData\AnJuan

# 核心验收门禁（修改代码后必跑）
node tools/phase5/check-release-readiness.js
node tools/phase2/test-original-ui.js
node tools/test-provenance.js
node tools/phase5/test-fact-chronology.js
node tools/phase5/run-dual-runtime-suite.cjs

# 构建新的 Windows x64 安装包与对应 AGPL 源码包（须在工作树干净的 HEAD 上运行）
node tools/phase5/build-release-candidate.cjs --out D:\CodexData\AnJuan-delivery\enterprise-p0-p1\candidate-<commit>

# 静默覆盖升级本机（先关闭运行中的 anjuan.exe）
Start-Process -FilePath "<setup.exe>" -ArgumentList "/S", "/D=D:\工具\anjuan" -Wait
```

---

## 5. 开源联合归属速查（用于关于页与对外文档保持一致）

- **作者**：六朝声
- **案卷开源地址**：`https://github.com/bluntvoice/anjuan`（`AGPL-3.0-only`）
- **Fork 来源**：案齐 ANQI · `https://github.com/zj-ai-lab/anqi` · 原作者：方律师（`https://me.fdonglawyer.asia/`）· `AGPL-3.0-only`
- **关键依赖与借鉴贡献**：
  - 新诉讼可视化 v3.1.0 · `https://github.com/MiaoQichuan/new-litigation-visualization` · 作者：缪奇川律师（Copyright © 2026）· `AGPL-3.0-only`
  - Basecoat CSS v1.5.2 · `https://github.com/hunvreus/basecoat` · `MIT`
  - 霞鹜新晰黑＋ · `https://github.com/lxgw/LxgwNeoXiHei` · `IPA 字体许可 1.0`
  - Noto Sans / Serif CJK SC · `https://github.com/notofonts/noto-cjk` · `SIL OFL 1.1`
  - Node.js / Express / better-sqlite3 / Electron / unpdf 等开源生态
