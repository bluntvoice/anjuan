#!/usr/bin/env bash
# anjian 自检：syntax → 规则 JSON → migrations → 引擎单测 → API 冒烟
set -euo pipefail
cd "$(dirname "$0")/.."
# Codex/CI shells may export FORCE_COLOR globally.  Several smoke-test IDs are
# intentionally captured from `node -e`; ANSI wrappers would turn them into
# invalid URL segments and make a green suite fail for a terminal-only reason.
unset FORCE_COLOR
export NO_COLOR=1

echo "[1/76] node --check"
for f in server.js src/db.js src/lib/*.js src/lib/*.cjs src/lib/provenance/*.js tools/test-provenance.js tools/phase5/test-fact-chronology.js src/middleware/*.js src/routes/*.js public/js/*.js cli/case tools/seed-demo.js tools/seed-finance-qa.js tools/qa-finance-ui.js tools/hash-password.js tools/backup.cjs tools/test-engine.js tools/test-engine-criminal.js tools/test-holidays.js tools/test-engine-workdays.js tools/update-holidays.js tools/test-migration-025.js tools/test-engine-admin.js tools/test-case-types.js tools/test-criminal-http.js tools/test-criminal-roll-choice.js tools/verify-engine-e2e.js tools/test-changes-http.js tools/test-migration-024.js tools/test-migration-029.js tools/test-migration-030.js tools/test-reminder-plan.js tools/test-reminder-worker.js tools/test-quick-hearing-http.js tools/test-doc-intake.js tools/test-cn-datetime.js tools/test-rolled-from.js tools/gen-024-change-log.mjs tools/test-settlement.js tools/test-fee-accounting.js tools/test-settlement-view.js tools/test-settlement-transaction.js tools/test-settlement-http.js tools/test-share.js tools/test-migration-006.js tools/test-migration-007.js tools/test-migration-008.js tools/test-migration-009.js tools/test-migration-010.js tools/test-migration-011.js tools/test-migration-012.js tools/test-migration-013.js tools/test-migration-014.js tools/test-migration-015.js tools/test-migration-016.js tools/test-migration-017.js tools/test-migration-018.js tools/test-migration-019.js tools/test-migration-020.js tools/test-password-hash.js tools/test-startup-config.js tools/test-trust-proxy.js tools/test-auth-security.js tools/test-secure-files.js tools/test-files-http.js tools/test-error-handler.js tools/test-document-extractor.js tools/test-legalrag-bridge.js tools/test-legalrag-http.js tools/test-inbox-http.js tools/test-secret-box.js tools/test-pack-manifest.js tools/report-month-changes.js tools/test-elapsed.js tools/test-precondition.js tools/test-suggested.js tools/test-migration-027.js electron/main.js electron/backend-env.js electron/window-policy.js tools/test-electron-backend-env.js tools/test-window-policy.js build/adhoc-sign.cjs build/build-ocr-helper.mjs tools/smoke-quickbar-frontend.js tools/test-migration-031.js tools/test-case-match.js src/lib/im/*.js src/lib/reminder-channels/*.js src/routes/im.js tools/lib/wecom-mock-server.js tools/test-migration-032.js tools/test-im-settings-http.js tools/test-im-wecom-transport.js tools/test-im-hub.js tools/test-im-http.js tools/test-im-e2e-mock.js tools/test-reminder-channel-wecom.js tools/smoke-im-frontend.js tools/test-modal-contract.js; do
  node --check "$f"
done
# 原生 DOM 的 append()/prepend() 会把 null 转成字符串 "null" 塞进页面（api.js 的 el() 才会跳过）。
# 1.0.1 实测踩过：零已到期期限时统计页真的印出一个「null」。条件渲染一律用 if，别写 ? : null。
if grep -rnE '\.(append|prepend)\(.*\?.*:[[:space:]]*null[[:space:]]*\)' public/js/ ; then
  echo "  ❌ 上面这些地方会把 null 印成字符串——改成 if (cond) x.append(y)"
  exit 1
fi
echo "  ok"

echo "[2/76] rules JSON 合法性"
node -e "
const fs = require('fs');
for (const f of ['rules/event_types.json','rules/stage_templates.json','rules/deadline_rules.json','rules/deadline_rules_complaint.json','rules/deadline_rules_criminal.json','rules/deadline_rules_admin.json','rules/event_types_criminal.json','rules/event_types_admin.json','rules/law_texts.json','rules/law_texts_criminal.json','rules/stage_labels_criminal.json','rules/stage_templates_criminal.json','rules/stage_templates_admin.json','rules/holidays-2020.json','rules/holidays-2021.json','rules/holidays-2022.json','rules/holidays-2023.json','rules/holidays-2024.json','rules/holidays-2025.json','rules/holidays-2026.json']) {
  JSON.parse(fs.readFileSync(f, 'utf8'));
}
console.log('  ok');
"


TMPDIR_CHECK=$(mktemp -d)

echo "[3/76] 节假日通知解析与 updater 离线校验"
DB_PATH="$TMPDIR_CHECK/holidays.db" node tools/test-holidays.js

echo "[4/76] 工作日期限引擎与覆盖告警"
DB_PATH="$TMPDIR_CHECK/engine-workdays.db" node tools/test-engine-workdays.js


echo "[5/76] migration 干跑（临时库）"
DB_PATH="$TMPDIR_CHECK/check.db" node -e "import('./src/db.js').then(() => console.log('  ok'))"

echo "[6/76] migration 005 → 006 fixture + 原子性测试"
DB_PATH="$TMPDIR_CHECK/migration-006.db" node tools/test-migration-006.js

echo "[7/76] migration 006 → 007 fixture + 原子性测试"
DB_PATH="$TMPDIR_CHECK/migration-007.db" node tools/test-migration-007.js

echo "[8/76] migration 007 → 008 fixture + 原子性测试"
DB_PATH="$TMPDIR_CHECK/migration-008.db" node tools/test-migration-008.js

echo "[9/76] migration 008 → 009 文件桥 + 原子性测试"
DB_PATH="$TMPDIR_CHECK/migration-009.db" node tools/test-migration-009.js

echo "[10/76] migration 009 → 010 人类语义字段 + 原子性测试"
DB_PATH="$TMPDIR_CHECK/migration-010-bootstrap.db" node tools/test-migration-010.js

echo "[11/76] migration 010 → 011 推荐反馈 + 候选事实层"
DB_PATH="$TMPDIR_CHECK/migration-011-bootstrap.db" node tools/test-migration-011.js

echo "[12/76] migration 011 → 012 款项凭证指针"
DB_PATH="$TMPDIR_CHECK/migration-012-bootstrap.db" node tools/test-migration-012.js

echo "[13/76] migration 012 → 013 去个人化 actor（带存量数据的 fixture）"
DB_PATH="$TMPDIR_CHECK/migration-013-bootstrap.db" node tools/test-migration-013.js

echo "[14/76] migration 013 → 014 settings 键值表（带存量数据的 fixture）"
DB_PATH="$TMPDIR_CHECK/migration-014-bootstrap.db" node tools/test-migration-014.js

echo "[15/76] migration 014 → 015 tasks 截止时刻（带存量数据的 fixture）"
DB_PATH="$TMPDIR_CHECK/migration-015-bootstrap.db" node tools/test-migration-015.js

echo "[16/76] migration 015 → 016 sessions UTC（带存量数据的 fixture）"
DB_PATH="$TMPDIR_CHECK/migration-016-bootstrap.db" node tools/test-migration-016.js

echo "[17/76] migration 016 → 017 案件 workspace 指针物化"
DB_PATH="$TMPDIR_CHECK/migration-017-bootstrap.db" node tools/test-migration-017.js

echo "[18/76] 密码 hash 版本与 legacy 兼容"
node tools/test-password-hash.js

echo "[19/76] 启动 fail-closed + trusted proxy 解析"
node tools/test-startup-config.js
node tools/test-trust-proxy.js

echo "[20/76] 会话、恒时凭据比较与案件文件安全边界"
node tools/test-auth-security.js
node tools/test-secure-files.js
node tools/test-files-http.js

echo "[21/76] production 500 脱敏"
node tools/test-error-handler.js

echo "[22/76] 结算整数公式单元测试"
node tools/test-settlement.js
node tools/test-fee-accounting.js

echo "[23/76] 律师资金卡 view model 测试"
node tools/test-settlement-view.js

echo "[24/76] 期限引擎单元测试"
DB_PATH="$TMPDIR_CHECK/engine.db" node tools/test-engine.js
DB_PATH="$TMPDIR_CHECK/engine-criminal.db" node tools/test-engine-criminal.js
echo "[25/76] 经过时间、复议前置、参考期限回归"
node tools/test-elapsed.js
node tools/test-precondition.js
node tools/test-suggested.js
node tools/test-criminal-roll-choice.js

echo "[26/76] 分成兼容 + 提醒单元测试（1.2.0/1.3.0 语义）"
DB_PATH="$TMPDIR_CHECK/share.db" node tools/test-share.js

echo "[27/76] 外层结算事务组合回归"
DB_PATH="$TMPDIR_CHECK/settlement-transaction.db" node tools/test-settlement-transaction.js

echo "[28/76] 结算 HTTP 回归（临时库 + 临时端口）"
node tools/test-settlement-http.js

echo "[29/76] LegalRAG 语义筛选 + 文件桥队列 + 提取候选单元回归"
node tools/test-document-extractor.js
DB_PATH="$TMPDIR_CHECK/legalrag-bridge.db" node tools/test-legalrag-bridge.js

echo "[30/76] LegalRAG 候选人工确认 HTTP 回归"
DB_PATH="$TMPDIR_CHECK/legalrag-http.db" node tools/test-legalrag-http.js

echo "[31/76] L2 推荐去重与裁决记忆 HTTP 回归"
node tools/test-inbox-http.js

echo "[32/76] API 冒烟（临时库 + 临时端口）"
PORT=39770
DB_PATH="$TMPDIR_CHECK/smoke.db" PORT=$PORT NODE_ENV=test HOST=127.0.0.1 ANJIAN_UNSAFE_NO_AUTH=1 node server.js >"$TMPDIR_CHECK/server.log" 2>&1 &
SRV=$!
trap 'kill $SRV 2>/dev/null || true; rm -rf "$TMPDIR_CHECK"' EXIT
for i in $(seq 1 30); do curl -fsS "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1 && break; sleep 0.2; done

curl -fsS "http://127.0.0.1:$PORT/healthz" | grep -q '"ok":true'
CID=$(curl -fsS -X POST "http://127.0.0.1:$PORT/api/cases" -H 'Content-Type: application/json' \
  -d '{"name":"冒烟测试案（张三）","procedure":"一审","client":"张三","cause":"冒烟案由","court":"示例法院"}' | node -e "process.stdin.on('data',d=>console.log(JSON.parse(d).id))")
curl -fsSG "http://127.0.0.1:$PORT/api/cases" --data-urlencode 'q=冒烟案由' | grep -q "\"id\":$CID"
curl -fsSG "http://127.0.0.1:$PORT/api/cases" --data-urlencode 'q=示例法院' | grep -q "\"id\":$CID"
curl -fsS -X POST "http://127.0.0.1:$PORT/api/cases/$CID/events" -H 'Content-Type: application/json' \
  -d '{"type":"filed","occurred_on":"2026-01-05"}' >/dev/null
curl -fsS -X POST "http://127.0.0.1:$PORT/api/cases/$CID/deadlines" -H 'Content-Type: application/json' \
  -d '{"name":"冒烟期限","due_on":"2099-01-01","severity":"high"}' >/dev/null
curl -fsS "http://127.0.0.1:$PORT/api/digest" | grep -q '"fees_due"'
curl -fsS "http://127.0.0.1:$PORT/api/cases/$CID" | grep -q '冒烟期限'
curl -fsS -X POST "http://127.0.0.1:$PORT/api/cases/$CID/fees" -H 'Content-Type: application/json' \
  -d '{"label":"签约款","amount":5000,"due_on":"2099-01-02"}' >/dev/null
curl -fsS "http://127.0.0.1:$PORT/api/cases/$CID/fees" | node -e "process.stdin.on('data',d=>{const r=JSON.parse(d);if(r.total_unpaid!==5000||r.files_enabled!==false)process.exit(1)})"
# 完成待办自动写工作日志：状态和留痕同事务；重复 PATCH 不重复造日志。
TID=$(curl -fsS -X POST "http://127.0.0.1:$PORT/api/tasks" -H 'Content-Type: application/json' \
  -d "{\"case_id\":$CID,\"title\":\"整理冒烟证据清单\",\"plan_date\":\"2026-07-29\"}" | node -e "process.stdin.on('data',d=>console.log(JSON.parse(d).id))")
curl -fsS -X PATCH "http://127.0.0.1:$PORT/api/tasks/$TID" -H 'Content-Type: application/json' \
  -d '{"status":"done"}' | node -e "process.stdin.on('data',d=>{const r=JSON.parse(d);if(r.status!=='done'||!r.done_at||r.completion_worklog?.content!=='完成待办：整理冒烟证据清单')process.exit(1)})"
curl -fsS -X PATCH "http://127.0.0.1:$PORT/api/tasks/$TID" -H 'Content-Type: application/json' \
  -d '{"status":"done"}' | node -e "process.stdin.on('data',d=>{const r=JSON.parse(d);if(r.completion_worklog!==null)process.exit(1)})"
curl -fsS "http://127.0.0.1:$PORT/api/cases/$CID" | node -e "process.stdin.on('data',d=>{const r=JSON.parse(d),logs=r.worklog.filter(x=>x.content==='完成待办：整理冒烟证据清单');if(logs.length!==1)process.exit(1)})"
# 重新打开（前端「撤销」「重新打开」）：回到 open 且清掉 done_at；再完成算新的完成事实
curl -fsS -X PATCH "http://127.0.0.1:$PORT/api/tasks/$TID" -H 'Content-Type: application/json' \
  -d '{"status":"open"}' | node -e "process.stdin.on('data',d=>{const r=JSON.parse(d);if(r.status!=='open'||r.done_at!==''||r.completion_worklog!==null)process.exit(1)})"
curl -fsS -X PATCH "http://127.0.0.1:$PORT/api/tasks/$TID" -H 'Content-Type: application/json' \
  -d '{"title":"整理冒烟证据清单（改）","note":"补一份","priority":"high"}' | node -e "process.stdin.on('data',d=>{const r=JSON.parse(d);if(r.title!=='整理冒烟证据清单（改）'||r.note!=='补一份'||r.priority!=='high'||r.status!=='open')process.exit(1)})"
# 时间线编辑：改送达方式与改日期同口径——先回级联重算预览、confirm 才落库；只改备注/文书不触发。
# 用单独的案件，不扰动上面冒烟案的计数
CID2=$(curl -fsS -X POST "http://127.0.0.1:$PORT/api/cases" -H 'Content-Type: application/json' \
  -d '{"name":"冒烟编辑案（王五）","procedure":"一审"}' | node -e "process.stdin.on('data',d=>console.log(JSON.parse(d).id))")
EID=$(curl -fsS -X POST "http://127.0.0.1:$PORT/api/cases/$CID2/events" -H 'Content-Type: application/json' \
  -d '{"type":"served","occurred_on":"2099-03-02","service_method":"直接送达"}' | node -e "process.stdin.on('data',d=>{const r=JSON.parse(d);if(!r.derived?.deadlines?.length)process.exit(1);console.log(r.id)})")
DUE0=$(curl -fsS "http://127.0.0.1:$PORT/api/cases/$CID2" | node -e "process.stdin.on('data',d=>console.log(JSON.parse(d).deadlines.find(x=>x.rule_id==='defense_period').due_on))")
curl -fsS -X PATCH "http://127.0.0.1:$PORT/api/events/$EID" -H 'Content-Type: application/json' \
  -d '{"service_method":"公告送达"}' | node -e "process.stdin.on('data',d=>{const r=JSON.parse(d);if(r.needs_confirm!==true||!r.recalc.some(x=>x.new_due>x.old_due)||r.event.new_service_method!=='公告送达'||r.event.old_date!==r.event.new_date)process.exit(1)})"
curl -fsS "http://127.0.0.1:$PORT/api/cases/$CID2" | node -e "process.stdin.on('data',d=>{const r=JSON.parse(d);if(r.events[0].service_method!=='直接送达'||r.deadlines.find(x=>x.rule_id==='defense_period').due_on!=='$DUE0')process.exit(1)})"
curl -fsS -X PATCH "http://127.0.0.1:$PORT/api/events/$EID" -H 'Content-Type: application/json' \
  -d '{"service_method":"公告送达","confirm":true}' | node -e "process.stdin.on('data',d=>{if(JSON.parse(d).service_method!=='公告送达')process.exit(1)})"
curl -fsS "http://127.0.0.1:$PORT/api/cases/$CID2" | node -e "process.stdin.on('data',d=>{const r=JSON.parse(d);if(!(r.deadlines.find(x=>x.rule_id==='defense_period').due_on>'$DUE0'))process.exit(1)})"
curl -fsS -X PATCH "http://127.0.0.1:$PORT/api/events/$EID" -H 'Content-Type: application/json' \
  -d '{"note":"补正送达回证","instrument":"（2026）测0001号"}' | node -e "process.stdin.on('data',d=>{const r=JSON.parse(d);if(r.needs_confirm||r.note!=='补正送达回证'||r.instrument!=='（2026）测0001号')process.exit(1)})"
# 日志编辑：内容不许清空，耗时清空存 NULL、非整数拒绝
LID=$(curl -fsS -X POST "http://127.0.0.1:$PORT/api/worklog" -H 'Content-Type: application/json' \
  -d "{\"case_id\":$CID2,\"content\":\"冒烟日志\",\"minutes\":30}" | node -e "process.stdin.on('data',d=>console.log(JSON.parse(d).id))")
[ "$(curl -s -o /dev/null -w '%{http_code}' -X PATCH -H 'Content-Type: application/json' -d '{"content":"  "}' "http://127.0.0.1:$PORT/api/worklog/$LID")" = "400" ]
[ "$(curl -s -o /dev/null -w '%{http_code}' -X PATCH -H 'Content-Type: application/json' -d '{"minutes":"1.5"}' "http://127.0.0.1:$PORT/api/worklog/$LID")" = "400" ]
curl -fsS -X PATCH "http://127.0.0.1:$PORT/api/worklog/$LID" -H 'Content-Type: application/json' \
  -d '{"content":"冒烟日志（改）","minutes":""}' | node -e "process.stdin.on('data',d=>{const r=JSON.parse(d);if(r.content!=='冒烟日志（改）'||r.minutes!==null)process.exit(1)})"
curl -fsS -X PATCH "http://127.0.0.1:$PORT/api/worklog/$LID" -H 'Content-Type: application/json' \
  -d '{"minutes":"45"}' | node -e "process.stdin.on('data',d=>{if(JSON.parse(d).minutes!==45)process.exit(1)})"
# 期限编辑：名称不许清空；名称 / 级别 / 依据可改
DID=$(curl -fsS "http://127.0.0.1:$PORT/api/cases/$CID2" | node -e "process.stdin.on('data',d=>console.log(JSON.parse(d).deadlines.find(x=>x.rule_id==='defense_period').id))")
[ "$(curl -s -o /dev/null -w '%{http_code}' -X PATCH -H 'Content-Type: application/json' -d '{"name":" "}' "http://127.0.0.1:$PORT/api/deadlines/$DID")" = "400" ]
curl -fsS -X PATCH "http://127.0.0.1:$PORT/api/deadlines/$DID" -H 'Content-Type: application/json' \
  -d '{"name":"答辩期（改）","severity":"critical","basis":"冒烟依据"}' | node -e "process.stdin.on('data',d=>{const r=JSON.parse(d);if(r.name!=='答辩期（改）'||r.severity!=='critical'||r.basis!=='冒烟依据'||r.is_manual_override)process.exit(1)})"
# 快录整理（1.1.0）：**LLM 不可用时绝不能挡住录入**——这条比整理本身重要
[ "$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' \
  -d '{"text":"x"}' "http://127.0.0.1:$PORT/api/quick/parse")" = "503" ]   # 没配 key → 503，不是 500
curl -fsS "http://127.0.0.1:$PORT/api/counts" | grep -q '"llm":false'      # 前端据此不渲染按钮
curl -fsS -X POST "http://127.0.0.1:$PORT/api/quick" -H 'Content-Type: application/json' \
  -d '{"kind":"task","text":"没有 LLM 也要能手动记"}' | grep -q '"kind":"task"'
# /api/stats（1.0.1）：口径断言，不是「有响应就算过」
curl -fsS "http://127.0.0.1:$PORT/api/stats" | grep -q '"due_total"'
curl -fsS "http://127.0.0.1:$PORT/api/stats" | grep -q '"aging"'
# 无已到期期限时 compliance 必须是 null，不许是 0 或 100——假的满分比没有数字更糟
curl -fsS "http://127.0.0.1:$PORT/api/stats" | grep -q '"compliance":null'
# 刚录的 5000 未付款要出现在应收里（口径：unpaid 且有金额）
curl -fsS "http://127.0.0.1:$PORT/api/stats" | grep -q '"unpaid_total":5000'
# 分成（1.2.0）：约定 → 收讫联动生成 → 结清后从提醒消失（铁律②：digest 死代码可测）
# 位置刻意在 unpaid_total 断言之后——下面要把这笔 5000 标 paid，提前会把 unpaid_total 打成 0
curl -fsS "http://127.0.0.1:$PORT/api/digest" | grep -q '"shares_pending"'
# 无 active payable/assignment/history 的旧款项仍可安全直改 paid；有结算上下文时 fees.js 会强制走 preview/confirm。
FID=$(curl -fsS "http://127.0.0.1:$PORT/api/cases/$CID/fees" | node -e "process.stdin.on('data',d=>console.log(JSON.parse(d).items[0].id))")
curl -fsS -X PATCH "http://127.0.0.1:$PORT/api/fees/$FID" -H 'Content-Type: application/json' -d '{"status":"paid"}' >/dev/null
AGR1=$(curl -fsS -X POST "http://127.0.0.1:$PORT/api/cases/$CID/share-agreements" -H 'Content-Type: application/json' \
  -d '{"direction":"payable","counterpart":"李四","effective_on":"2026-01-01","label":"五成初始公式","change_note":"冒烟初始化","result_kind":"rate","result_basis":"gross","result_rate_bps":5000,"deductions":[]}' | node -e "process.stdin.on('data',d=>console.log(JSON.parse(d).id))")
curl -fsS -X POST "http://127.0.0.1:$PORT/api/shares" -H 'Content-Type: application/json' \
  -d "{\"fee_item_id\":$FID,\"agreement_id\":$AGR1,\"case_id\":$CID,\"direction\":\"payable\",\"counterpart\":\"李四\",\"amount\":2500}" >/dev/null
curl -fsS "http://127.0.0.1:$PORT/api/cases/$CID/shares" | grep -q '"amount":2500'
curl -fsS "http://127.0.0.1:$PORT/api/digest" | grep -q '"counterpart":"李四"'
curl -fsS "http://127.0.0.1:$PORT/api/stats" | grep -q '"share_payable_year":2500'
SID=$(curl -fsS "http://127.0.0.1:$PORT/api/cases/$CID/shares" | node -e "process.stdin.on('data',d=>console.log(JSON.parse(d).items[0].id))")
curl -fsS -X PATCH "http://127.0.0.1:$PORT/api/shares/$SID" -H 'Content-Type: application/json' -d '{"status":"settled"}' >/dev/null
curl -fsS "http://127.0.0.1:$PORT/api/digest" | grep -q '"shares_pending":\[\]'
# ── 1.3.0：总账净口径 ── 收讫联动后 /fees/overview 带净字段，且 fee item 带其分成
curl -fsS "http://127.0.0.1:$PORT/api/fees/overview" | grep -q '"net_retained"'
curl -fsS "http://127.0.0.1:$PORT/api/fees/overview" | grep -q '"share_payable"'
# 联动出的 2500 应付进全局 share_payable，且挂在那笔 fee item 上
curl -fsS "http://127.0.0.1:$PORT/api/fees/overview" | grep -q '"shares":\[{'
curl -fsS "http://127.0.0.1:$PORT/api/fees/overview" | node -e "process.stdin.on('data',d=>{const o=JSON.parse(d),c=o.cases.find(x=>x.case_id===Number(process.argv[1]));if(o.totals.net_retained!==o.totals.paid-o.totals.share_payable+o.totals.share_receivable)throw Error('全局总账未计入分成');if(!c||c.net_retained!==c.paid-c.shares.payable+c.shares.receivable)throw Error('案件净额未计入分成')})" "$CID"
# ── 手动挂账 ── 给既有 share 挂款（同案 fee_item）成功
SID2=$(curl -fsS -X POST "http://127.0.0.1:$PORT/api/shares" -H 'Content-Type: application/json' \
  -d "{\"case_id\":$CID,\"direction\":\"payable\",\"counterpart\":\"王五\",\"amount\":300,\"due_month\":\"2026-02\",\"note\":\"历史特殊分成\"}" | node -e "process.stdin.on('data',d=>console.log(JSON.parse(d).id))")
curl -fsS "http://127.0.0.1:$PORT/api/cases/$CID/shares" | node -e "process.stdin.on('data',d=>{const x=JSON.parse(d).items.find(s=>s.id===Number(process.argv[1]));if(!x||x.due_month!=='2026-02'||x.note!=='历史特殊分成')throw Error('案件分成未保留月份/备注')})" "$SID2"
curl -fsS "http://127.0.0.1:$PORT/api/shares/overview" | node -e "process.stdin.on('data',d=>{const x=JSON.parse(d).items.find(s=>s.id===Number(process.argv[1]));if(!x||x.due_month!=='2026-02'||x.note!=='历史特殊分成')throw Error('总账分成未保留月份/备注')})" "$SID2"
curl -fsS -X PATCH "http://127.0.0.1:$PORT/api/shares/$SID2" -H 'Content-Type: application/json' -d '{"due_month":"2026-03"}' \
  | node -e "process.stdin.on('data',d=>{const x=JSON.parse(d);if(x.due_month!=='2026-03'||x.note!=='历史特殊分成')throw Error('改月份不得丢失既有备注')})"
BAD_MONTH_RC=$(curl -s -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:$PORT/api/shares" -H 'Content-Type: application/json' \
  -d "{\"case_id\":$CID,\"direction\":\"payable\",\"counterpart\":\"赵六\",\"amount\":100,\"due_month\":\"2026-13\"}")
[ "$BAD_MONTH_RC" = "400" ] || { echo "  非法分成月份应 400，实际 $BAD_MONTH_RC"; exit 1; }
curl -fsS -X PATCH "http://127.0.0.1:$PORT/api/shares/$SID2" -H 'Content-Type: application/json' -d "{\"fee_item_id\":$FID}" | grep -q "\"fee_item_id\":$FID"
# ── 1.4 公式约定不得再由通用 /shares 入口暗算 ──
AGR2=$(curl -fsS -X POST "http://127.0.0.1:$PORT/api/cases/$CID/share-agreements" -H 'Content-Type: application/json' \
  -d '{"direction":"payable","counterpart":"孙七","effective_on":"2026-01-01","label":"一成初始公式","change_note":"冒烟初始化","result_kind":"rate","result_basis":"gross","result_rate_bps":1000,"deductions":[]}' | node -e "process.stdin.on('data',d=>console.log(JSON.parse(d).id))")
PLAN_RC=$(curl -s -o "$TMPDIR_CHECK/formula-plan-required.json" -w '%{http_code}' -X POST "http://127.0.0.1:$PORT/api/shares" -H 'Content-Type: application/json' \
  -d "{\"fee_item_id\":$FID,\"agreement_id\":$AGR2,\"case_id\":$CID,\"direction\":\"payable\",\"counterpart\":\"孙七\"}")
[ "$PLAN_RC" = "409" ] || { echo "  新公式约定绕过 plan 应 409，实际 $PLAN_RC"; exit 1; }
[ "$(node -e "console.log(require('$TMPDIR_CHECK/formula-plan-required.json').code)")" = "agreement_formula_requires_plan" ]
# pure fixed 同样只建公式，不先造台账；通用挂款入口必须拒绝。
AGRF=$(curl -fsS -X POST "http://127.0.0.1:$PORT/api/cases/$CID/share-agreements" -H 'Content-Type: application/json' \
  -d '{"direction":"payable","counterpart":"周八","effective_on":"2026-01-01","label":"固定额初始公式","change_note":"冒烟初始化","result_kind":"fixed","result_fixed_fen":20000,"deductions":[]}' | node -e "process.stdin.on('data',d=>console.log(JSON.parse(d).id))")
FLAT_RC=$(curl -s -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:$PORT/api/shares" -H 'Content-Type: application/json' -d "{\"fee_item_id\":$FID,\"agreement_id\":$AGRF,\"case_id\":$CID,\"direction\":\"payable\",\"counterpart\":\"周八\"}")
[ "$FLAT_RC" = "409" ] || { echo "  固定额公式绕过 plan 应 409，实际 $FLAT_RC"; exit 1; }
# ── 1.5.1 应收可先记暂定比例，但只形成约定，不提前造金额台账或进入 payable plan ──
AGRR=$(curl -fsS -X POST "http://127.0.0.1:$PORT/api/cases/$CID/share-agreements" -H 'Content-Type: application/json' \
  -d '{"direction":"receivable","counterpart":"刘律师","note":"暂按30%记录，扣税与律所费用待确定","settlement_term":"对方收到律师费当月","effective_on":"2026-01-01","label":"暂定三成","change_note":"先记录暂定比例","is_provisional":true,"pending_deductions":"税费、律所费用","result_kind":"rate","result_basis":"gross","result_rate_bps":3000,"deductions":[]}' | node -e "process.stdin.on('data',d=>console.log(JSON.parse(d).id))")
curl -fsS "http://127.0.0.1:$PORT/api/cases/$CID/shares" | node -e "process.stdin.on('data',d=>{const o=JSON.parse(d);const a=o.agreements.find(x=>x.id===Number(process.argv[1]));if(!a||a.direction!=='receivable'||a.latest_revision.result_rate_bps!==3000||a.latest_revision.is_provisional!==1||a.latest_revision.money_view.pending_deductions!=='税费、律所费用'||a.settlement_term!=='对方收到律师费当月'||o.items.some(s=>s.agreement_id===a.id))process.exit(1)})" "$AGRR"
curl -fsS "http://127.0.0.1:$PORT/api/fees/$FID/share-plans" | node -e "process.stdin.on('data',d=>{const o=JSON.parse(d);if(o.agreements.some(a=>a.direction==='receivable'))process.exit(1)})"
curl -fsS "http://127.0.0.1:$PORT/api/shares/overview" | node -e "process.stdin.on('data',d=>{const o=JSON.parse(d);const a=o.agreements.find(x=>x.id===Number(process.argv[1]));if(!a||a.direction!=='receivable'||o.items.some(s=>s.agreement_id===a.id))process.exit(1)})" "$AGRR"
# 跨案挂款被拒（另建一案，拿它的 fee_item 往本案 share 挂 → 400）
CID2=$(curl -fsS -X POST "http://127.0.0.1:$PORT/api/cases" -H 'Content-Type: application/json' \
  -d '{"name":"跨案（赵六）","procedure":"一审","client":"赵六"}' | node -e "process.stdin.on('data',d=>console.log(JSON.parse(d).id))")
FID2=$(curl -fsS -X POST "http://127.0.0.1:$PORT/api/cases/$CID2/fees" -H 'Content-Type: application/json' \
  -d '{"label":"签约款","amount":9999,"due_on":"2099-01-01"}' | node -e "process.stdin.on('data',d=>console.log(JSON.parse(d).id))")
[ "$(curl -s -o /dev/null -w '%{http_code}' -X PATCH "http://127.0.0.1:$PORT/api/shares/$SID2" -H 'Content-Type: application/json' -d "{\"fee_item_id\":$FID2}")" = "400" ]
# ── 应收不对称：外部应收进全局 share_receivable，但不进任何 case 面板 ──
curl -fsS -X POST "http://127.0.0.1:$PORT/api/shares" -H 'Content-Type: application/json' \
  -d '{"direction":"receivable","counterpart":"外部李四","amount":777,"external_case":"李四律师·某案"}' >/dev/null
curl -fsS "http://127.0.0.1:$PORT/api/fees/overview" | grep -q '"share_receivable":777'
# （可选强约束：外部案 case_id=NULL，不应在任何 cases[].shares.receivable 里——用 node 断言）
curl -fsS "http://127.0.0.1:$PORT/api/fees/overview" | node -e "process.stdin.on('data',d=>{const o=JSON.parse(d);const leak=o.cases.some(c=>c.shares.receivable>=777);if(leak){console.error('外部应收泄漏进面板');process.exit(1)}console.log('  外部应收仅进全局 ✓')})"
# ── 1.3.1 历史分成修复：真 HTTP 认领/保留/作废 + 409 + is_void 全链过滤 ──
RCID=$(curl -fsS -X POST "http://127.0.0.1:$PORT/api/cases" -H 'Content-Type: application/json' \
  -d '{"name":"修复测试案（张三）","procedure":"一审","client":"张三"}' | node -e "process.stdin.on('data',d=>console.log(JSON.parse(d).id))")
RFID=$(curl -fsS -X POST "http://127.0.0.1:$PORT/api/cases/$RCID/fees" -H 'Content-Type: application/json' \
  -d '{"label":"已收候选款","amount":1000}' | node -e "process.stdin.on('data',d=>console.log(JSON.parse(d).id))")
curl -fsS -X PATCH "http://127.0.0.1:$PORT/api/fees/$RFID" -H 'Content-Type: application/json' -d '{"status":"paid"}' >/dev/null
RSOFT_FID=$(curl -fsS -X POST "http://127.0.0.1:$PORT/api/cases/$RCID/fees" -H 'Content-Type: application/json' \
  -d '{"label":"软重复参照款","amount":1000}' | node -e "process.stdin.on('data',d=>console.log(JSON.parse(d).id))")
curl -fsS -X PATCH "http://127.0.0.1:$PORT/api/fees/$RSOFT_FID" -H 'Content-Type: application/json' -d '{"status":"paid"}' >/dev/null
XCID=$(curl -fsS -X POST "http://127.0.0.1:$PORT/api/cases" -H 'Content-Type: application/json' \
  -d '{"name":"跨案修复测试（李四）","procedure":"一审","client":"李四"}' | node -e "process.stdin.on('data',d=>console.log(JSON.parse(d).id))")
XFID=$(curl -fsS -X POST "http://127.0.0.1:$PORT/api/cases/$XCID/fees" -H 'Content-Type: application/json' \
  -d '{"label":"跨案已收款","amount":1000}' | node -e "process.stdin.on('data',d=>console.log(JSON.parse(d).id))")
curl -fsS -X PATCH "http://127.0.0.1:$PORT/api/fees/$XFID" -H 'Content-Type: application/json' -d '{"status":"paid"}' >/dev/null
REPAIR_FIXTURE=$(DB_PATH="$TMPDIR_CHECK/smoke.db" RCID="$RCID" RFID="$RFID" RSOFT_FID="$RSOFT_FID" DUE_MONTH="$(date +%Y-%m)" node --input-type=module - <<'NODE'
import { db } from './src/db.js';
const caseId = Number(process.env.RCID);
const feeId = Number(process.env.RFID);
const softFeeId = Number(process.env.RSOFT_FID);
const dueMonth = process.env.DUE_MONTH;
const insertShare = db.prepare(`INSERT INTO fee_shares
  (case_id, fee_item_id, direction, counterpart, amount, due_month, status)
  VALUES (?, ?, 'payable', ?, ?, ?, ?)`);
const insertRepair = db.prepare("INSERT INTO share_repair_queue (fee_share_id, issue_code) VALUES (?, 'legacy_settled_unlinked')");
const duplicateId = insertShare.run(caseId, softFeeId, '王五', 300, dueMonth, 'settled').lastInsertRowid;
const claimShareId = insertShare.run(caseId, null, '王五', 300, dueMonth, 'settled').lastInsertRowid;
const protectedShareId = insertShare.run(caseId, null, '孙七', 400, dueMonth, 'settled').lastInsertRowid;
const voidShareId = insertShare.run(caseId, feeId, '周八', 888, dueMonth, 'pending').lastInsertRowid;
const claimRepairId = insertRepair.run(claimShareId).lastInsertRowid;
const protectedRepairId = insertRepair.run(protectedShareId).lastInsertRowid;
const voidRepairId = insertRepair.run(voidShareId).lastInsertRowid;
console.log(JSON.stringify({ duplicateId, claimShareId, protectedShareId, voidShareId, claimRepairId, protectedRepairId, voidRepairId }));
db.close();
NODE
)
export REPAIR_FIXTURE RCID RFID XFID
CLAIM_REPAIR_ID=$(node -e "console.log(JSON.parse(process.env.REPAIR_FIXTURE).claimRepairId)")
PROTECTED_REPAIR_ID=$(node -e "console.log(JSON.parse(process.env.REPAIR_FIXTURE).protectedRepairId)")
PROTECTED_SHARE_ID=$(node -e "console.log(JSON.parse(process.env.REPAIR_FIXTURE).protectedShareId)")
CLAIM_CONFLICT_BODY=$(node -e 'console.log(JSON.stringify({fee_item_id:Number(process.env.RFID),resolution_note:"人工核对来源",version:1}))')
CLAIM_MISSING_REASON_BODY=$(node -e 'console.log(JSON.stringify({fee_item_id:Number(process.env.RFID),resolution_note:"人工确认但未说明",version:1,confirm_independent:true,exception_reason:""}))')
CLAIM_SUCCESS_BODY=$(node -e 'console.log(JSON.stringify({fee_item_id:Number(process.env.RFID),resolution_note:"人工确认独立分成",version:1,confirm_independent:true,exception_reason:"同款含两项独立约定"}))')
CROSS_CLAIM_BODY=$(node -e 'console.log(JSON.stringify({fee_item_id:Number(process.env.XFID),resolution_note:"不应跨案",version:1}))')
PATCH_PROTECTED_BODY=$(node -e 'console.log(JSON.stringify({fee_item_id:Number(process.env.RFID)}))')
curl -fsS "http://127.0.0.1:$PORT/api/share-repairs?status=open" | node -e "const assert=require('assert');let s='';process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>{const rows=JSON.parse(s), f=JSON.parse(process.env.REPAIR_FIXTURE), r=rows.find(x=>x.id===f.claimRepairId);assert(r&&r.fee_candidates.some(x=>x.id===Number(process.env.RFID)),'修复单须给同案已收候选');assert(r.soft_duplicates.some(x=>x.id===f.duplicateId),'相同字段只作软重复提示');assert(!JSON.stringify(r).includes('contact_id'),'修复面不得泄漏 contacts 字段')})"
# 同案已收认领遇软重复，默认 409；确认独立性但没有例外理由也不得绕过。
[ "$(curl -sS -o "$TMPDIR_CHECK/repair-conflict.json" -w '%{http_code}' -X POST "http://127.0.0.1:$PORT/api/share-repairs/$CLAIM_REPAIR_ID/claim" -H 'Content-Type: application/json' -d "$CLAIM_CONFLICT_BODY")" = "409" ]
node -e "const r=require('$TMPDIR_CHECK/repair-conflict.json');if(r.code!=='source_claim_conflict'||!r.soft_duplicates?.length)process.exit(1)"
[ "$(curl -sS -o "$TMPDIR_CHECK/repair-missing-reason.json" -w '%{http_code}' -X POST "http://127.0.0.1:$PORT/api/share-repairs/$CLAIM_REPAIR_ID/claim" -H 'Content-Type: application/json' -d "$CLAIM_MISSING_REASON_BODY")" = "409" ]
node -e "if(require('$TMPDIR_CHECK/repair-missing-reason.json').code!=='source_claim_conflict')process.exit(1)"
curl -fsS -X POST "http://127.0.0.1:$PORT/api/share-repairs/$CLAIM_REPAIR_ID/claim" -H 'Content-Type: application/json' \
  -d "$CLAIM_SUCCESS_BODY" | node -e "process.stdin.on('data',d=>{const r=JSON.parse(d).repair;if(r.status!=='claimed'||r.share.fee_item_id!==Number(process.env.RFID)||r.version!==2)process.exit(1)})"
# 跨案来源拒绝；open 修复单也不能靠普通 PATCH/DELETE 绕过。
[ "$(curl -sS -o "$TMPDIR_CHECK/repair-cross.json" -w '%{http_code}' -X POST "http://127.0.0.1:$PORT/api/share-repairs/$PROTECTED_REPAIR_ID/claim" -H 'Content-Type: application/json' -d "$CROSS_CLAIM_BODY")" = "400" ]
node -e "if(require('$TMPDIR_CHECK/repair-cross.json').code!=='fee_item_case_mismatch')process.exit(1)"
[ "$(curl -sS -o "$TMPDIR_CHECK/repair-patch.json" -w '%{http_code}' -X PATCH "http://127.0.0.1:$PORT/api/shares/$PROTECTED_SHARE_ID" -H 'Content-Type: application/json' -d "$PATCH_PROTECTED_BODY")" = "409" ]
[ "$(node -e "console.log(require('$TMPDIR_CHECK/repair-patch.json').code)")" = "legacy_repair_required" ]
[ "$(curl -sS -o "$TMPDIR_CHECK/repair-delete.json" -w '%{http_code}' -X DELETE "http://127.0.0.1:$PORT/api/shares/$PROTECTED_SHARE_ID")" = "409" ]
[ "$(node -e "console.log(require('$TMPDIR_CHECK/repair-delete.json').code)")" = "legacy_repair_required" ]
curl -fsS -X POST "http://127.0.0.1:$PORT/api/share-repairs/$PROTECTED_REPAIR_ID/retain" -H 'Content-Type: application/json' \
  -d '{"resolution_note":"暂无可核对来源，人工保留","version":1}' | grep -q '"status":"retained_unlinked"'
# 作废前后比对正常读/总账/统计/L0；作废入口不能经普通 PATCH/DELETE 回写。
VOID_ID=$(node -e "console.log(JSON.parse(process.env.REPAIR_FIXTURE).voidShareId)")
VOID_REPAIR_ID=$(node -e "console.log(JSON.parse(process.env.REPAIR_FIXTURE).voidRepairId)")
export VOID_ID
curl -fsS "http://127.0.0.1:$PORT/api/stats" > "$TMPDIR_CHECK/stats-before-void.json"
curl -fsS "http://127.0.0.1:$PORT/api/shares/overview" > "$TMPDIR_CHECK/shares-before-void.json"
curl -fsS "http://127.0.0.1:$PORT/api/fees/overview" > "$TMPDIR_CHECK/fees-before-void.json"
curl -fsS "http://127.0.0.1:$PORT/api/digest" > "$TMPDIR_CHECK/digest-before-void.json"
curl -fsS -X POST "http://127.0.0.1:$PORT/api/share-repairs/$VOID_REPAIR_ID/void" -H 'Content-Type: application/json' \
  -d '{"resolution_note":"人工确认重复录入，作废","version":1}' | node -e "process.stdin.on('data',d=>{const r=JSON.parse(d).repair;if(r.status!=='voided_duplicate'||r.share.is_void!==1)process.exit(1)})"
[ "$(curl -sS -o "$TMPDIR_CHECK/void-patch.json" -w '%{http_code}' -X PATCH "http://127.0.0.1:$PORT/api/shares/$VOID_ID" -H 'Content-Type: application/json' -d '{"amount":1}')" = "409" ]
[ "$(node -e "console.log(require('$TMPDIR_CHECK/void-patch.json').code)")" = "voided_share_read_only" ]
[ "$(curl -sS -o "$TMPDIR_CHECK/void-delete.json" -w '%{http_code}' -X DELETE "http://127.0.0.1:$PORT/api/shares/$VOID_ID")" = "409" ]
[ "$(node -e "console.log(require('$TMPDIR_CHECK/void-delete.json').code)")" = "voided_share_read_only" ]
curl -fsS "http://127.0.0.1:$PORT/api/cases/$RCID/shares" > "$TMPDIR_CHECK/case-shares-after-void.json"
curl -fsS "http://127.0.0.1:$PORT/api/shares/overview" > "$TMPDIR_CHECK/shares-after-void.json"
curl -fsS "http://127.0.0.1:$PORT/api/fees/overview" > "$TMPDIR_CHECK/fees-after-void.json"
curl -fsS "http://127.0.0.1:$PORT/api/stats" > "$TMPDIR_CHECK/stats-after-void.json"
curl -fsS "http://127.0.0.1:$PORT/api/digest" > "$TMPDIR_CHECK/digest-after-void.json"
node -e "const assert=require('assert'),fs=require('fs'),id=Number(process.env.VOID_ID),caseId=Number(process.env.RCID),feeId=Number(process.env.RFID),read=n=>JSON.parse(fs.readFileSync('$TMPDIR_CHECK/'+n));const beforeShares=read('shares-before-void.json'),afterShares=read('shares-after-void.json'),beforeFees=read('fees-before-void.json'),afterFees=read('fees-after-void.json'),beforeStats=read('stats-before-void.json'),afterStats=read('stats-after-void.json'),beforeDigest=read('digest-before-void.json'),afterDigest=read('digest-after-void.json'),caseShares=read('case-shares-after-void.json'),beforeFee=beforeFees.cases.find(x=>x.case_id===caseId).items.find(x=>x.id===feeId),afterFee=afterFees.cases.find(x=>x.case_id===caseId).items.find(x=>x.id===feeId);assert(!caseShares.items.some(x=>x.id===id),'作废行不得进案件正常分成列表');assert(!afterShares.items.some(x=>x.id===id),'作废行不得进分成总览');assert(beforeFee.shares.some(x=>x.id===id),'作废前行必须在来源款的分成明细中');assert(!afterFee.shares.some(x=>x.id===id),'作废行不得进来源款的分成明细');assert.equal(beforeShares.totals.payable_pending-afterShares.totals.payable_pending,888,'作废行不得进分成总账');assert.equal(beforeFees.totals.share_payable-afterFees.totals.share_payable,888,'作废行不得进律师费总览净额');assert.equal(beforeStats.fees.share_payable_year-afterStats.fees.share_payable_year,888,'作废行不得进统计');assert(beforeDigest.shares_pending.some(x=>x.id===id),'作废前 L0 应可见待分成');assert(!afterDigest.shares_pending.some(x=>x.id===id),'作废行不得进 L0');assert(!afterFees.cases.find(x=>x.case_id===caseId).shares.payable.toString().includes('NaN'),'案件聚合必须保持合法')"
DB_PATH="$TMPDIR_CHECK/smoke.db" node --input-type=module - <<'NODE'
import assert from 'node:assert/strict';
import { db } from './src/db.js';
const actions = db.prepare("SELECT action FROM audit_log WHERE entity='share_repair' ORDER BY id DESC LIMIT 3").all().map((r) => r.action).sort();
assert.deepEqual(actions, ['repair_claim', 'repair_retain', 'repair_void'], '三种人工裁决均须审计');
db.close();
NODE
# /internal：显式回环开发开关下可供隔离测试直达；正常模式无 key 恒 503。
curl -fsS "http://127.0.0.1:$PORT/internal/digest" >/dev/null
# 文件桥冒烟（临时文件根）：上传→列目录→取流→防穿越
FROOT="$TMPDIR_CHECK/files"
mkdir -p "$FROOT/冒烟测试案（张三）"
kill $SRV 2>/dev/null || true; sleep 0.3
DB_PATH="$TMPDIR_CHECK/smoke.db" PORT=$PORT NODE_ENV=test HOST=127.0.0.1 ANJIAN_UNSAFE_NO_AUTH=1 ANJIAN_FILES_ROOT="$FROOT" node server.js >>"$TMPDIR_CHECK/server.log" 2>&1 &
SRV=$!
for i in $(seq 1 30); do curl -fsS "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1 && break; sleep 0.2; done
printf 'PDFBYTES' | curl -fsS -X PUT --data-binary @- "http://127.0.0.1:$PORT/api/cases/$CID/files?dir=%E6%B3%95%E9%99%A2%E6%96%87%E4%B9%A6&name=smoke.pdf" >/dev/null
curl -fsS "http://127.0.0.1:$PORT/api/cases/$CID/files?dir=%E6%B3%95%E9%99%A2%E6%96%87%E4%B9%A6" | grep -q smoke.pdf
curl -fsS "http://127.0.0.1:$PORT/api/cases/$CID/file?path=%E6%B3%95%E9%99%A2%E6%96%87%E4%B9%A6/smoke.pdf" | grep -q PDFBYTES
[ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/api/cases/$CID/file?path=../../etc/passwd")" = "404" ]
# 款项凭证（1.8.0）：原始字节上传→两处读取投影→删除被阻止→只解绑、原件保留
export FID
FVERSION=$(curl -fsS "http://127.0.0.1:$PORT/api/cases/$CID/fees" | node -e "process.stdin.on('data',d=>{const f=JSON.parse(d).items.find(x=>x.id===Number(process.env.FID));console.log(f.version)})")
VOUCHER_JSON=$(printf 'RECEIPTBYTES' | curl -fsS -X PUT --data-binary @- \
  "http://127.0.0.1:$PORT/api/fees/$FID/files?name=%E6%94%B6%E6%AC%BE%E5%87%AD%E8%AF%81.pdf&kind=receipt&version=$FVERSION")
export VOUCHER_JSON
VOUCHER_ID=$(node -e "console.log(JSON.parse(process.env.VOUCHER_JSON).file.id)")
VOUCHER_REL=$(node -e "console.log(JSON.parse(process.env.VOUCHER_JSON).file.rel_path)")
curl -fsS "http://127.0.0.1:$PORT/api/cases/$CID/fees" | node -e "process.stdin.on('data',d=>{const r=JSON.parse(d),f=r.items.find(x=>x.id===Number(process.env.FID));if(!r.files_enabled||f.vouchers.length!==1||f.vouchers[0].missing)process.exit(1)})"
curl -fsS "http://127.0.0.1:$PORT/api/fees/overview" | node -e "process.stdin.on('data',d=>{const r=JSON.parse(d),f=r.cases.flatMap(x=>x.items).find(x=>x.id===Number(process.env.FID));if(!r.files_enabled||f.vouchers.length!==1)process.exit(1)})"
[ -f "$FROOT/冒烟测试案（张三）/$VOUCHER_REL" ]
[ "$(curl -sS -o "$TMPDIR_CHECK/fee-delete-voucher.json" -w '%{http_code}' -X DELETE "http://127.0.0.1:$PORT/api/fees/$FID")" = "409" ]
[ "$(node -e "console.log(require('$TMPDIR_CHECK/fee-delete-voucher.json').code)")" = "fee_delete_blocked_by_vouchers" ]
curl -fsS -X DELETE "http://127.0.0.1:$PORT/api/fees/$FID/files/$VOUCHER_ID?version=$FVERSION" | grep -q '文件本体仍在案件夹'
[ -f "$FROOT/冒烟测试案（张三）/$VOUCHER_REL" ]
curl -fsS "http://127.0.0.1:$PORT/api/cases/$CID/fees" | node -e "process.stdin.on('data',d=>{const f=JSON.parse(d).items.find(x=>x.id===Number(process.env.FID));if(f.vouchers.length)process.exit(1)})"
# 案件夹→WebUI 回流（0.6.0）：外部往案件夹丢文件，SSE 必须推 change；否则「及时看到」就是空话
SSE_OUT="$TMPDIR_CHECK/sse.txt"
( curl -sN --max-time 6 "http://127.0.0.1:$PORT/api/cases/$CID/files/events" > "$SSE_OUT" & )
sleep 1
grep -q '"watching":true' "$SSE_OUT"   # fs.watch 挂上了（挂不上会退化成 degraded，前端走轮询）
printf 'EXTERNAL' > "$FROOT/冒烟测试案（张三）/法院文书/外部丢入.txt"
sleep 2
grep -q '^event: change' "$SSE_OUT"
# 指纹端点（SSE 不可用时的轮询降级路径）
curl -fsS "http://127.0.0.1:$PORT/api/cases/$CID/files/sig?dir=%E6%B3%95%E9%99%A2%E6%96%87%E4%B9%A6" | grep -q '外部丢入.txt'
echo "  ok"

echo "[33/76] 登录门冒烟（带 ANJIAN_USER 的实例）"
PORT2=39771
HASH=$(DB_PATH="$TMPDIR_CHECK/hash.db" node -e "import('./src/middleware/auth.js').then(m=>console.log(m.hashPassword('smoke-pass-123')))")
DB_PATH="$TMPDIR_CHECK/auth.db" PORT=$PORT2 NODE_ENV=test HOST=127.0.0.1 ANJIAN_UNSAFE_NO_AUTH= ANJIAN_USER=smokeuser ANJIAN_PASS_HASH="$HASH" node server.js >"$TMPDIR_CHECK/auth.log" 2>&1 &
SRV2=$!
trap 'kill $SRV $SRV2 2>/dev/null || true; rm -rf "$TMPDIR_CHECK"' EXIT
for i in $(seq 1 30); do curl -fsS "http://127.0.0.1:$PORT2/healthz" >/dev/null 2>&1 && break; sleep 0.2; done
[ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:$PORT2/api/digest)" = "401" ]
[ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:$PORT2/)" = "302" ]
[ "$(curl -s -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:$PORT2/api/login -H 'Content-Type: application/json' -d '{"username":"smokeuser","password":"wrong"}')" = "401" ]
COOKIE=$(curl -s -D - -o /dev/null -X POST "http://127.0.0.1:$PORT2/api/login" -H 'Content-Type: application/json' \
  -d '{"username":"smokeuser","password":"smoke-pass-123"}' | grep -i '^set-cookie' | sed 's/^[Ss]et-[Cc]ookie: //' | cut -d';' -f1)
[ -n "$COOKIE" ]
curl -fsS -H "Cookie: $COOKIE" "http://127.0.0.1:$PORT2/api/digest" >/dev/null
echo "  ok"

echo "[34/76] 原文照录、删减与冲突判定"
node tools/test-provenance.js

echo "[35/76] 打包清单守卫（build.files 不得排除 server.js 静态 import 图里的任何 src/** 文件）"
node tools/test-pack-manifest.js

echo "[36/76] electron backend-env（dataDir 路径拼接 + ANJIAN_TEST_USERDATA 的 env+argv 双门）"
node tools/test-electron-backend-env.js

echo "[37/76] secret-box 静态加密自检（AES-256-GCM 往返 + 错误密钥/畸形密文安全失败 + secret.key 0o600 + ANJIAN_SECRET 熵校验）"
node tools/test-secret-box.js

echo "[38/76] T2 folder_path 失效回落（同名目录 + 提示元数据 + HTTP 真读取 + 权威/symlink 边界）"
node tools/test-secure-files-folder-fallback.js
node tools/test-files-folder-fallback-http.js

echo "[39/76] T3 文件根只读探测（挂载缺失返回 503 + GET 不创建影子空目录）"
node tools/test-files-root-readonly.js

echo "[40/76] T2 可见回落提示·透传（回落逐字带出 + 正常案省略 + 双失静默）"
node tools/test-files-workspace-notice-http.js

echo "[41/76] T2 可见回落提示·前端（textContent-only + 三皮肤类 + 列表上方 + 空值移除）"
node tools/test-case-workspace-notice.js

echo "[42/76] migration 018（AI 来源戳 + 期限待核 + 案件事实表，历史默认/幂等/原子回滚）"
node tools/test-migration-018.js

echo "[43/76] migration 019（公开仓 017/018 之后的双向分成方向，幂等/原子回滚）"
node tools/test-migration-019.js

echo "[44/76] migration 020（通讯录、案件参与人、分成关联与存量联系人回填）"
node tools/test-migration-020.js

echo "[45/76] migration 024 变更审计结构与原子回滚"
DB_PATH="$TMPDIR_CHECK/migration-024.db" node tools/test-migration-024.js

echo "[46/76] migration 025 case_type 前缀回填（一审/二审保持未分类）"
DB_PATH="$TMPDIR_CHECK/migration-025.db" node tools/test-migration-025.js

echo "[47/76] migration 027 复议前置/参考期限字段、约束与审计"
DB_PATH="$TMPDIR_CHECK/migration-027.db" node tools/test-migration-027.js

echo "[48/76] 案件类型分类、推断与批量设类型"
node tools/test-case-types.js

echo "[49/76] 刑事 HTTP 路由与多维条件"
node tools/test-criminal-http.js

echo "[50/76] 期限引擎端到端回归"
DB_PATH="$TMPDIR_CHECK/engine-e2e.db" node tools/verify-engine-e2e.js

echo "[51/76] 变更审计 HTTP 读取面"
node tools/test-changes-http.js

echo "[52/76] 行政诉讼期限引擎（隔离 + 日历抽检）"
DB_PATH="$TMPDIR_CHECK/engine-admin.db" node tools/test-engine-admin.js

echo "[53/76] migration 028 刑事节假日顺延选择字段与审计"
DB_PATH="$TMPDIR_CHECK/migration-028.db" node -e "import('./src/db.js').then(({db}) => { const cols = db.prepare('PRAGMA table_info(deadlines)').all().map((x) => x.name); if (!cols.includes('criminal_roll_choice')) process.exit(1); db.close(); console.log('  ok'); })"

echo "[54/76] migration 029 事件时刻地点与顺延原日期审计"
DB_PATH="$TMPDIR_CHECK/migration-029.db" node tools/test-migration-029.js

echo "[55/76] 快录开庭 HTTP 回归（白名单/本地匹配/解析不写库）"
node tools/test-quick-hearing-http.js

echo "[56/76] 传票识别回退链与附件事务 HTTP 回归"
node tools/test-doc-intake.js

echo "[57/76] 节前提示 rolled_from 引擎与 HTTP 回归"
node tools/test-rolled-from.js

echo "[58/76] 快录条传票上传入口前端冒烟"
node tools/smoke-quickbar-frontend.js

echo "[59/76] 中文日期时刻规范化"
node tools/test-cn-datetime.js



echo "[60/76] migration 030 reminders schema"
DB_PATH="$TMPDIR_CHECK/migration-030.db" node tools/test-migration-030.js

echo "[61/76] reminder planner timezone and reconciliation"
node tools/test-reminder-plan.js

echo "[62/76] reminder worker state machine"
DB_PATH="$TMPDIR_CHECK/reminder-worker.db" node tools/test-reminder-worker.js

echo "[63/76] reminders HTTP and SSE"
node tools/test-reminders-http.js

echo "[64/76] notification frontend static contract"
node tools/smoke-notify-frontend.js

echo "[65/76] Electron window close policy"
node tools/test-window-policy.js
echo "[66/76] migration 031 worklog provenance"
DB_PATH="$TMPDIR_CHECK/migration-031.db" node tools/test-migration-031.js

echo "[67/76] local case matching"
node tools/test-case-match.js

echo "[68/76] migration 032 empty/v31 upgrade, binding policy and inbound dedup matrix"
node tools/test-migration-032.js
echo "[69/76] IM settings secret, validation, env precedence, events and legacy settings isolation matrix"
node tools/test-im-settings-http.js
echo "[70/76] WeCom transport auth/message/send/rate-limit/kick/error matrix"
node tools/test-im-wecom-transport.js
echo "[71/76] IM hub binding/dedup/routing/cache/reload and zero-external matrix"
node tools/test-im-hub.js
echo "[72/76] IM HTTP status/bind/unbind/reconnect/test and audit matrix"
node tools/test-im-http.js
echo "[73/76] IM end-to-end SDK/mock/hub flow"
node tools/test-im-e2e-mock.js
echo "[74/76] WeCom reminder configured/preview/live/timeout/privacy/filter matrix"
node tools/test-reminder-channel-wecom.js
echo "[75/76] 站内提醒、移动端样式与已移除助理入口检查"
node tools/smoke-im-frontend.js
echo "[76/76] shared modal contract (openModal + inert/Escape/focus + control-size hooks)"
node tools/test-modal-contract.js

echo "ALL GREEN ✅"
