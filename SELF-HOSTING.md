# 服务器自托管部署导航

> 本文档已精简为导航页。案卷（AnJuan）现行服务器自托管、企业 IT 交付、AI 助手最小权限代部署及手机浏览器远程访问的完整操作步骤，请统一参阅现行手册：
>
> - **[服务器部署与手机端访问手册（docs/SERVER-DEPLOYMENT.md）](docs/SERVER-DEPLOYMENT.md)**
> - **[项目首页与快速开始（README.md）](README.md)**
> - **[安全政策与部署安全清单（SECURITY.md）](SECURITY.md)**
> - **[Windows 桌面端构建与发布手册（docs/WINDOWS-RELEASING.md）](docs/WINDOWS-RELEASING.md)**

## 关键部署提示

- **请勿使用上游旧镜像或旧单管理员配置**：案卷围绕企业法务多账号权限隔离、分子公司/部门数据范围、双模式部署与双向快照同步做了持续演进，请使用本仓库（`bluntvoice/anjuan`）源码与 `Dockerfile` 构建运行。
- **零黑盒脚本**：登录软件后可在「用户中心 → 部署至服务器」或「关于 → 部署至服务器」按需生成面向公司 IT 的交付包或面向 AI 助手的标准化代部署指令。
- **数据安全**：切勿用真实案件数据测试尚未验证的部署；正式上线前请先阅读 [SECURITY.md](SECURITY.md) 并完成备份与恢复演练。
