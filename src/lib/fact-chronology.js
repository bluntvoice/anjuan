// SPDX-License-Identifier: AGPL-3.0-only
// Copyright © 2026 缪奇川
// 改编自 MiaoQichuan/new-litigation-visualization v3.1.0 案件看板，2026-12-26 修改。

import fs from 'node:fs';
import path from 'node:path';
import { db, audit } from '../db.js';
import { identityError } from './identity-error.js';
import { eventLabel } from './vocab.js';
import { requireVersion } from './phase2-access.js';
import { parseMoneyToFen } from './settlement.js';
import { deriveFactState, verifyFactSource } from './provenance/index.js';

function invalid(message) {
  throw identityError(400, 'chronology_invalid', message);
}

function choice(value, options) {
  if (!options.includes(value)) invalid('字段取值须为 ' + options.join('、'));
  return value;
}

function flag(value) {
  return Number(choice(value, [0, 1, false, true]));
}

function owned(table, caseId, id, factId) {
  if (!Number.isSafeInteger(id) || id < 1) invalid('记录编号不正确');
  const row = db.prepare('SELECT * FROM ' + table + ' WHERE case_id=? AND id=?').get(caseId, id);
  if (!row || (factId !== undefined && row.fact_id !== factId)) {
    throw identityError(404, 'chronology_not_found', '本案或该事实下没有此记录');
  }
  return row;
}

// 表名和字段名仅取自下面各写入函数的固定投影。调用方在 withCaseWrite 中提交并审计。
function save(table, entity, caseId, old, values, actor) {
  const fields = Object.keys(values);
  const args = Object.values(values);
  let id = old?.id;
  if (old) {
    const sets = fields.map((key) => key + '=?').join(',');
    db.prepare("UPDATE " + table + " SET " + sets + ",version=version+1,updated_at=datetime('now','+8 hours') WHERE case_id=? AND id=?")
      .run(...args, caseId, id);
  } else {
    id = db.prepare('INSERT INTO ' + table + '(case_id,' + fields.join(',') + ') VALUES (?,' + fields.map(() => '?').join(',') + ')')
      .run(caseId, ...args).lastInsertRowid;
  }
  audit(actor, old ? 'update' : 'create', entity, id, 'case_id=' + caseId);
  return owned(table, caseId, id);
}

function materialView({ lines_json, ...row }) {
  return { ...row, lines: JSON.parse(lines_json) };
}

export function listMaterials(database, caseId) {
  return database.prepare('SELECT * FROM case_materials WHERE case_id=? ORDER BY id').all(caseId).map(materialView);
}

// 只接收案件文件桥打开并校验过的描述符。PDF 提取不能跨越同步写事务。
export async function readMaterialFile({ fd, stat, relativePath }) {
  const ext = path.extname(relativePath).toLowerCase();
  let bytes;
  try {
    if (!['.txt', '.md', '.pdf'].includes(ext)) invalid('仅支持 TXT、Markdown 或 PDF 材料');
    if (stat.size > 60 * 1024 * 1024) invalid('材料文件不得超过 60 MB');
    bytes = fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  if (ext !== '.pdf') return { raw_text: bytes.toString('utf8').replace(/^\uFEFF/u, ''), medium: 'text' };
  // 直接传字节，由 unpdf 管理 PDF.js loadingTask 的释放。
  const { extractText } = await import('unpdf');
  const { text } = await extractText(new Uint8Array(bytes), { mergePages: false });
  const raw_text = text.join('\n');
  if (!raw_text.trim()) invalid('PDF 没有可提取的文字层，请粘贴已核对的原文');
  return { raw_text, medium: 'pdf' };
}

function nextCode(caseId) {
  const codes = db.prepare('SELECT code FROM case_materials WHERE case_id=?').pluck().all(caseId);
  let next = 1n;
  for (const code of codes) {
    if (/^L-\d+$/.test(code) && BigInt(code.slice(2)) >= next) next = BigInt(code.slice(2)) + 1n;
  }
  return 'L-' + String(next).padStart(2, '0');
}

function saveMaterial(caseId, old, input, actor) {
  const m = { kind: 'record', medium: 'text', stage: 0, background: 0, evno: '', note: '',
    confirm_status: '未提交', rel_path: '', lines_json: '[]', ...old, ...input };
  if (!m.name?.trim()) invalid('请填写材料名称');
  const code = m.code?.trim() || nextCode(caseId);
  if (db.prepare('SELECT 1 FROM case_materials WHERE case_id=? AND code=? AND id<>?').get(caseId, code, old?.id ?? 0)) {
    throw identityError(409, 'material_code_conflict', '本案材料编号已存在');
  }
  const row = save('case_materials', 'case-material', caseId, old, {
    code, name: m.name.trim(), kind: choice(m.kind, ['record', 'edata', 'statement', 'testimony']),
    stage: choice(m.stage, [0, 1, 2, 3, 4, 5]), medium: choice(m.medium, ['text', 'pdf', 'image']),
    evno: m.evno, background: flag(m.background), note: m.note, confirm_status: m.confirm_status,
    rel_path: m.raw_text !== undefined && !input.rel_path ? '' : m.rel_path,
    lines_json: m.raw_text === undefined ? m.lines_json : JSON.stringify(m.raw_text.split(/\r\n?|\n/u)),
  }, actor);
  if (old && row.lines_json !== old.lines_json) recheckSources(caseId, { materialId: old.id }, actor);
  return materialView(row);
}

export function createMaterial(caseId, input, actor) {
  return saveMaterial(caseId, null, input, actor);
}

export function updateMaterial(caseId, id, input, actor) {
  const old = owned('case_materials', caseId, id);
  requireVersion(input.version, old);
  return saveMaterial(caseId, old, input, actor);
}

export function deleteMaterial(caseId, id, input, actor) {
  const old = owned('case_materials', caseId, id);
  if (input.version !== undefined) requireVersion(input.version, old);
  const sources = db.prepare('SELECT id,fact_id FROM fact_sources WHERE case_id=? AND material_id=?').all(caseId, id);
  for (const source of sources) deleteFactSource(caseId, source.fact_id, source.id, {}, actor);
  db.prepare('DELETE FROM case_materials WHERE case_id=? AND id=?').run(caseId, id);
  audit(actor, 'delete', 'case-material', id, 'case_id=' + caseId);
  return { ok: true };
}

function sourceView({ extra_quotes_json, omission_flags_json, ...row }) {
  return { ...row, extra_quotes: JSON.parse(extra_quotes_json), omission_flags: JSON.parse(omission_flags_json) };
}

function money(input, old) {
  let fen = old?.amount_fen ?? null;
  if (Object.hasOwn(input, 'amount')) {
    if ('amount_fen' in input || typeof input.amount !== 'string') invalid('请只提供元字符串或整数分');
    try { fen = input.amount === '' ? null : parseMoneyToFen(input.amount); }
    catch (error) { invalid(error.message); }
  } else if ('amount_fen' in input) fen = input.amount_fen;
  if (fen !== null && (!Number.isSafeInteger(fen) || fen < 0)) invalid('金额须为非负安全整数分');
  return fen;
}

function verify(fact, source, material) {
  // 限制最少连续块回溯表的规模，避免长材料误作为单条引语耗尽内存。
  if (fact.content.length * source.quote.length > 16000000) invalid('引语或标题过长，请按事实拆分');
  const result = verifyFactSource({ factTitle: fact.content, source, material });
  if (result.level === 'block') {
    const error = identityError(422, 'provenance_blocked', result.errors.join('；'));
    error.errors = result.errors;
    throw error;
  }
  return { line_no: result.quoteMatch.lineNo, provenance_level: result.level,
    omission_flags_json: JSON.stringify(result.warnings) };
}

// 改标题或替换材料时重验已关联的引语。任一不再成立则回滚整个请求。
export function recheckSources(caseId, { factId, materialId }, actor) {
  const rows = db.prepare('SELECT * FROM fact_sources WHERE case_id=? AND ' + (factId ? 'fact_id' : 'material_id') + '=?')
    .all(caseId, factId ?? materialId);
  for (const row of rows) {
    const fact = owned('facts', caseId, row.fact_id);
    const material = materialView(owned('case_materials', caseId, row.material_id));
    const checked = verify(fact, sourceView(row), material);
    if (Object.keys(checked).some(key => checked[key] !== row[key])) save('fact_sources', 'fact-source', caseId, row, checked, actor);
  }
}

function saveSource(caseId, factId, old, input, actor) {
  const fact = owned('facts', caseId, factId);
  const s = { quote: '', location: '', extra_quotes: [], raw_date: '', date_start: '', date_end: '',
    date_precision: 'none', is_statement: null, is_suspicious: 0, suspicious_reason: '', ...old, ...input };
  const material = materialView(owned('case_materials', caseId, s.material_id));
  if (!Array.isArray(s.extra_quotes) || s.extra_quotes.some(q => typeof q !== 'string')) invalid('补充引语须为文本数组');
  const checked = verify(fact, s, material);
  return sourceView(save('fact_sources', 'fact-source', caseId, old, {
    fact_id: factId, material_id: s.material_id, quote: s.quote, location: s.location,
    extra_quotes_json: JSON.stringify(s.extra_quotes), raw_date: s.raw_date, date_start: s.date_start,
    date_end: s.date_end, date_precision: s.date_precision, amount_fen: money(input, old),
    is_statement: s.is_statement === null ? null : flag(s.is_statement),
    is_suspicious: flag(s.is_suspicious), suspicious_reason: s.suspicious_reason, ...checked,
  }, actor));
}

export function createFactSource(caseId, factId, input, actor) {
  return saveSource(caseId, factId, null, input, actor);
}

export function updateFactSource(caseId, factId, id, input, actor) {
  const old = sourceView(owned('fact_sources', caseId, id, factId));
  requireVersion(input.version, old);
  return saveSource(caseId, factId, old, input, actor);
}

export function deleteFactSource(caseId, factId, id, input, actor) {
  const old = owned('fact_sources', caseId, id, factId);
  if (input.version !== undefined) requireVersion(input.version, old);
  const adopted = db.prepare('SELECT id FROM fact_decisions WHERE case_id=? AND fact_id=? AND adopted_source_id=?').get(caseId, factId, id);
  if (adopted) saveFactDecision(caseId, factId, { adopted_source_id: null, review_status: 'todo' }, actor);
  db.prepare('DELETE FROM fact_sources WHERE case_id=? AND id=?').run(caseId, id);
  audit(actor, 'delete', 'fact-source', id, 'case_id=' + caseId);
  return { ok: true };
}

export function saveFactDecision(caseId, factId, input, actor) {
  owned('facts', caseId, factId);
  const old = db.prepare('SELECT * FROM fact_decisions WHERE case_id=? AND fact_id=?').get(caseId, factId);
  if (old && input.version !== undefined) requireVersion(input.version, old);
  const d = { adopted_source_id: null, conflict_resolution: '', review_status: 'todo', dispute_status: '待定',
    is_key: 0, adverse_note: '', decision_note: '', ...old, ...input };
  if (d.adopted_source_id !== null) owned('fact_sources', caseId, d.adopted_source_id, factId);
  return save('fact_decisions', 'fact-decision', caseId, old, {
    fact_id: factId, adopted_source_id: d.adopted_source_id,
    conflict_resolution: choice(d.conflict_resolution, ['', 'planned', 'split']),
    review_status: choice(d.review_status, ['todo', 'reviewed', 'disputed']),
    dispute_status: d.dispute_status, is_key: flag(d.is_key), adverse_note: d.adverse_note,
    decision_note: d.decision_note, decided_by: actor, decided_at: new Date().toISOString(),
  }, actor);
}

export function buildCaseChronology(database, caseId) {
  const record = database.prepare('SELECT id,name,case_no FROM cases WHERE id=?').get(caseId);
  const contacts = database.prepare('SELECT id,name,role FROM contacts WHERE case_id=? ORDER BY id').all(caseId);
  const events = database.prepare(
    'SELECT id, type, occurred_on, occurred_time, location, service_method, instrument, note FROM events WHERE case_id=? ORDER BY occurred_on, id'
  ).all(caseId).map(row => ({ ...row, type_label: eventLabel[row.type] || row.type }));
  const deadlines = database.prepare(
    'SELECT id, name, due_on, trigger_event_id, severity, status, basis, advisory, rolled_from FROM deadlines WHERE case_id=? ORDER BY due_on, id'
  ).all(caseId);
  const materials = listMaterials(database, caseId);
  const byId = new Map(materials.map(m => [m.id, m]));
  const decisions = new Map(database.prepare('SELECT * FROM fact_decisions WHERE case_id=?').all(caseId).map(d => [d.fact_id, d]));
  const groups = new Map();
  for (const row of database.prepare('SELECT * FROM fact_sources WHERE case_id=? ORDER BY id').all(caseId)) {
    if (!byId.has(row.material_id)) continue;
    if (!groups.has(row.fact_id)) groups.set(row.fact_id, []);
    groups.get(row.fact_id).push(sourceView(row));
  }

  const review_items = [];
  const facts = database.prepare('SELECT * FROM facts WHERE case_id=? ORDER BY id').all(caseId).map(fact => {
    const sources = groups.get(fact.id) ?? [];
    const decision = decisions.get(fact.id) ?? { review_status: 'todo', is_key: 0, adopted_source_id: null };
    const valid = sources.filter(s => !s.is_suspicious || decision.adopted_source_id === s.id);
    const state = deriveFactState({ kind: fact.fact_kind, t: fact.fact_type }, valid.map(s => ({
      ...s, stmt: s.is_statement === null ? undefined : !!s.is_statement,
    })), decision, byId);
    state.displayAmountFen = state.displayAmountFen?.toString() ?? null;
    state.adopted = decision.adopted_source_id != null;
    state.missingSource = sources.length === 0;
    state.omissionReview = sources.some(s => s.provenance_level === 'review');
    const reasons = [];
    if (state.dateConflict) reasons.push('日期冲突');
    if (state.amountConflict) reasons.push('金额冲突');
    if (decision.review_status !== 'reviewed') {
      if (state.missingSource) reasons.push('缺少结构化来源');
      if (state.stmtOnly) reasons.push('仅当事人陈述');
      if (state.undated) reasons.push('无日期');
      if (state.omissionReview) reasons.push('删减或标题预警');
      if (sources.some(s => s.is_suspicious)) reasons.push('来源存疑');
      if (decision.review_status === 'disputed') reasons.push('存在争议');
      if (!reasons.length) reasons.push('待核对');
    }
    if (reasons.length) review_items.push({ fact_id: fact.id, reasons });
    const sort_date = state.displayDate?.lo || valid.map(s => s.date_start).filter(Boolean).sort()[0] || fact.occurred_on || '';
    return { ...fact, sources, decision, state, reasons, sort_date };
  });
  facts.sort((a, b) => (a.sort_date || '9999-99').localeCompare(b.sort_date || '9999-99') || a.id - b.id);
  const threads = Array.from(Map.groupBy(facts, f => f.thread_title || '未分组'),
    ([title, rows]) => ({ title, fact_ids: rows.map(f => f.id) }));
  return { case: record, contacts, materials, facts, events, deadlines, threads, review_items,
    summary: { materials: materials.length, facts: facts.length, review: review_items.length,
      conflicts: facts.filter(f => f.state.anyConflict).length, events: events.length, deadlines: deadlines.length } };
}
