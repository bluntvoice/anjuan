# 致谢与第三方材料

案卷由六朝声开发，源码见[案卷开源地址](https://github.com/bluntvoice/anjuan)。本项目 fork 自[方律师](https://me.fdonglawyer.asia/)的[案齐 ANQI](https://github.com/zj-ai-lab/anqi)，整体采用 GNU AGPL-3.0-only。以下清单用于说明主要直接依赖与项目素材来源；完整的传递依赖及其版本以 `package-lock.json` 和发行物内文件为准。

## 主要软件

| 项目 | 用途 | 许可证 |
|---|---|---|
| [Node.js](https://nodejs.org/) | 服务端 JavaScript 运行时 | MIT，另含第三方许可证 |
| [Express](https://expressjs.com/) | HTTP 路由与中间件 | MIT |
| [better-sqlite3](https://github.com/WiseLibs/better-sqlite3) | SQLite 绑定 | MIT |
| [Electron](https://www.electronjs.org/) | macOS 桌面壳 | MIT，另含 Chromium 等第三方许可证 |
| [electron-builder](https://www.electron.build/) | 桌面发行物构建 | MIT |
| [electron-updater](https://www.electron.build/auto-update.html) | 桌面版本检查 | MIT |
| [@electron/rebuild](https://github.com/electron/rebuild) | 原生模块 ABI 重建 | MIT |
| [MiaoQichuan/new-litigation-visualization v3.1.0](https://github.com/MiaoQichuan/new-litigation-visualization/tree/v3.1.0) | 案件看板交互、律师裁决、原文照录、删减风险提示与事实冲突判定。改编自 V2、V4、V8，2026-12-26 移植至 Node.js（`src/lib/provenance/`）。Copyright © 2026 缪奇川 | AGPL-3.0-only |
| [unpdf](https://github.com/unjs/unpdf) 1.8.1 | PDF 文字层抽取（纯 JavaScript，案件看板按全文导入） | MIT；文本解析使用 PDF.js 组件，详见包内许可证 |
| [@wecom/aibot-node-sdk](https://github.com/WecomTeam/aibot-node-sdk) 1.0.7 | 企业微信智能机器人长连接 | npm 包声明 MIT，上游未附许可证全文 |
| [Basecoat CSS](https://github.com/hunvreus/basecoat) 1.5.2 | 无构建静态前端基础 UI 组件层（预编译样式随 `public/css/vendor/` 离线分发） | MIT（含 Tailwind CSS v4 预编译层，许可证见 [`LICENSES/BASECOAT-MIT.txt`](LICENSES/BASECOAT-MIT.txt)） |

安装依赖时还会取得上述项目的传递依赖。它们不因案齐采用 AGPL-3.0-only 而改变各自许可证。

## 字体

[霞鹜新晰黑＋（LXGW Neo XiHei Plus）](https://github.com/lxgw/LxgwNeoXiHei) 由 LXGW 维护，采用 [IPA 字体许可 1.0](LICENSES/IPA_Font_License_Agreement_v1.0.txt)。

网页内置 Google Noto CJK 字体的简体中文切片：

- Noto Sans SC（思源黑体）
- Noto Serif SC（思源宋体）

上述 Noto 字体按 [SIL Open Font License 1.1](https://openfontlicense.org/) 授权。完整许可证见 [`LICENSES/OFL-1.1.txt`](LICENSES/OFL-1.1.txt)，字体文件、上游归属与保留名称见 [`LICENSES/FONTS.md`](LICENSES/FONTS.md)。

## 界面图标

诉讼请求和标的额的添加、删除按钮采用 [Lucide Icons](https://lucide.dev) 的内联 SVG（ISC License）。其中源自 Feather 的图标沿用 MIT License。完整版权和许可声明见 [LICENSES/LUCIDE.txt](LICENSES/LUCIDE.txt)。

## 项目图标

「案卷」当前使用的竖式双叠案卷袋极简几何图标为本项目原创矢量资产（[`build/anjuan-icon.svg`](build/anjuan-icon.svg)），与上游「案齐 ANQI」原项目图标（历史上位于 [`garden-gpt-image-2/image/anjian-icon-source-20260731.png`](garden-gpt-image-2/image/anjian-icon-source-20260731.png)）明确区分。

项目源代码许可证不当然授予上游或本项目名称与图标的商标权。派生项目可以在满足许可证与适用法律的前提下说明其来源，但不应使用容易让人误认为官方发行版的名称、图标或呈现方式。

## 法律文本

本项目的 AGPL 许可证文本来自 [Free Software Foundation](https://www.gnu.org/licenses/agpl-3.0.html)。许可证名称和项目名称属于其各自权利人。

## 补充与更正

2.9.0 的 macOS OCR 辅助程序只链接系统自带的 PDFKit 与 Vision 框架；PDF 文字层使用上表登记的 `unpdf@1.8.1`。该依赖的 MIT 文本见 [`LICENSES/UNPDF-MIT.txt`](LICENSES/UNPDF-MIT.txt)。

如果你发现第三方归属、许可证名称或随附文本有遗漏，请开一个不包含实质实现代码的 Issue，并指出具体文件、上游项目和可核验的许可证来源。安全问题请改用 [SECURITY.md](SECURITY.md) 中的私密渠道。
