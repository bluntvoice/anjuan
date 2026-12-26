import { Router } from 'express';
import { db, audit } from '../db.js';
import { isDate, todayCN } from '../lib/dates.js';
import { applyRecalc, deriveForEvent, enrichDeadlineRow, recalcPreview } from '../lib/engine.js';
import { identityError } from '../lib/identity-error.js';
import { requireVersion } from '../lib/phase2-access.js';
import { suggestPrecondition } from '../lib/precondition-suggest.js';
import { isEventType } from '../lib/vocab.js';
import { caseId, caseRead, caseWritePermission, existingCase, writeCaseRoute } from '../middleware/phase2-http.js';
import { fields, handled } from './auth.js';

const router = Router();

function check(valid, message) {
  if (!valid) throw identityError(400, 'record_invalid', message);
}

function link(table, value, id) {
  if (value === '' || value === null) return null;
  check(Number.isSafeInteger(value) && db.prepare('SELECT 1 FROM ' + table + ' WHERE id=? AND case_id=?').get(value, id),
    '只能关联本案记录');
  return value;
}

// Only these literal column names can reach the INSERT and UPDATE statements.
const records = {
  events: {
    entity: 'event', order: 'occurred_on DESC,id DESC',
    text: { location: 120, service_method: 60, instrument: 120, note: 1000 },
    required: ['type', 'occurred_on'], common: ['occurred_time'], edit: ['confirm'],
    validate(v) {
      check(typeof v.type === 'string' && isEventType(v.type), '程序事件类型无效');
      check(isDate(v.occurred_on), '事件日期无效');
    },
    unlink: ['deadlines', 'trigger_event_id'],
  },
  deadlines: {
    entity: 'deadline', order: 'due_on,id', view: enrichDeadlineRow,
    text: { name: 160, basis: 300, calc_note: 500, override_reason: 300 },
    required: ['name', 'due_on'], common: ['severity'], create: ['trigger_event_id'], edit: ['status'],
    states: ['pending', 'done', 'waived'],
    validate(v, changes, old, id) {
      check(isDate(v.due_on), '截止日期无效');
      if ('severity' in changes) check(['critical', 'high', 'normal'].includes(v.severity), '紧急程度无效');
      if (!old) {
        Object.assign(changes, { is_manual_override: 1, review_status: 'confirmed', created_by: 'manual' });
        if ('trigger_event_id' in changes) changes.trigger_event_id = link('events', v.trigger_event_id, id);
      } else if (v.due_on !== old.due_on) {
        Object.assign(changes, { is_manual_override: 1, rolled_from: '', manual_days: null,
          manual_unit: '', manual_count_from: '', manual_roll: '' });
      }
    },
    unlink: ['tasks', 'deadline_id'],
  },
  tasks: {
    entity: 'task', order: "status='open' DESC,COALESCE(NULLIF(due_on,''),NULLIF(plan_date,''),'9999'),id",
    view: t => t.status === 'dropped' ? { ...t, status: 'cancelled' } : t,
    text: { title: 200, note: 1000 }, required: ['title'], common: ['plan_date', 'due_on', 'due_time', 'priority'],
    create: ['stage', 'deadline_id'], edit: ['status'], states: ['open', 'done', 'cancelled'],
    validate(v, changes, old, id) {
      for (const key of ['plan_date', 'due_on']) {
        if (key in changes) check(v[key] === '' || isDate(v[key]), '任务日期无效');
      }
      check(!v.plan_date || !v.due_on || v.plan_date <= v.due_on, '计划日不能晚于截止日');
      check(!v.due_time || v.due_on, '填写截止时刻须同时填写截止日');
      if ('priority' in changes) check(['high', 'normal', 'low'].includes(v.priority), '优先级无效');
      if ('stage' in changes) check(typeof v.stage === 'string' && v.stage.length <= 100, '阶段无效');
      if ('deadline_id' in changes) changes.deadline_id = link('deadlines', v.deadline_id, id);
      if (!old) changes.origin = 'manual';
      if (changes.status === 'cancelled') changes.status = 'dropped';
    },
  },
  worklog: {
    entity: 'worklog', order: 'worked_on DESC,id DESC',
    text: { content: 2000, artifacts: 500 }, required: ['content'], common: ['worked_on', 'minutes'],
    validate(v, changes, old) {
      if (!old) {
        changes.created_by = 'manual';
        if (!('worked_on' in changes)) changes.worked_on = todayCN();
      }
      if ('worked_on' in changes) check(isDate(changes.worked_on), '日志日期无效');
      if ('minutes' in changes && v.minutes !== null) {
        check(Number.isInteger(v.minutes) && v.minutes >= 0 && v.minutes <= 14400, '分钟须为 0–14400 的整数');
      }
    },
  },
};

function validate(spec, input, old, id) {
  const { version, confirm, ...changes } = fields(input, [...Object.keys(spec.text), ...spec.required,
    ...spec.common, ...(old ? ['version', ...(spec.edit || [])] : spec.create || [])]);
  check(Object.keys(changes).length, '请填写记录字段');
  if (confirm !== undefined) check(typeof confirm === 'boolean', '确认参数无效');
  for (const [key, limit] of Object.entries(spec.text)) {
    if (!(key in changes)) continue;
    const text = changes[key];
    check(typeof text === 'string' && text.isWellFormed() && !text.includes('\0') &&
      [...text.trim()].length <= limit, key + ' 须为最多 ' + limit + ' 字的文本');
    changes[key] = text.trim();
  }
  for (const key of ['occurred_time', 'due_time']) {
    if (key in changes) check(typeof changes[key] === 'string' &&
      /^(?:([01]\d|2[0-3]):[0-5]\d)?$/.test(changes[key]), '时刻须为 HH:MM');
  }
  const next = { ...old, ...changes };
  for (const key of spec.required) check(next[key], key + ' 必填');
  if ('status' in changes) {
    check(spec.states.includes(next.status), '状态无效');
    if (old.status !== next.status) changes.done_at = next.status === 'done'
      ? db.prepare("SELECT datetime('now','+8 hours')").pluck().get() : '';
  }
  spec.validate(next, changes, old, id);
  return changes;
}

for (const [table, spec] of Object.entries(records)) {
  const path = '/cases/:id/' + table;
  const view = spec.view || (row => row);
  const find = (id, recordId) => {
    const row = db.prepare('SELECT * FROM ' + table + ' WHERE case_id=? AND id=?').get(id, caseId(recordId));
    if (!row) throw identityError(404, 'record_not_found', '本案记录不存在');
    return row;
  };
  router.get(path, caseRead, handled((req, res) => {
    const id = existingCase(req.params.id, req.user);
    res.json(db.prepare('SELECT * FROM ' + table + ' WHERE case_id=? ORDER BY ' + spec.order).all(id).map(view));
  }));
  router.post(path, caseWritePermission, writeCaseRoute((req, actor, id) => {
    const values = validate(spec, req.body, null, id);
    const keys = Object.keys(values);
    const row = db.prepare(`INSERT INTO ${table}(case_id,${keys.join(',')}) VALUES(?,${keys.map(() => '?')}) RETURNING *`)
      .get(id, ...Object.values(values));
    audit(actor, 'create', spec.entity, row.id);
    if (table !== 'events') return view(row);
    const c = db.prepare('SELECT * FROM cases WHERE id=?').get(id);
    return { ...row, derived: deriveForEvent(row, c, actor), precondition_suggestion: suggestPrecondition(row.type, c) };
  }));
  router.patch(path + '/:recordId', caseWritePermission, writeCaseRoute((req, actor, id) => {
    const old = find(id, req.params.recordId);
    requireVersion(req.body?.version, old);
    const values = validate(spec, req.body, old, id);
    let preview;
    if (table === 'events') {
      const next = { ...old, ...values };
      if (old.occurred_on !== next.occurred_on || old.service_method !== next.service_method) {
        preview = recalcPreview(next, next.occurred_on);
        for (const d of db.prepare("SELECT id,name,due_on FROM deadlines WHERE case_id=? AND trigger_event_id=? AND rule_id=''").all(id, old.id)) {
          preview.excluded.push({ ...d, reason: '手工登记' });
        }
        if ((preview.recalc.length || preview.excluded.length) && req.body.confirm !== true) {
          return { needs_confirm: true, event: next, ...preview };
        }
      }
    }
    const sets = Object.keys(values).map(key => key + '=?');
    const row = db.prepare(`UPDATE ${table} SET ${sets.join(',')},version=version+1 WHERE case_id=? AND id=? RETURNING *`)
      .get(...Object.values(values), id, old.id);
    if (preview) applyRecalc(preview, actor);
    audit(actor, 'update', spec.entity, row.id);
    return view(row);
  }));
  router.delete(path + '/:recordId', caseWritePermission, writeCaseRoute((req, actor, id) => {
    const row = find(id, req.params.recordId);
    const input = fields(req.body ?? {}, ['version']);
    const version = typeof req.query.version === 'string' && /^\d+$/.test(req.query.version)
      ? Number(req.query.version) : undefined;
    requireVersion('version' in input ? input.version : version, row);
    if (spec.unlink) {
      const [child, key] = spec.unlink;
      const linked = db.prepare(`UPDATE ${child} SET ${key}=NULL, version=version+1 WHERE ${key}=? AND case_id=? RETURNING id`).all(row.id, id);
      for (const item of linked) audit(actor, 'update', records[child].entity, item.id, key + ' cleared');
    }
    db.prepare('DELETE FROM ' + table + ' WHERE case_id=? AND id=?').run(id, row.id);
    audit(actor, 'delete', spec.entity, row.id);
    return { ok: true };
  }));
}

export default router;
