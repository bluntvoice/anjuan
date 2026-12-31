import { Router } from 'express';
import path from 'node:path';
import pkg from '../../package.json' with { type: 'json' };
import { readCurrentChangelog } from '../lib/app-changelog.js';
import { checkServerUpdate } from '../lib/server-update-check.js';
import { db } from '../db.js';
import { todayCN } from '../lib/dates.js';
import { readCaseCalendar, readCaseToday } from '../lib/case-dashboard.js';
import { listCaseExpenses, saveCaseExpense } from '../lib/case-expenses.js';
import { identityError } from '../lib/identity-service.js';
import { listCaseFees, saveCaseFee } from '../lib/phase2-fees.js';
import { existingCase, caseFields, caseId, caseRead, writeCaseRoute, caseWritePermission } from '../middleware/phase2-http.js';
import { handled } from './auth.js';
import { upsertContactRecord } from './contacts.js';
import { createFactRecord, updateFactRecord } from './legalrag.js';
import { caseOverview, overviewCsv } from '../lib/case-overview.js';
import { overviewHtml } from '../lib/overview-export-html.js';
import { overviewXlsx } from '../lib/overview-export-xlsx.js';
import { buildOverviewFxPayload, readFxState, setFxEnabled, syncOfficialFxRates } from '../lib/fx-rates.js';
import * as board from '../lib/fact-chronology.js';
import { chronologyHtml, chronologyCsp } from '../lib/fact-chronology-export.js';
import { mustCase, openCaseFile } from './files.js';
import records from './phase2-records.js';

const r = Router();
r.use(records);

r.get('/app/changelog', caseRead, (_req, res) => {
  res.json(readCurrentChangelog({ root: path.resolve(import.meta.dirname, '../..'), version: pkg.version }));
});

r.post('/app/update-check', caseRead, handled(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (req.user?.role_key !== 'admin') {
    throw identityError(403, 'update_check_admin_required', '仅管理员可检查服务器新版本');
  }
  const requestImpl = req.app.locals.updateCheckRequest;
  if (!requestImpl && (process.versions.electron || process.env.ANJIAN_PREVIEW_NONCE || process.env.NODE_ENV === 'test')) {
    throw identityError(403, 'update_check_disabled', '桌面端或隔离测试环境不启用服务器版本检查');
  }
  try {
    res.json(await checkServerUpdate({ currentVersion: pkg.version, requestImpl }));
  } catch (error) {
    const timeout = error.name === 'AbortError' || error.name === 'TimeoutError';
    res.status(502).json({ code: 'update_check_failed', error: timeout
      ? '查询 GitHub 超时，请稍后重试。' : '无法获取或验证 GitHub 最新正式版，请检查网络或稍后重试。' });
  }
}));

const requireAdmin = (req) => {
  if (req.user?.role_key !== 'admin') throw identityError(403, 'fx_admin_required', '仅管理员可配置汇率设置');
};

r.get('/fx-settings', caseRead, handled((req, res) => {
  requireAdmin(req);
  const state = readFxState(db);
  res.json({ enabled: state.enabled, fx: buildOverviewFxPayload(state) });
}));

r.put('/fx-settings', caseRead, handled(async (req, res) => {
  requireAdmin(req);
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.enabled !== 'boolean') {
    throw identityError(400, 'fx_settings_invalid', '汇率配置参数无效');
  }
  const actor = req.user?.id || req.actor;
  let state = db.transaction(() => setFxEnabled(db, body.enabled, actor))();
  let syncError = '';
  if (body.enabled && body.sync !== false && process.env.NODE_ENV !== 'test') {
    const synced = await syncOfficialFxRates(db, { force: false });
    state = { enabled: state.enabled, snapshot: synced.snapshot };
    syncError = synced.sync_error;
  }
  res.json({ enabled: state.enabled, fx: buildOverviewFxPayload(state, { syncError }) });
}));

r.post('/fx-rates/refresh', caseRead, handled(async (req, res) => {
  const current = readFxState(db);
  if (!current.enabled) {
    throw identityError(403, 'fx_disabled', '尚未开启官方汇率联网换算，请管理员先在用户中心开启');
  }
  const synced = await syncOfficialFxRates(db, { force: true });
  const fx = buildOverviewFxPayload({ enabled: true, snapshot: synced.snapshot }, { syncError: synced.sync_error });
  res.json({ enabled: true, fx, refreshed: synced.fresh });
}));

for (const format of ['', 'html', 'csv', 'xlsx']) {
  r.get('/case-overview' + (format ? '/export.' + format : ''), caseRead, handled(async (req, res) => {
    const layout = format === 'html' && req.query.layout !== undefined ? req.query.layout : 'auto';
    if (format === 'html' && (typeof layout !== 'string' || !['auto', 'desktop', 'mobile'].includes(layout))) {
      throw identityError(400, 'layout_invalid', '导出排版模式无效');
    }
    let fxState = readFxState(db);
    let syncError = '';
    if (!format && fxState.enabled && process.env.NODE_ENV !== 'test') {
      const synced = await syncOfficialFxRates(db, { force: false });
      fxState = { enabled: fxState.enabled, snapshot: synced.snapshot };
      syncError = synced.sync_error;
    }
    const fx = buildOverviewFxPayload(fxState, { syncError });
    const data = db.transaction(() => caseOverview(db, req.user, req.query, { fx }))();
    res.set('Cache-Control', 'no-store');
    if (!format) return res.json(data);
    const suffix = format === 'html' && layout === 'mobile' ? '-mobile' : '';
    res.attachment('anjuan-' + data.today + suffix + '.' + format);
    if (format === 'xlsx') {
      return res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(overviewXlsx(data));
    }
    res.type(format === 'html' ? 'text/html' : 'text/csv');
    res.send(format === 'html' ? overviewHtml(data, { layout }) : overviewCsv(data));
  }));
}
const CONTACT_FIELDS = ['role', 'name', 'phone', 'id_no', 'org', 'note'];
const FACT_FIELDS = ['content', 'occurred_on', 'source', 'note', 'fact_type', 'fact_state', 'fact_kind', 'thread_title'];
const FEE_FIELDS = ['currency', 'agreed_amount', 'payable_percent', 'status', 'note'];
const EXPENSE_FIELDS = ['kind', 'name', 'currency', 'amount', 'status', 'note'];

r.get('/cases/:id/contacts', caseRead, handled((req, res) => {
  res.json(db.prepare('SELECT * FROM contacts WHERE case_id=? ORDER BY id').all(existingCase(req.params.id, req.user)));
}));
r.post('/cases/:id/contacts', caseWritePermission, writeCaseRoute((req, actor, id) => {
  const payload = caseFields(req.body, CONTACT_FIELDS);
  return upsertContactRecord({ caseId: id, payload, actor, phase2: true }).row;
}));
r.patch('/cases/:id/contacts/:recordId', caseWritePermission, writeCaseRoute((req, actor, id) => {
  const payload = caseFields(req.body, [...CONTACT_FIELDS, 'version'], ['version']);
  return upsertContactRecord({
    caseId: id, payload: { ...payload, id: caseId(req.params.recordId) }, actor, phase2: true,
  }).row;
}));

r.get('/cases/:id/facts', caseRead, handled((req, res) => {
  res.json(db.prepare(`SELECT * FROM facts WHERE case_id=?
    ORDER BY COALESCE(NULLIF(occurred_on,''),'9999-12-31') DESC,id DESC`).all(existingCase(req.params.id, req.user)));
}));
r.post('/cases/:id/facts', caseWritePermission, writeCaseRoute((req, actor, id) => {
  const payload = caseFields(req.body, FACT_FIELDS);
  return createFactRecord({ caseId: id, payload, actor, phase2: true });
}));
r.patch('/cases/:id/facts/:recordId', caseWritePermission, writeCaseRoute((req, actor, id) => {
  const payload = caseFields(req.body, [...FACT_FIELDS, 'version'], ['version']);
  const row = updateFactRecord({
    caseId: id, factId: caseId(req.params.recordId), payload, actor, phase2: true,
  });
  if ('content' in payload) board.recheckSources(id, { factId: row.id }, actor);
  return row;
}));

const MATERIAL_FIELDS = ['code', 'name', 'kind', 'evno', 'stage', 'confirm_status', 'medium', 'rel_path', 'raw_text', 'background', 'note'];
const SOURCE_FIELDS = ['material_id', 'quote', 'extra_quotes', 'location', 'raw_date', 'date_start', 'date_end',
  'date_precision', 'amount', 'amount_fen', 'is_statement', 'is_suspicious', 'suspicious_reason'];
const DECISION_FIELDS = ['adopted_source_id', 'conflict_resolution', 'review_status', 'dispute_status', 'is_key', 'adverse_note', 'decision_note', 'version'];

for (const suffix of ['', '/export.html']) {
  r.get('/cases/:id/chronology' + suffix, caseRead, handled((req, res) => {
    const id = existingCase(req.params.id, req.user);
    const include = req.query.include_source ?? '0';
    if (!['0', '1'].includes(include)) throw identityError(400, 'include_source_invalid', 'include_source 只能为 0 或 1');
    const data = db.transaction(() => board.buildCaseChronology(db, id))();
    if (!suffix) return res.json(data);
    res.set('Content-Security-Policy', chronologyCsp);
    res.attachment('case-' + id + (include === '1' ? '-with-source' : '-redacted') + '.html');
    res.type('text/html').send(chronologyHtml(data, { includeSource: include === '1' }));
  }));
}

r.get('/cases/:id/materials', caseRead, handled((req, res) => {
  res.json(board.listMaterials(db, existingCase(req.params.id, req.user)));
}));

async function prepareMaterial(req, res, next) {
  try {
    existingCase(req.params.id, req.user);
    const allowed = req.method === 'PATCH' ? [...MATERIAL_FIELDS, 'version'] : MATERIAL_FIELDS;
    const input = caseFields(req.body, allowed, ['version', 'stage', 'background']);
    if (input.rel_path) {
      if (input.raw_text !== undefined) throw identityError(400, 'material_invalid', '案件夹文件和粘贴原文请二选一');
      const target = mustCase(req, res, true);
      if (!target) return;
      const file = openCaseFile(target.context, input.rel_path, true);
      Object.assign(input, await board.readMaterialFile(file));
    }
    next();
  } catch (error) {
    if (error.status >= 400 && error.status < 500) return res.status(error.status).json({ error: error.message, code: error.code });
    return res.status(400).json({ error: '无法读取本案材料，请检查路径、格式和文件权限', code: 'material_file_invalid' });
  }
}

r.post('/cases/:id/materials', caseWritePermission, prepareMaterial, writeCaseRoute((req, actor, id) =>
  board.createMaterial(id, req.body, actor)));
r.patch('/cases/:id/materials/:materialId', caseWritePermission, prepareMaterial, writeCaseRoute((req, actor, id) =>
  board.updateMaterial(id, caseId(req.params.materialId), req.body, actor)));
r.delete('/cases/:id/materials/:materialId', caseWritePermission, writeCaseRoute((req, actor, id) =>
  board.deleteMaterial(id, caseId(req.params.materialId), caseFields(req.body ?? {}, ['version'], ['version']), actor)));

const sourcePath = '/cases/:id/facts/:factId/sources';
function sourceInput(req) {
  return caseFields(req.body, req.method === 'POST' ? SOURCE_FIELDS : [...SOURCE_FIELDS, 'version'],
    ['material_id', 'version', 'amount_fen', 'is_statement', 'is_suspicious', 'extra_quotes']);
}
r.post(sourcePath, caseWritePermission, writeCaseRoute((req, actor, id) =>
  board.createFactSource(id, caseId(req.params.factId), sourceInput(req), actor)));
r.patch(sourcePath + '/:sourceId', caseWritePermission, writeCaseRoute((req, actor, id) =>
  board.updateFactSource(id, caseId(req.params.factId), caseId(req.params.sourceId), sourceInput(req), actor)));
r.delete(sourcePath + '/:sourceId', caseWritePermission, writeCaseRoute((req, actor, id) =>
  board.deleteFactSource(id, caseId(req.params.factId), caseId(req.params.sourceId),
    caseFields(req.body ?? {}, ['version'], ['version']), actor)));
r.put('/cases/:id/facts/:factId/decision', caseWritePermission, writeCaseRoute((req, actor, id) =>
  board.saveFactDecision(id, caseId(req.params.factId),
    caseFields(req.body, DECISION_FIELDS, ['version', 'adopted_source_id', 'is_key']), actor)));

r.get('/cases/:id/fees', caseRead, handled((req, res) => {
  res.json(listCaseFees(existingCase(req.params.id, req.user)));
}));
r.post('/cases/:id/fees', caseWritePermission, writeCaseRoute((req, actor, id) => {
  return saveCaseFee(id, null, caseFields(req.body, FEE_FIELDS), actor);
}));
r.patch('/cases/:id/fees/:recordId', caseWritePermission, writeCaseRoute((req, actor, id) => {
  const input = caseFields(req.body, [...FEE_FIELDS, 'version'], ['version']);
  return saveCaseFee(id, caseId(req.params.recordId), input, actor);
}));

r.get('/cases/:id/expenses', caseRead, handled((req, res) => {
  res.json(listCaseExpenses(existingCase(req.params.id, req.user)));
}));
r.post('/cases/:id/expenses', caseWritePermission, writeCaseRoute((req, actor, id) => {
  return saveCaseExpense(id, null, caseFields(req.body, EXPENSE_FIELDS), actor);
}));
r.patch('/cases/:id/expenses/:recordId', caseWritePermission, writeCaseRoute((req, actor, id) => {
  const input = caseFields(req.body, [...EXPENSE_FIELDS, 'version'], ['version']);
  return saveCaseExpense(id, caseId(req.params.recordId), input, actor);
}));

r.get('/cases/:id/audit', caseRead, handled((req, res) => {
  const id = existingCase(req.params.id, req.user);
  if (req.user.role_key !== 'admin') throw identityError(403, 'audit_forbidden', '仅管理员可查看案件审计');
  const limit = 100;
  const before = req.query.before === undefined ? null : caseId(req.query.before);
  // Historical audit rows have no case_id. Resolve ownership only through the
  // matching table, and exclude earlier lifetimes when a row ID was reused.
  const rows = db.prepare(`WITH retired AS (
    SELECT entity, entity_id, MAX(id) AS last_id
    FROM audit_log
    WHERE action='delete' OR (entity='attachment' AND action='unlink')
    GROUP BY entity, entity_id
  )
  SELECT a.id,a.at,a.actor,a.action,a.entity,a.entity_id
    FROM audit_log a
    LEFT JOIN events e ON a.entity='event' AND e.id=a.entity_id
    LEFT JOIN deadlines d ON a.entity='deadline' AND d.id=a.entity_id
    LEFT JOIN tasks t ON a.entity='task' AND t.id=a.entity_id
    LEFT JOIN contacts c ON a.entity='contact' AND c.id=a.entity_id
    LEFT JOIN facts f ON a.entity='fact' AND f.id=a.entity_id
    LEFT JOIN case_materials cm ON a.entity='case-material' AND cm.id=a.entity_id
    LEFT JOIN fact_sources fs ON a.entity='fact-source' AND fs.id=a.entity_id
    LEFT JOIN fact_decisions fd ON a.entity='fact-decision' AND fd.id=a.entity_id
    LEFT JOIN fee_items fee ON a.entity IN ('fee','simple-fee') AND fee.id=a.entity_id
    LEFT JOIN case_expenses expense ON a.entity='case-expense' AND expense.id=a.entity_id
    LEFT JOIN attachments att
      ON (a.entity='attachment' OR (a.entity='file' AND a.action='upload')) AND att.id=a.entity_id
    LEFT JOIN worklog w ON a.entity='worklog' AND w.id=a.entity_id
    LEFT JOIN retired r ON r.entity_id=a.entity_id AND r.entity=CASE a.entity
      WHEN 'file' THEN 'attachment' WHEN 'simple-fee' THEN 'fee' ELSE a.entity END
    WHERE (@before IS NULL OR a.id < @before) AND a.id > COALESCE(r.last_id,0) AND (
      (a.entity='case' AND a.entity_id=@caseId)
      OR @caseId IN (e.case_id,d.case_id,t.case_id,c.case_id,f.case_id,cm.case_id,fs.case_id,fd.case_id,fee.case_id,expense.case_id,att.case_id,w.case_id)
    ) ORDER BY a.id DESC LIMIT @limit`).all({ before, caseId: id, limit: limit + 1 });
  res.json({ items: rows.slice(0, limit), next_before: rows.length > limit ? rows[limit - 1].id : null });
}));

r.get('/case-dashboard/today', caseRead, handled((req, res) => res.json(readCaseToday(req.user))));
r.get('/case-dashboard/calendar', caseRead, handled((req, res) => {
  const month = req.query.month ?? todayCN().slice(0, 7);
  if (typeof month !== 'string' || !/^[1-9][0-9]{3}-(0[1-9]|1[0-2])$/u.test(month)) {
    throw identityError(400, 'month_invalid', '月份须为 YYYY-MM');
  }
  res.json(readCaseCalendar(month, req.user));
}));

export default r;
