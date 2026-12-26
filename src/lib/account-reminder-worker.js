import { canAccessCase } from './case-scope.js';
import { EventEmitter } from 'node:events';
import { db as defaultDb } from '../db.js';
import { createReminderWorker } from './reminder-worker.js';

export function createAccountReminderWorker({ db = defaultDb, now = () => new Date(), pollSeconds = 30, shouldScan = () => true } = {}) {
  const events = new EventEmitter();
  const planner = createReminderWorker({ db, now });
  let timer;
  let streamsClosed = false;

  const hasScope = db.pragma('table_info(users)').some(column => column.name === 'data_scope');
  const userFields = hasScope ? 'id,role_key,data_scope,scope_subsidiary,scope_department' : 'id';
  const caseFields = hasScope ? ',c.subsidiary,c.department' : '';
  const scan = db.transaction((stamp) => {
    const users = db.prepare(`SELECT ${userFields} FROM users WHERE active=1 ORDER BY id`).all();
    if (!users.length) return [];
    const checkpoint = db.prepare('SELECT checked_at FROM reminder_checkpoint WHERE id=1').get()?.checked_at;
    const oldest = db.prepare("SELECT MIN(fire_at) AS fire_at FROM reminders WHERE status='scheduled' AND origin='auto'").get().fire_at;
    // Retain previously planned valid items, including eve reminders moved to noon on first startup.
    const retained = oldest && new Date(Date.parse(oldest) - 86_400_000).toISOString();
    const since = [stamp, checkpoint, retained].filter(Boolean).sort()[0];
    planner.syncCase(null, { since, stamp, auditChanges: true });

    const due = db.prepare(`SELECT r.*${caseFields} FROM reminders r LEFT JOIN cases c ON c.id=r.case_id
      WHERE r.fire_at<=? AND r.status='scheduled' AND (r.case_id IS NULL OR c.status='active')
      ORDER BY r.fire_at,r.id`).all(stamp);
    const insert = db.prepare(`INSERT INTO reminder_deliveries
      (reminder_id,reminder_version,channel,delivery_key,status,detail,attempted_at,updated_at,user_id,planned_at,case_id,title,body)
      VALUES (?,?,'inapp',?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(delivery_key) DO NOTHING`);
    const receipt = db.prepare('INSERT INTO reminder_receipts(delivery_id,user_id,received_at) VALUES (?,?,?)');
    const finalize = db.prepare("UPDATE reminders SET status='fired',fired_at=?,updated_at=? WHERE id=?");
    const notify = [];
    for (const row of due) {
      const late = (checkpoint && Date.parse(stamp) - Date.parse(checkpoint) > pollSeconds * 2000
        && row.fire_at < stamp) || Date.parse(stamp) - Date.parse(row.fire_at) > pollSeconds * 2000;
      for (const user of users) {
        if (row.case_id != null && !canAccessCase(user, row)) continue;
        const userId = user.id;
        const key = JSON.stringify(['account', row.id, row.version, userId, 'inapp']);
        const result = insert.run(row.id, row.version, key, late ? 'late' : 'delivered', late ? 'catchup' : '',
          stamp, stamp, userId, row.fire_at, row.case_id, row.title, row.body);
        if (!result.changes) continue;
        receipt.run(result.lastInsertRowid, userId, stamp);
        notify.push({ id: result.lastInsertRowid, userId });
      }
      finalize.run(stamp, stamp, row.id);
    }
    // The inbox is durable before SSE. A rollback cannot advance the cursor or publish events.
    db.prepare(`INSERT INTO reminder_checkpoint(id,checked_at) VALUES(1,?)
      ON CONFLICT(id) DO UPDATE SET checked_at=MAX(checked_at,excluded.checked_at)`).run(stamp);
    return notify;
  });

  function tick() {
    for (const delivery of scan.immediate(now().toISOString())) events.emit('delivery', delivery);
  }

  function poll() {
    try { if (shouldScan()) tick(); } catch (error) { console.error('account reminder scan:', error.code || error.name); }
  }

  return {
    events, tick,
    start() {
      if (timer || streamsClosed) return;
      poll();
      timer = setInterval(poll, pollSeconds * 1000);
      timer.unref();
    },
    stop() {
      clearInterval(timer);
      timer = undefined;
      streamsClosed = true;
      events.emit('shutdown');
    },
  };
}
