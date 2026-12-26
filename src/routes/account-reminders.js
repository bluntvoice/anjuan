import { Router } from 'express';
import { audit, db, withChangeContext } from '../db.js';
import { caseScopeSql } from '../lib/case-scope.js';
import { identity } from '../lib/identity.js';
import { identityError } from '../lib/identity-service.js';
import { beijingToUtcIso, resolveReminderSettings, utcIsoToBeijing } from '../lib/reminder-plan.js';
import { parseCookies } from '../middleware/auth.js';
import { existingCase, caseFields, caseId, caseRead, caseWritePermission, writeCaseRoute } from '../middleware/phase2-http.js';
import { fields, handled } from './auth.js';
import { requireVersion } from '../lib/phase2-access.js';

const defaults = resolveReminderSettings();
const settingKeys = Object.keys(defaults);
const readSettings = () => resolveReminderSettings(db.prepare("SELECT key,value FROM settings WHERE key LIKE 'remind_%'").all());
const columns = `d.id,d.reminder_id,d.reminder_version,d.channel,d.status,d.planned_at,d.attempted_at AS delivered_at,
  d.title,d.body,d.case_id,c.name AS case_name,r.received_at,r.shown_at,r.read_at`;

function inbox(user, select = columns) {
  const { clause, params } = caseScopeSql(user);
  const sql = `SELECT ${select}
  FROM reminder_deliveries d JOIN reminder_receipts r ON r.delivery_id=d.id AND r.user_id=d.user_id
  LEFT JOIN cases c ON c.id=d.case_id
  WHERE d.user_id=? AND (d.case_id IS NULL OR (${clause}))`;
  return { sql, args: [user.id, ...params] };
}

function notification(user, id) {
  const { sql, args } = inbox(user);
  const row = db.prepare(sql + ' AND d.id=?').get(...args, id);
  if (!row) throw identityError(404, 'notification_not_found', '通知不存在');
  return row;
}

function admin(req, res, next) {
  if (req.user.role_key !== 'admin') return res.status(403).json({ code: 'system_forbidden', error: '此操作仅限管理员' });
  next();
}

function audited(req, work) {
  const user = identity.session(parseCookies(req).anjian_sess)?.user;
  if (!user || user.id !== req.user.id) throw identityError(401, 'unauthorized', '请先登录');
  return withChangeContext({ actor: user.id, authenticatedUser: user, requestId: req.requestId }, () => work(user.id, user));
}

function reminderTime(value) {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/u.exec(value);
  try {
    if (match) return beijingToUtcIso(match[1], match[2]);
  } catch { /* Return a field-level error. */ }
  throw identityError(400, 'reminder_time_invalid', '请输入北京时间');
}

function caseReminder(rawCase, rawId) {
  const row = db.prepare("SELECT * FROM reminders WHERE id=? AND case_id=? AND origin='manual'").get(caseId(rawId), caseId(rawCase));
  if (!row) throw identityError(404, 'reminder_not_found', '手动提醒不存在');
  if (row.status !== 'scheduled') throw identityError(409, 'reminder_immutable', '提醒已处理，请另行设置');
  return row;
}

export function createAccountRemindersRouter(worker) {
  const router = Router();
  const streams = new Map();
  function publish({ id, userId }) {
    for (const res of streams.get(userId) || []) {
      if (!res.destroyed && !res.writableEnded) res.write(`event: reminder\ndata: ${JSON.stringify({ id })}\n\n`);
    }
  }
  worker.events.on('delivery', publish);
  worker.events.once('shutdown', () => {
    worker.events.off('delivery', publish);
    for (const responses of streams.values()) for (const res of responses) res.end();
    streams.clear();
  });

  router.get('/notifications', handled((req, res) => {
    const before = req.query.before === undefined ? null : caseId(req.query.before);
    const limit = req.query.limit === undefined ? 30 : Math.min(100, caseId(req.query.limit));
    const { sql, args } = inbox(req.user);
    res.json(db.prepare(sql + ' AND (? IS NULL OR d.id<?) ORDER BY d.id DESC LIMIT ?')
      .all(...args, before, before, limit));
  }));
  router.get('/notifications/status', handled((req, res) => {
    const { sql, args } = inbox(req.user, 'count(*) AS n');
    const unread = db.prepare(sql + ' AND r.read_at IS NULL').get(...args).n;
    const { clause, params } = caseScopeSql(req.user);
    const { date, time } = utcIsoToBeijing(new Date().toISOString());
    const overdue = db.prepare(`SELECT count(*) AS n FROM (
      SELECT d.id FROM deadlines d JOIN cases c ON c.id=d.case_id
        WHERE ${clause} AND c.status='active' AND d.status='pending' AND d.review_status='confirmed' AND d.advisory=0 AND d.due_on < ?
      UNION ALL
      SELECT t.id FROM tasks t JOIN cases c ON c.id=t.case_id WHERE ${clause} AND c.status='active' AND t.status='open' AND t.due_on<>''
        AND (t.due_on < ? OR (t.due_on=? AND t.due_time<>'' AND t.due_time < ?))
    )`).get(...params, date, ...params, date, date, time).n;
    res.json({ unread, overdue, enabled: readSettings().remind_enabled === 'true' });
  }));
  router.get('/notifications/stream', (req, res) => {
    const userId = req.user.id;
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    if (!streams.has(userId)) streams.set(userId, new Set());
    const responses = streams.get(userId);
    responses.add(res);
    const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 20_000);
    heartbeat.unref();
    res.once('close', () => {
      clearInterval(heartbeat);
      responses.delete(res);
      if (!responses.size) streams.delete(userId);
    });
    const { sql, args } = inbox(req.user, 'd.id AS delivery_id');
    const pending = db.prepare(sql + ' AND r.shown_at IS NULL ORDER BY d.id DESC LIMIT 100');
    for (const row of pending.all(...args).reverse()) {
      res.write(`event: reminder\ndata: ${JSON.stringify({ id: row.delivery_id })}\n\n`);
    }
  });
  router.get('/notifications/:deliveryId', handled((req, res) => {
    res.json(notification(req.user, caseId(req.params.deliveryId)));
  }));

  function mark(req, res, column, action) {
    const id = req.params.deliveryId === undefined ? null : caseId(req.params.deliveryId);
    fields(req.body ?? {}, []);
    const stamp = new Date().toISOString();
    const changed = audited(req, (actor, user) => {
      if (id !== null) notification(user, id);
      const { sql, args } = inbox(user, 'd.id');
      const result = db.prepare(`UPDATE reminder_receipts SET ${column}=? WHERE user_id=?
        AND ${column} IS NULL AND delivery_id IN (${sql} AND (? IS NULL OR d.id=?))`).run(stamp, actor, ...args, id, id);
      if (result.changes) audit(actor, action, 'notification', id, String(result.changes));
      return result.changes;
    });
    res.json({ changed });
  }
  router.post('/notifications/read-all', handled((req, res) => mark(req, res, 'read_at', 'read_all')));
  router.post('/notifications/:deliveryId/shown', handled((req, res) => mark(req, res, 'shown_at', 'show')));
  router.post('/notifications/:deliveryId/read', handled((req, res) => mark(req, res, 'read_at', 'read')));

  router.get('/reminder-settings', admin, handled((_req, res) => res.json({ settings: readSettings(), defaults })));
  router.put('/reminder-settings', admin, handled((req, res) => {
    const updates = fields(req.body, [...settingKeys, 'reset']);
    const reset = updates.reset === true && Object.keys(updates).length === 1;
    const keys = Object.keys(updates);
    if (!reset && (Object.hasOwn(updates, 'reset') || !keys.length ||
      keys.some(key => typeof updates[key] !== 'string' || resolveReminderSettings(updates)[key] !== updates[key]))) {
      throw identityError(400, 'reminder_settings_invalid', '提醒配置不正确');
    }
    audited(req, actor => {
      const put = db.prepare('INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
      const remove = db.prepare('DELETE FROM settings WHERE key=?');
      for (const key of reset ? settingKeys : keys) {
        if (reset) remove.run(key);
        else put.run(key, updates[key]);
      }
      audit(actor, reset ? 'reset' : 'update', 'reminder-settings', null, (reset ? settingKeys : keys).join(','));
    });
    res.json({ settings: readSettings(), defaults });
  }));

  router.get('/cases/:id/reminders', caseRead, handled((req, res) => {
    res.json(db.prepare(`SELECT id,title,body,fire_at,status,origin,version FROM reminders
      WHERE case_id=? AND status='scheduled' ORDER BY fire_at,id`).all(existingCase(req.params.id, req.user)));
  }));
  const manualFields = ['title', 'body', 'fire_at_local'];
  function titleOf(value) {
    const title = value?.trim();
    if (!title || title.length > 160) throw identityError(400, 'reminder_title_invalid', '请输入 1 至 160 字的提醒标题');
    return title;
  }
  router.post('/cases/:id/reminders', caseWritePermission, writeCaseRoute((req, actor, id) => {
    const input = caseFields(req.body, manualFields);
    if (!db.prepare("SELECT 1 FROM cases WHERE id=? AND status='active'").get(id)) {
      throw identityError(404, 'case_not_found', '进行中的案件不存在');
    }
    const stamp = new Date().toISOString();
    const result = db.prepare(`INSERT INTO reminders(origin,case_id,title,body,fire_at,created_at,updated_at)
      VALUES ('manual',?,?,?,?,?,?)`).run(id, titleOf(input.title), input.body || '', reminderTime(input.fire_at_local), stamp, stamp);
    audit(actor, 'create', 'reminder', result.lastInsertRowid);
    return { id: result.lastInsertRowid, version: 1 };
  }));
  router.patch('/cases/:id/reminders/:reminderId', caseWritePermission, writeCaseRoute((req, actor, id) => {
    const row = caseReminder(id, req.params.reminderId);
    const input = caseFields(req.body, [...manualFields, 'version'], ['version']);
    requireVersion(input.version, row);
    db.prepare('UPDATE reminders SET title=?,body=?,fire_at=?,version=version+1,updated_at=? WHERE id=?')
      .run(Object.hasOwn(input, 'title') ? titleOf(input.title) : row.title, input.body ?? row.body,
        input.fire_at_local === undefined ? row.fire_at : reminderTime(input.fire_at_local), new Date().toISOString(), row.id);
    audit(actor, 'update', 'reminder', row.id);
    return { id: row.id, version: row.version + 1 };
  }));
  router.post('/cases/:id/reminders/:reminderId/cancel', caseWritePermission, writeCaseRoute((req, actor, id) => {
    const row = caseReminder(id, req.params.reminderId);
    requireVersion(fields(req.body, ['version']).version, row);
    db.prepare("UPDATE reminders SET status='cancelled',status_reason='user_cancelled',version=version+1,updated_at=? WHERE id=?")
      .run(new Date().toISOString(), row.id);
    audit(actor, 'cancel', 'reminder', row.id);
    return { id: row.id, version: row.version + 1 };
  }));
  return router;
}
