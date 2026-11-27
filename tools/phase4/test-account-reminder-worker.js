import assert from 'node:assert/strict';

process.env.DB_PATH = ':memory:';
const { db } = await import('../../src/db.js');
const { createAccountReminderWorker } = await import('../../src/lib/account-reminder-worker.js');
function add(sql, ...args) { return db.prepare(sql).run(...args).lastInsertRowid; }
function scalar(sql, ...args) { return db.prepare(sql).pluck().get(...args); }

const users = [['a','admin'], ['b','editor'], ['c','viewer']];
for (const [id, role] of users) {
  add(`INSERT INTO users(id,username,username_normalized,display_name,password_hash,role_key,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?)`, id, id, id, id, 'unused-test-hash', role, '', '');
}
const c = add("INSERT INTO cases(name,folder_path) VALUES('合成案件','合成文件夹')");
const event = add("INSERT INTO events(case_id,type,occurred_on,occurred_time) VALUES(?,'hearing','2099-11-03','10:00')", c);
const setting = db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('remind_hearing_eve_time',?)");
const manual = add(`INSERT INTO reminders(origin,case_id,title,fire_at,created_at,updated_at) VALUES('manual',?,'手动','2099-11-04T01:00:00.000Z','','')`, c);
const auto = add(`INSERT INTO reminders(origin,source_type,source_id,tier,case_id,title,fire_at,created_at,updated_at)
  VALUES('auto','event',?,'hearing_eve',?,'旧默认','2099-11-02T10:00:00.000Z','','')`, event, c);
const old = add(`INSERT INTO reminder_deliveries(reminder_id,reminder_version,channel,delivery_key,status,attempted_at,acked_at,updated_at)
  VALUES(?,0,'inapp','legacy','shown','2099-01-01','2099-01-02','2099-01-02')`, auto);

let clock = '2099-11-02T03:59:59.000Z';
const worker = createAccountReminderWorker({ db, now: () => new Date(clock) });
const seen = [];
worker.events.on('delivery', row => seen.push(row));
const step = value => { clock = value; worker.tick(); };
const count = id => scalar('SELECT count(*) FROM reminder_deliveries WHERE reminder_id=? AND user_id IS NOT NULL', id);
assert.equal(scalar('SELECT count(*) FROM reminder_receipts'), 0);
worker.tick();
assert.equal(scalar('SELECT fire_at FROM reminders WHERE id=?', auto), '2099-11-02T04:00:00.000Z');
assert.equal(count(auto), 0);
step('2099-11-02T04:00:00.000Z');
assert.deepEqual(seen.map(r => r.userId), ['a', 'b', 'c']);
assert.equal(scalar("SELECT count(*) FROM reminder_deliveries WHERE reminder_id=? AND status='delivered'", auto), 3);
step('2099-11-02T10:00:00.000Z');
assert.equal(count(auto), 3);
assert.equal(scalar('SELECT acked_at FROM reminder_deliveries WHERE id=?', old), '2099-01-02');
assert.equal(scalar('SELECT user_id FROM reminder_deliveries WHERE id=?', old), null);

const custom = add("INSERT INTO events(case_id,type,occurred_on) VALUES(?,'hearing','2099-11-05')", c);
setting.run('18:00');
worker.tick();
assert.equal(scalar("SELECT fire_at FROM reminders WHERE source_id=? AND tier='hearing_eve'", custom), '2099-11-04T10:00:00.000Z');
db.prepare('UPDATE users SET active=0 WHERE id=?').run('b');
const checkpoint = scalar('SELECT checked_at FROM reminder_checkpoint');
db.exec("CREATE TEMP TRIGGER fail_receipt BEFORE INSERT ON reminder_receipts BEGIN SELECT RAISE(ABORT,'test rollback'); END;");
assert.throws(() => step('2099-11-07T10:00:00.000Z'), /test rollback/);
assert.equal(scalar('SELECT checked_at FROM reminder_checkpoint'), checkpoint);
assert.equal(count(manual), 0);
db.exec('DROP TRIGGER fail_receipt');
const restarted = createAccountReminderWorker({ db, now: () => new Date(clock) });
restarted.tick();
assert.equal(count(manual), 2);
assert.equal(scalar("SELECT count(*) FROM reminder_deliveries WHERE reminder_id=? AND status='late'", manual), 2);
const customNotice = db.prepare("SELECT * FROM reminder_deliveries WHERE user_id='c' AND planned_at='2099-11-04T10:00:00.000Z'").get();
assert.equal(customNotice.status, 'late');
assert.equal(customNotice.attempted_at, clock);
db.prepare('UPDATE users SET active=1 WHERE id=?').run('b');
restarted.tick();
step('2099-11-06T10:00:00.000Z');
assert.equal(count(manual), 2);
assert.equal(scalar('SELECT checked_at FROM reminder_checkpoint'), '2099-11-07T10:00:00.000Z');

db.prepare("UPDATE events SET occurred_on='2099-11-09' WHERE id=?").run(custom);
step('2099-11-08T09:59:59.000Z');
step('2099-11-08T10:00:00.000Z');
assert.equal(scalar("SELECT count(*) FROM reminder_deliveries WHERE planned_at='2099-11-08T10:00:00.000Z'"), 3);
assert.equal(scalar('SELECT planned_at FROM reminder_deliveries WHERE id=?', customNotice.id), customNotice.planned_at);
db.prepare("UPDATE cases SET status='closed' WHERE id=?").run(c);
step('2099-11-09T10:00:00.000Z');
assert.equal(scalar("SELECT count(*) FROM reminders WHERE case_id=? AND status='scheduled'", c), 0);
assert.deepEqual(db.pragma('foreign_key_check'), []);
db.close();
console.log('Phase 4 reminders passed: default migration, explicit 18:00, persistent catch-up, rollback, active users, clock reversal, reschedule and legacy preservation');
