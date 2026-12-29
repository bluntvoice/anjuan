<!-- IMPORTANT：案卷主仓目前不常规接收外部 Pull Request。请把已脱敏的问题或建议提交为 Issue，或在自己的 Fork 中继续维护改动；不要在 PR 上传真实案件资料。详见 CONTRIBUTING.md。 -->

> 谢谢你愿意为案卷花时间。主仓目前由维护者统一维护，外部 PR 会按维护政策关闭而不进入评审。这个做法不是许可证限制；AGPL-3.0-only 赋予的 Fork、修改、运行和分发权利不受影响。

以下清单仅供维护者的内部 PR 使用。

## 说明

- 关联 Issue：
- 改动目的：
- 用户可观察行为：

## 维护者检查

- [ ] 改动行为已同步 `README.md` / `docs/PRD.md` / `docs/HANDOFF.md`
- [ ] 数据模型变更已按序新增 `src/local-migrations/` 迁移且未改动历史迁移
- [ ] UI 体系变更已同步 `docs/DESIGN-TOKENS.md`
- [ ] 部署或公开发行方式变更已同步 `docs/SERVER-DEPLOYMENT.md` / `docs/WINDOWS-RELEASING.md`
- [ ] 未提交真实当事人信息、数据库、案件夹、日志、凭据或私有基础设施坐标
- [ ] 未擅自改变 `rules/deadline_rules.json` 的 review 状态
- [ ] 发布门禁与双运行时回归全绿（`check-release-readiness.js` / `run-dual-runtime-suite.cjs`）
- [ ] 前端变更已目测三种皮肤（专业 / 纸感 / 深色）与 390px 窄屏
- [ ] migration 已用带存量数据的 fixture 验证升级与回滚边界
