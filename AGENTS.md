# 案卷（AnJuan）项目协作规则

本文件适用于仓库根目录及全部子目录。执行任务时同时遵守用户机器上的全局 `AGENTS.md`；本文件只补充案卷（AnJuan）项目约束。

## 1. 产品与文档来源

- 修改功能前，先阅读 `docs/PRD.md`、`docs/HANDOFF.md` 与 `docs/WINDOWS-RELEASING.md`，不得把 PRD 中“本版本不包含”或“后续可评估”内容当作当前需求实现。
- 功能、术语、安装、迁移、开源署名或发布行为发生变化时，同步检查 `README.md`、`docs/PRD.md`、`docs/HANDOFF.md`、`docs/WINDOWS-RELEASING.md` 与 `ACKNOWLEDGEMENTS.md` 是否需要更新。
- 当前关键文档：
  - `docs/PRD.md`：界定产品范围与非目标，统一使用“DDL”“统计总览”“人员分工”“承办律所”。默认离线零外联，保留可选官方汇率、已配置的双向同步、手动触发的 Windows 软件更新及服务器管理员手动只读版本检查，不内置 DSH，不接入上游自动更新。
  - `docs/HANDOFF.md`：记录当前分支进度、待验收清单与跨会话交接边界。
  - `docs/WINDOWS-RELEASING.md`：规定 Windows x64 本地多人版构建、发布门禁、AGPL-3.0 对应源码归档与人工实机验收清单。
  - `ACKNOWLEDGEMENTS.md`：案卷采用 `AGPL-3.0-only`，作者六朝声，`bluntvoice/anjuan` fork 自 `zj-ai-lab/anqi`，案件看板与溯源护栏借鉴 `MiaoQichuan/new-litigation-visualization` v3.1.0。
- 修改或新增借鉴代码须保留原作者版权声明与 SPDX 头。

## 2. Git 与任务边界

- 开始前检查当前分支、`git status`、本地 `HEAD` 与 `origin` 对应分支（含 `origin/main`），同步只允许安全快进，存在未提交改动时先说明并保护改动。
- “同步到本地”不包含提交、推送、打 Tag 或创建 Release。
- “提交代码到 GitHub”仅表示检查范围、提交并推送当前分支，不得推断为创建 Tag、GitHub Release 或上传安装包。
- 禁止未经明确授权执行强制推送、硬重置、清理未跟踪文件或独立 worktree、覆盖用户改动。
- 严禁提交 `.env`、`*.db`、案件材料、私钥、未脱敏截图或运行态临时文件。

## 3. 架构、数据与前端红线

- 为保持兼容，严禁擅自更改历史内部标识 `anjian`（npm 包名、`ANJIAN_*`、`anjian.db`、`localStorage` 键）。
- 保持前端零构建、默认 100% 离线零外联。汇率查询默认关闭，仅限中国外汇交易中心 `www.chinamoney.com.cn` 与中国银行 `www.boc.cn` 两个官方源并本地缓存。双向同步须单独配置。不引入非必要依赖，不恢复内置 DSH（`src/agent/`、`@deepseek-ai/dsh-*`）。
- Windows 安装版允许所有登录角色在「关于」手动检查正式版，再主动下载。只读请求限 `bluntvoice/anjuan` 的 GitHub Releases 和受信资产重定向，启动、页面切换和后台不得自行发起检查或下载。更新状态留在主进程，预览和隔离测试禁用。未代码签名，SHA-256 仅校验完整性，启动安装前须二次确认、核对后端空闲并复验本地文件。
- 「关于」当前版本日志仅从随附的 `CHANGELOG.md` 读取。服务器仅允许管理员主动检查最新正式版，HTTPS GET 限 `api.github.com/repos/bluntvoice/anjuan/releases/latest`，重定向仍限 `api.github.com`。禁止后台检查、下载安装包、修改文件、触发同步或重启服务。部署指引保持 `connect-src 'none'`。
- 局域网共享默认关闭。桌面主服务固定回环随机端口，管理员在用户中心手动授权后才允许独立 IPv4 监听，关闭时立即释放端口。仅信任真实套接字的私有 IPv4 或回环来源，逐次核对本机 Host、端口及同源 Origin，封禁跨站请求、内部和初始化入口。HTTP 明文仅限可信内网，禁止自动改防火墙。预览、免鉴权和已配置远程源的实例禁止新开监听。独立配置 `lan-share-config.json` 不进入数据库、业务备份或同步快照，开关须审计且不得标记业务脏数据。
- 禁止修改上游迁移 `src/migrations/001..032`（`user_version = 32`）及已落地的 `src/local-migrations/001..008`（SHA-256 校验）。
- 表结构变更必须从 `src/local-migrations/009_*.sql` 起按序新增迁移，为已有数据提供无损默认值。
- 金额一律以整数分存储和计算（`INTEGER` / `BigInt`），严禁浮点运算或 `eval`。
- 法定 DDL 由确定性规则引擎计算，重算不得静默覆盖人工改期。
- 读写路由必须执行既有行级权限检查，写入须通过乐观锁校验。
- 事实来源入库前必须通过 `src/lib/provenance/` 的原文照录与防失真校验。
- 离线 HTML 导出须保持严格 CSP，转义内嵌 JSON 和 `<title>` 内容，默认脱敏（`include_source=0`）。
- 前端视觉以 `public/css/overview.css` 为基线，兼容专业、纸感、翡翠三套皮肤。
- 业务文本一律使用 `el()` / `textContent`，禁止用 `innerHTML` 拼接业务数据或使用 `.append(cond ? x : null)`。
- 新增业务页面须同步加入 `src/middleware/auth.js` 的 `businessPages` 白名单。

## 4. 版本与发布分层

- 版本号遵循 SemVer。测试 Release 仅使用 `-alpha.N`、`-beta.N`、`-rc.N`，标记为 GitHub Pre-release。正式版使用 `vMAJOR.MINOR.PATCH` Tag。
- 发布前确保 `package.json` 与 `package-lock.json` 版本一致，已装依赖、`allowScripts`、`electron/preview-mode.cjs` 与 `electron/preview-backend.cjs` 的版本约束与锁文件一致。
- 核对 `build/windows.json` 中的产品标识与产物命名，保持当前用户级 NSIS 安装、不提权、安装后不自动启动、卸载保留用户数据。
- 本地候选构建使用 `node tools/phase5/build-release-candidate.cjs --out <仓库外全新绝对路径>`，严禁将产物写入源码树。
- `anjuan-<version>-x64-setup.exe` 与 `anjuan-<version>-src.zip` 必须来自同一源码状态，各附 `.sha256`，随包保留许可证与署名文件。
- Windows 永久禁用上游自动更新，`build/windows.json` 保持 `publish: null`，`electron/main.js` 仅在 `darwin` 加载 `updater.js`。
- 图标以 `build/anjuan-icon.svg` 与 7 帧 `build/icon.ico` 为源，严禁在 `tools/windows/build.cjs` 设置 `config.nsis.uninstallerIcon`，否则会额外释放 `uninstallerIcon.ico`，导致 `InstallGuard` 以退出码 42 拒绝安装。
- 数据库迁移、备份恢复、鉴权与数据范围、NSIS 安装器及覆盖升级等高风险改动必须通过双运行时回归与真实安装、升级验证。
- 同一版本号只能对应一组确定的发布产物，发现问题须发布新版本，不得静默替换既有资产。

## 5. GitHub Actions 责任

- `.github/workflows/phase4-windows.yml`：在 Windows 下运行 Node 与 Electron 双运行时回归测试，不发布 Release。
- `.github/workflows/anjuan-windows-release.yml` 限默认分支手动触发，须先获得对应推送、标签和发布层级授权，确认实机验收与文案后才能设置 `confirm_real_release=true`。24 小时内再次发布须另行明确授权。
- `.github/workflows/anjuan-windows-release-dryrun.yml`：手动触发（强制 `dry_run=true`）或推送至 `feat/phase5-*` 时演练，仅授予 `contents: read`，只上传保留 14 天的 Actions Artifact，不得创建 Tag 或 Release、触碰 `main` 或上游 `zj-ai-lab/anqi`。
- `.github/workflows/release.yml`、`docker-release.yml`、`android.yml`、`close-external-prs.yml` 为上游工作流，保持隔离，不得混入 Windows 正式发版步骤。

## 6. 本地验证

- Windows 命令使用全局规则指定的 PowerShell 7.6.4+ 与 UTF-8。
- 依次执行 `npm ci --ignore-scripts` 和 `node node_modules/electron/install.js`，使用 `better-sqlite3` 随包提供的预编译二进制。
- 合并或打包前至少运行：
  - `node tools/phase5/check-release-readiness.js`
  - `node tools/phase2/test-original-ui.js`
  - `node tools/phase2/test-release-notes.js`
  - `node tools/phase5/test-app-changelog-and-server-update.js`
  - `node tools/phase5/test-server-remote-access.js`
  - `node tools/phase5/test-lan-share.js`
  - `node tools/test-bidirectional-sync.js`
  - `node tools/windows/test-windows-updater.js`
  - `node tools/test-provenance.js`
  - `node tools/phase5/test-fact-chronology.js`
  - `node tools/test-pack-manifest.js`
  - `node tools/test-electron-backend-env.js`
  - `node tools/phase5/run-dual-runtime-suite.cjs`
- 安装器、数据库迁移、备份恢复或桌面壳改动还须生成候选 NSIS 安装包，实机验证全新安装、覆盖升级、老数据保留与启动健康检查。
- 正式发布前须在 Windows 11 x64 普通用户账户下使用虚构案件完成发布手册中的人工验收，自动检查不得替代实机验收。
- 未执行的验证必须在交付说明中明确列出，不得把未验证结果描述为通过。

## 7. 发布确认

- 本地构建成功不等于授权发布。
- 提交、推送、合并 `main`、打 Tag、Pre-release、正式 Release 分别属于独立动作，只执行用户明确授权的范围。
- 公开发布前，先向用户提供可编辑的 README / CHANGELOG / Release Notes 更新稿，如实披露安装包未签名等已知限制，确认版本、发布层级和文案后再操作。
