// SPDX-License-Identifier: AGPL-3.0-only
// Copyright © 2026 缪奇川
// 改编自 MiaoQichuan/new-litigation-visualization v3.1.0 案件看板，2026-12-26 修改。

import fs from 'node:fs';
import { el } from '../../public/js/api.js';
import { renderBoard } from '../../public/js/case-board-render.js';

export const chronologyCsp = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
const css = fs.readFileSync(new URL('../../public/css/case-board.css', import.meta.url), 'utf8');

export function chronologyHtml(data, { includeSource = false } = {}) {
  // 导出只取四个视图需要的字段，避免意外带出联系人、路径、补充引语、内部意见及原始 JSON 列。
  const payload = {
    case: { name: data.case.name, case_no: data.case.case_no }, summary: data.summary,
    threads: data.threads,
    events: (data.events || []).map(({ id, type, type_label, occurred_on, occurred_time, location, service_method, instrument, note }) =>
      ({ id, type, type_label, occurred_on, occurred_time, location, service_method, instrument, note })),
    deadlines: (data.deadlines || []).map(({ id, name, due_on, severity, status, basis, advisory, rolled_from }) =>
      ({ id, name, due_on, severity, status, basis, advisory, rolled_from })),
    materials: data.materials.map(({ id, code, name, lines }) => ({ id, code, name, ...(includeSource ? { lines } : {}) })),
    facts: data.facts.map(f => ({
      id: f.id, content: f.content, occurred_on: f.occurred_on, fact_type: f.fact_type, fact_state: f.fact_state,
      state: f.state, reasons: f.reasons, decision: { is_key: f.decision.is_key, adopted_source_id: f.decision.adopted_source_id,
        conflict_resolution: f.decision.conflict_resolution, review_status: f.decision.review_status },
      sources: f.sources.map(({ id, material_id, quote, line_no, date_start, date_end, date_precision, amount_fen, provenance_level, is_suspicious }) =>
        ({ id, material_id, quote, line_no, date_start, date_end, date_precision, amount_fen, provenance_level, is_suspicious })),
    })),
  };
  const json = JSON.stringify(payload).replace(/[<>&/\u2028\u2029]/g,
    ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
  const title = data.case.name.replace(/[&<>"']/g, ch => '&#' + ch.charCodeAt(0) + ';');
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${chronologyCsp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>案件看板 · ${title}</title><style>${css}</style></head>
<body class="board-offline"><main id="case-board"></main>
<footer>案卷 · ${includeSource ? '含材料原文，请妥善保管' : '脱敏版，不含材料全文，保留引语、事实摘要、程序事件及 DDL'} · 作者：六朝声 · https://github.com/bluntvoice/anjuan · Fork 自案齐 ANQI（方律师） · 改编自新诉讼可视化 v3.1.0（Copyright © 2026 缪奇川） · AGPL-3.0-only · Noto 字体 SIL OFL 1.1 · 霞鹜新晰黑＋ IPA 1.0</footer>
<script type="application/json" id="board-data">${json}</script>
<script>
${el.toString()}
${renderBoard.toString()}
renderBoard(JSON.parse(document.getElementById('board-data').textContent));
</script></body></html>`;
}
