# 参与案卷（AnJuan）

感谢关注 **案卷（AnJuan）**。本项目由六朝声维护，基于 [案齐 ANQI](https://github.com/zj-ai-lab/anqi)（GNU AGPL-3.0-only）fork 并面向企业法务团队持续重构演进。欢迎个人与企业免费下载、内部部署、Fork、修改与二次开发；在遵循 GNU AGPL-3.0-only 许可条款的前提下，同样欢迎探索商业使用与商业化落地。

## 维护政策与 Pull Request 说明

案卷直接服务于企业法务团队的真实案件台账、法定程序期限、多币种金额核算与权限隔离，业务逻辑紧密关联办案与管理口径。出于质量一致性与维护精力考虑，主仓目前由维护者统一评审与合入代码，暂不常规接收外部 Pull Request（自动关闭规则见仓库工作流配置）。

这只是主仓的维护协作方式，**不构成对开源许可证权利的任何限制**——GNU AGPL-3.0-only 赋予的 Fork、修改、运行与分发权利完全不受影响。如果你希望按本团队习惯深度定制，推荐直接 Fork 并在自己的仓库持续演进；如果发现了通用缺陷或改进方向，欢迎通过 Issue 反馈。

## 你可以怎么参与

- **报告缺陷** → 在 [GitHub Issues](https://github.com/bluntvoice/anjuan/issues) 提交 Bug report，附上最小可复现步骤与脱敏后的错误信息。
- **反馈需求与建议** → 在 [GitHub Issues](https://github.com/bluntvoice/anjuan/issues) 提交 Feature request，说明业务场景、当前痛点与期望结果。
- **法定 DDL / 期限规则勘误** → 使用「期限规则勘误」Issue 模板，提供公开权威法源条款与完全虚构的示例日期，维护者会优先复核。
- **报告安全漏洞** → 请按 [SECURITY.md](SECURITY.md) 使用 GitHub 私密漏洞报告，不要在公开 Issue 中披露。
- **自由定制与二次开发** → Fork 本仓库按需开发。

被采纳的建议或重要缺陷线索，可按意愿记录在 [ACKNOWLEDGEMENTS.md](ACKNOWLEDGEMENTS.md) 中致谢。

## 缺陷报告标准

一份有效报告应尽量包括：

1. 案卷版本（如 `v1.1.0`）、运行方式（Windows 桌面版、Docker / Linux 服务器、Node.js 源码等）与操作系统/浏览器环境；
2. 最小复现步骤；
3. 期望行为与实际行为；
4. 已脱敏的错误信息或最小日志片段；
5. 是否能在全新测试数据库中复现。

不要上传真实数据库、`.env`、案件夹附件、完整日志、浏览器存储、会话 cookie、同步令牌、API key、内网地址或未经脱敏的截图。

### 期限和法律规则问题

期限问题具有高风险。公开报告只能使用虚构事实，并应注明：

- 法域与程序类型；
- 触发事件和虚构日期；
- 计日方式、送达方式和顺延条件；
- 可公开核验的现行权威法源链接及具体条文。

Issue 中的结论不会自动进入规则库。`rules/deadline_rules.json` 的核准状态只能由维护者完成法律复核后变更；任何自动化工具或社区意见都不能代替该核准。

## 隐私与脱敏

禁止提交真实当事人或案件事实，包括但不限于：

- 姓名、企业名称、证件号、电话、地址、案号、账户和合同编号；
- 真实证据、文书、庭审安排、涉案金额台账、收费记录和聊天记录；
- 能通过组合信息重新识别个人、企业或案件的细节。

示例统一使用张三、李四、示例甲公司、`110101...`、`13800138000`、示例路 1 号等明显虚构数据。即使 Issue 随后删除，内容也可能已被缓存、通知或索引。

## 本地开发约束

如果你在自己的 Fork 中开发，建议先阅读：

- [docs/PRD.md](docs/PRD.md)：产品范围、术语规范与默认离线边界；
- [docs/SERVER-DEPLOYMENT.md](docs/SERVER-DEPLOYMENT.md)：服务器自托管部署与安全配置；
- [docs/WINDOWS-RELEASING.md](docs/WINDOWS-RELEASING.md)：Windows x64 桌面端构建、门禁与实机验收清单；
- [docs/DESIGN-TOKENS.md](docs/DESIGN-TOKENS.md)：前端三套皮肤共骨架设计约束；
- [AGENTS.md](AGENTS.md)：仓库架构、迁移、权限与前端开发红线。

基本安装与常用检查命令（Node.js 22 LTS）：

```sh
npm ci --ignore-scripts
node tools/phase5/check-release-readiness.js
node tools/phase2/test-original-ui.js
node tools/test-provenance.js
node tools/phase5/test-fact-chronology.js
node tools/test-pack-manifest.js
node tools/test-electron-backend-env.js
```

前端修改应在「专业（`pro`）」「纸感（`paper`）」「深色（`jade`）」三套皮肤以及桌面宽屏与 `390px` 手机窄屏下人工检查。期限引擎修改必须使用确定性测试，不得引入非确定性推算。

## 行为要求

请就事论事、尊重他人，并默认公开讨论会被长期保存。维护者可以关闭包含敏感信息、重复内容、骚扰或与项目无关的 Issue。
