# 案卷（anjuan）Windows 本地多人版构建、演练与发布准备手册

> 本文档专用于 **案卷（anjuan）Windows x64 本地多人版**（当前版本：`1.1.0`，基于案齐 `v2.12.6` 固定基线独立演进）。上游案齐的 macOS / Docker / Android 发行流程见 [RELEASING.md](RELEASING.md)，本手册不改动上游发行线。

## 1. 产品元数据与构建边界

| 项目 | 当前值 | 说明 |
|---|---|---|
| 产品名称 | `案卷` | 见 [build/windows.json](../build/windows.json) |
| Windows `appId` | `local.anjuan.windows` | 独立于上游 macOS `asia.fdonglawyer.anjian` |
| 可执行文件名 | `anjuan.exe` | 安装包：`anjuan-1.1.0-x64-setup.exe` |
| 版本号 | `1.1.0` | 以根 [package.json](../package.json) 与 [package-lock.json](../package-lock.json) 为唯一事实源 |
| 安装策略 | 当前用户级 NSIS（`perMachine: false`、`allowElevation: false`） | 默认不提权、安装后不自动拉起、卸载保留用户数据（`deleteAppDataOnUninstall: false`） |
| 自动更新 | Windows 禁用上游自动更新（`build/windows.json` 中 `publish: null`；`electron/main.js` 仅在 `darwin` 挂载 `updater.js`） | 不联系上游 `zj-ai-lab/anqi` |
| 代码签名 | **未签名（`signExecutable: false`）** | SHA-256 仅证明文件完整性，不构成 Authenticode 发布者签名 |
| 开源许可证 | `AGPL-3.0-only` | 安装包与源码归档均须随附 `LICENSE`、`LICENSES/*`、`ACKNOWLEDGEMENTS.md` |

### 锁定依赖基线（Phase 5 同步更新）

历史基线注：早期 Phase 5 曾基于上游 `2.12.6`（`user_version = 32`）与本地迁移 `001`–`005` 完成下述上游依赖与同大版本安全补丁锁定；当前已演进至 `1.1.0`，仍保持上游数据库 `user_version = 32`，本地迁移已扩展至 `001`–`012`：

- `express`: `5.3.0`（同步上游 PR #56）
- `minimatch`（dev）: `11.0.23`（同步上游 PR #58 及后续补丁）
- `qs` / `follow-redirects` / `undici`：传递安全补丁同步
- `better-sqlite3`: `13.2.0`（N-API 预编译 `prebuilds/win32-x64.node`，内置 SQLite `3.54.1`）
- `electron`: `43.10.1`（同 `43.x` 大版本补丁，同步 `package.json.allowScripts`、`electron/preview-mode.cjs`、`electron/preview-backend.cjs`）
- `electron-builder`: `26.18.1`、`electron-updater`: `6.8.12`、`@electron/rebuild`: `4.2.1`
- `unpdf`: `1.8.1`、`@wecom/aibot-node-sdk`: `1.0.7`（保持不变）

## 2. 本地环境准备与安装命令

Windows x64 机器无需预先安装 Visual Studio C++ Build Tools：`better-sqlite3@13.2.0` 已随 npm 包提供 N-API 预编译 `prebuilds/win32-x64.node`，在 Node 24 与 Electron `43.10.1` 中共享同一 ABI。

```powershell
# 1. 按锁文件安装依赖（跳过不必要的 node-gyp 重编译）
npm ci --ignore-scripts

# 2. 安装与 package-lock.json 精确匹配的 Electron 43.10.1 运行时
node node_modules/electron/install.js
```

## 3. 发布前自动门禁

### 3.1 合规与配置一致性检查

```powershell
node tools/phase5/check-release-readiness.js
```

核验项包括：
- `package.json`、`package-lock.json`、已装依赖、`allowScripts` 与 `preview-mode.cjs` 锁定版本完全一致；
- `build/windows.json` 保持用户级 NSIS、保留数据目录、`publish: null`、排除敏感文件（`.env*`、`*.db`、`*.key`、`approval.json`、`preview-seal.json`、`src/agent/runtime`）；
- `LICENSE`、`LICENSES/*`、`ACKNOWLEDGEMENTS.md` 齐备；
- 新增 Windows 发布演练 workflow（`.github/workflows/anjuan-windows-release-dryrun.yml`）权限仅限 `contents: read`、无 `pull_request_target`、无正式发布步骤、不指向 `zj-ai-lab/anqi`；
- Git 追踪文件不含任何 `.env` 实文件、数据库、私钥或运行态临时文件。

### 3.2 Node 与 Electron 双运行时回归

须同时在宿主机 Node 与 `ELECTRON_RUN_AS_NODE=1` 的锁定 `electron.exe` 下，使用实体临时目录与零外网探针（`R2_NETWORK_RESULTS`）运行全量 Phase 1–5 回归套件（含 `tools/phase5/test-e2e-integration.js` 全流程端到端集成）以及 `tools/windows/test-install-guard.ps1`。

阶段时间线、迁移与诉请及裁判结果接口随 `node tools/phase5/run-dual-runtime-suite.cjs` 回归。另跑 `node tools/phase2/test-original-ui.js`，并通过外置 `PLAYWRIGHT_PATH` 运行 `node tools/phase5/test-case-profile-layout.js` 核对 Edge 宽窄屏和皮肤对比度。

## 4. 构建候选安装包与对应 AGPL-3.0 源码包

候选包与源码包必须输出到**源码工作树之外的新建绝对路径**，禁止写入仓库目录内：

```powershell
# 干净 HEAD 提交构建（CI 默认模式，工作树有未提交改动时会拒绝）
node tools/phase5/build-release-candidate.cjs --out D:\CodexData\AnJuan-delivery\phase5\candidate-run1

# 仅限提交前的本地预演（清单中会明确标记 sourceMode=worktree-precommit）
node tools/phase5/build-release-candidate.cjs --out D:\CodexData\AnJuan-delivery\phase5\candidate-precommit --allow-worktree
```

产出目录 `<out>\candidate\` 包含 6 份互链文件：

1. `anjuan-1.1.0-x64-setup.exe` — Windows x64 NSIS 用户级安装程序
2. `anjuan-1.1.0-x64-setup.exe.sha256` — 安装包 SHA-256 校验文件
3. `anjuan-1.1.0-src.zip` — 同一提交/源码状态对应的 AGPL-3.0 源码归档（不含 `.git` 与 `node_modules`）
4. `anjuan-1.1.0-src.zip.sha256` — 源码归档 SHA-256 校验文件
5. `build-manifest.json` — `tools/windows/build.cjs` 生成的逐文件构建与安装清单摘要
6. `release-candidate-manifest.json` — 候选包、源码包、许可证文件、锁文件与安装清单的双向 SHA-256 索引

校验命令示例：

```powershell
Get-FileHash -Algorithm SHA256 anjuan-1.1.0-x64-setup.exe, anjuan-1.1.0-src.zip
Get-Content anjuan-1.1.0-x64-setup.exe.sha256, anjuan-1.1.0-src.zip.sha256
```

## 5. GitHub Actions 发布演练

使用独立工作流 [anjuan-windows-release-dryrun.yml](../.github/workflows/anjuan-windows-release-dryrun.yml)：

```powershell
gh workflow run anjuan-windows-release-dryrun.yml --ref feat/phase5-release-prep -f dry_run=true
```

- 仅允许 `dry_run=true`，只上传 Actions artifact（保留 14 天）；
- **不会**创建 GitHub Release、**不会**推送 Tag、**不会**触碰 `main` 或上游 `zj-ai-lab/anqi`。

### 5.1 独立正式发布流程

仅在完成下方实机验收、确认可编辑的 README、CHANGELOG 与发布说明，并分别获准推送默认分支、创建标签及公开对应层级后，才可在默认分支手动运行 [AnJuan Windows Release](../.github/workflows/anjuan-windows-release.yml)。演练仍用原只读工作流。

1. 输入不带 `v` 且高于当前版本的 `version`。正式通道 `stable` 使用三段数字，`prerelease` 仅接受 `-alpha.N`、`-beta.N`、`-rc.N`。填写必需的 Markdown `release_notes`，说明未代码签名和已知限制。`confirm_real_release` 默认关闭。近 24 小时内已发布时，只有另获批准才可开启 `allow_release_within_24h`。
2. `InstallGuard.cs` 已按严格 SemVer 语义支持三段正式版与 `-alpha.N`、`-beta.N`、`-rc.N` 预发布后缀的登记、同版/升版放行、防降级与卸载校验；正式分发前仍须在隔离环境完成实机安装与覆盖升级验收。
3. 流水线检查标签及冷却期，调用 `node tools/phase5/prepare-release.cjs`。只读命令为 `--check-version` 和 `--validate-target <ver> --channel <stable|prerelease>`。写入命令 `--set-version <ver>` 同步包清单、锁文件根版本及本手册，`--prepend-changelog --version <ver> --notes-file <path> [--date YYYY-MM-DD]` 将亮点插至日志顶部。未指定日期使用 UTC 当日。
4. 运行器仅允许上述四个文件变动，先生成本地提交以满足干净 HEAD 构建要求。安装锁定依赖，运行就绪、界面、双运行时、InstallGuard 等检查，构建候选并核对提交、变更清单及两个哈希。通过后原子推送分支及附注标签，再创建 Release，上传安装包、源码包及各自的 `.sha256`。正式版标记 latest，测试版标记 Pre-release。
5. 推送和发布是两个独立操作。若推送成功但创建发布失败，先核对远端分支、标签、草稿与已上传资产，保留原始产物和哈希以供人工处理。不得移动标签或用同版本重建覆盖已有资产。

### 5.2 软件内更新的联网边界

Windows 保持默认离线零自动联网，禁用上游自动更新。所有登录角色仅在「关于」手动检查时只读访问 `api.github.com/repos/bluntvoice/anjuan/releases/latest`，用户点击「立即更新」才下载 SHA-256 文件和安装包。HTTPS 重定向最多五跳，仅限 `api.github.com`、`github.com`、`objects.githubusercontent.com`、`release-assets.githubusercontent.com`。校验文件和 GitHub 提供的可选 digest 必须一致。未代码签名，SHA-256 仅验证完整性，不能证明发布者身份。浏览器通过部署指引或 Releases 自行升级服务。

两份桌面打包清单必须包含根目录 `CHANGELOG.md`。核对当前版本段落与正式发布文案，运行 `node tools/phase5/test-app-changelog-and-server-update.js`。服务器管理员可另行点击「检查新版本」，只读查询 API，重定向仅允许 `api.github.com`。服务器不使用桌面下载或安装流程，由 IT 负责升级与回滚。

## 6. 人工实机验收清单（正式发布前必过）

以下项目不能由 CLI / 无头测试替代，须在目标 Windows 11 x64 普通用户账户下使用**虚构案件数据**完成人工确认：

- [ ] 断网进入「关于」，核对当前版本、日期和日志。手动检查发现新版时，核对弹窗与页面的新版正文一致，关闭弹窗后双日志仍可读。已是最新时只显示当前版本卡片。覆盖三套皮肤及 390px 窄屏。

- [ ] **全新安装**：运行 `anjuan-1.1.0-x64-setup.exe`，确认不弹 UAC 提权、安装完成后不自动拉起、安装目录与数据目录分离。
- [ ] **首次初始化与多账号切换**：冷启动应用，选独立数据目录并初始化首位管理员；新建编辑/只读账号，核对三角色首页、案件、日历、精简律师费/诉讼费、文件预览下载与只读拦截。
- [ ] **提醒与统一备份恢复**：配置提醒规则、确认通知中心展示与独立已读；管理员通过 GUI 执行统一备份并恢复至全新目录，切换数据目录重启后核对案件、费用、附件及旧会话清零。
- [ ] **本地迁移 010** 用含零元、未填和外币标的的旧库升级，核对非空金额按原币回填为单笔。复核逐项诉讼请求、多币种小计、归属日期调整与清空后的年度趋势及离线导出。
- [ ] **本地迁移 011** 用含零元、未填、外币裁判额、回款及敞口的合成旧库覆盖升级，核对主表原值不变、非空项按原币回填首笔、`user_version = 32`。验证三类明细新增、删除、重启保存、备份恢复与双端同步，核对分币种台账、汇率折合和 HTML、XLSX、CSV 导出。
- [ ] **本地迁移 012** 用已完成 011 的合成库覆盖升级，验证原案件、金额及结果摘要不变，三类逐项结果初始为空，`user_version = 32`。核对新建与编辑五组导航、草稿及冲突提示，逐项新增、删除、检索判决、调解与裁定，重启、备份恢复、双端同步后复核顺序和权限。检查日期筛选、排期开庭及参考审限，确认未新增或重算 DDL。
- [ ] **覆盖升级与卸载保护**：用新/同版安装器覆盖安装，核对数据目录与附件完好；运行中尝试卸载被 `InstallGuard` 拒绝；正常退出后卸载，确认数据目录保留且无残留 `anjuan.exe` / 后端进程。
- [ ] **断网验收**：断网条件下冷启动并完成登录、查改、附件读写、本地提醒与备份恢复。
- [ ] **手动更新**：三角色分别确认启动和切页不发起更新请求，手动检查仅提示更新的正式版。在专业、纸感、深色和系统暗色下检查长日志、下载进度、取消及跨页胶囊。验证哈希错误无法安装，备份、恢复、同步和后端无响应均阻止启动。二次确认后复验，向导启动失败不退出，成功后后端停止、应用关闭，手动重启核对旧数据。

## 7. 已知限制（首版发布说明须如实披露）

1. **未做代码签名**：当前安装包未附 Authenticode 证书，Windows SmartScreen 可能提示未知发布者；下载后须核对 `.sha256`。
2. **本机账号与局域网共享**：Windows 桌面主服务仅监听回环。共享默认关闭，管理员可在可信内网启用独立 HTTP 端口，同事以各自应用账号登录。禁止公网暴露。实机验收需确认默认无外部监听、保存开启后可从第二台设备登录、切换端口和关闭不影响桌面、重启尊重已保存设置，预览模式始终禁用。
3. **提醒边界**：应用完全退出或电脑关机期间无法准时提醒，仅在重新启动后补扫并标记延迟/逾期；暂未验收操作系统级 Toast 弹窗。
4. **备份密钥限制**：环境变量注入的密钥不支持随备份打包；跨机器或证书型密钥恢复未验收。
5. **待后续专项验收项**：中文 Windows 系统用户名路径全覆盖、真实磁盘耗尽/断电测试、正式代码签名与真实 GitHub 手动更新。
6. **正式发布关口**：未获明确批准前只保留候选产物；是否合并 `main`、打正式 Tag 或公开 GitHub Release 须单独确认。
