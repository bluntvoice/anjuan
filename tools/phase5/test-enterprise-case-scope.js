import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import Database from 'better-sqlite3';
import { startIdentityServer } from '../phase1/http-fixture.js';
import { TestResources, bounded } from '../phase1/test-resources.js';
import { runLocalMigrations } from '../../src/lib/local-migrations.js';
import { addDays, todayCN } from '../../src/lib/dates.js';
import { canAccessCase, caseScopeSql, enforceScopedCaseWrite, normalizeAttributionValue } from '../../src/lib/case-scope.js';

const resources = new TestResources(import.meta.url);
const root = resources.directory(fs.mkdtempSync(path.join(os.tmpdir(), 'anjuan-scope-')));
const folder = name => {
  const dir = path.join(root, name);
  fs.mkdirSync(dir);
  return dir;
};
const password = crypto.randomBytes(12).toString('base64');
const scopeA = { data_scope: 'scoped', scope_subsidiary: '公司A' };
const scopeA1 = { ...scopeA, scope_department: '部门1' };
const fields = ['subsidiary', 'department', 'inhouse_lead', 'external_counsel'];
const sorted = rows => rows.map(row => row.case_id ?? row.id).sort((a, b) => a - b);
let failure;

function migrationAndPolicy() {
  const db = resources.database(new Database(':memory:'));
  const src = path.resolve(import.meta.dirname, '../../src');
  const files = name => fs.readdirSync(path.join(src, name)).filter(file => file.endsWith('.sql')).sort();
  for (const name of files('migrations')) db.exec(fs.readFileSync(path.join(src, 'migrations', name), 'utf8'));
  db.pragma('user_version = 32');
  const directory = folder('migrations');
  const migration = '006_case_scope_and_attribution.sql';
  for (const name of files('local-migrations').filter(name => name < migration)) {
    fs.copyFileSync(path.join(src, 'local-migrations', name), path.join(directory, name));
  }
  runLocalMigrations(db, { directory });
  db.exec("INSERT INTO cases(name) VALUES('旧案')");
  db.exec("INSERT INTO users(id,username,username_normalized,display_name,password_hash,role_key,created_at,updated_at) VALUES('old','old','old','old','unused','viewer','','')");
  const sql = fs.readFileSync(path.join(src, 'local-migrations', migration), 'utf8');
  fs.writeFileSync(path.join(directory, migration), sql + '\nINSERT INTO missing_scope_table VALUES(1);', 'utf8');
  assert.throws(() => runLocalMigrations(db, { directory }), /missing_scope_table/);
  assert(!db.pragma('table_info(cases)').some(col => fields.includes(col.name)));
  assert(!db.pragma('table_info(users)').some(col => col.name === 'data_scope'));
  assert(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='case_field_options'").get());
  assert(!db.prepare('SELECT 1 FROM local_schema_migrations WHERE id=?').get(migration));
  assert.deepEqual(runLocalMigrations(db), [migration, '007_enterprise_p0_p1.sql', '008_fact_chronology.sql', '009_multi_currency.sql', '010_case_claims_and_attribution_date.sql', '011_case_finance_multi_currency.sql', '012_case_disposition_items.sql']);
  assert.deepEqual(runLocalMigrations(db), []);
  assert.equal(db.pragma('user_version', { simple: true }), 32);
  const legacy = db.prepare('SELECT * FROM cases').get();
  assert.deepEqual(fields.map(field => legacy[field]), ['', '', '', '']);
  const old = db.prepare('SELECT data_scope,scope_subsidiary,scope_department FROM users').get();
  assert.deepEqual(old, { data_scope: 'all', scope_subsidiary: '', scope_department: '' });
  assert.throws(() => db.exec("UPDATE users SET data_scope='invalid'"), /CHECK/);
  assert.throws(() => db.exec("INSERT INTO case_field_options(field_key,value) VALUES('unknown','x')"), /CHECK/);
  for (const invalid of [42, null, '\ud800', 'a\n', 'b\x7f', '字'.repeat(101)]) {
    assert.throws(() => normalizeAttributionValue(invalid, '归属'), { status: 400 });
  }
  assert.equal(normalizeAttributionValue('  ' + '😀'.repeat(100) + ' ', '归属'), '😀'.repeat(100));
  db.exec("INSERT INTO cases(name,subsidiary,department) VALUES('甲','公司A','部门1'),('乙','公司a','部门1'),('丙','公司A','部门2')");
  const dept = { role_key: 'editor', data_scope: 'scoped', scope_department: '部门1' };
  const malformed = { data_scope: 'scoped', scope_department: '  ' };
  assert.deepEqual(caseScopeSql(malformed), { clause: '1=0', params: [] });
  assert.deepEqual(caseScopeSql(old), { clause: '1=1', params: [] });
  assert.equal(canAccessCase(old, null), false);
  const rows = db.prepare('SELECT * FROM cases ORDER BY id').all();
  for (const [user, expected] of [[null, []], [malformed, []], [scopeA, [2, 4]], [scopeA1, [2]], [dept, [2, 3]],
    [old, [1, 2, 3, 4]], [{ ...scopeA, role_key: 'admin' }, [1, 2, 3, 4]]]) {
    const { clause, params } = caseScopeSql(user, 'x');
    assert.deepEqual(db.prepare('SELECT id FROM cases x WHERE ' + clause + ' ORDER BY id').pluck().all(...params), expected);
    assert.deepEqual(sorted(rows.filter(row => canAccessCase(user, row))), expected);
  }
  assert.deepEqual(enforceScopedCaseWrite(dept, {}), { department: '部门1' });
  assert.throws(() => enforceScopedCaseWrite(dept, { department: '' }, rows[1]), { code: 'case_scope_forbidden' });
  assert.throws(() => enforceScopedCaseWrite(malformed, {}), { code: 'case_scope_forbidden' });
  db.close();
}

async function stream(server, account) {
  const controller = new AbortController();
  resources.cleanup('notification stream', () => controller.abort());
  const response = await fetch(server.address + '/api/notifications/stream', {
    headers: { Cookie: account.cookie }, signal: controller.signal,
  });
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  return {
    async next() {
      while (!buffer.includes('\n\n')) {
        const chunk = await bounded(reader.read(), 'SSE notification', 10000);
        assert(!chunk.done);
        buffer += decoder.decode(chunk.value, { stream: true });
      }
      const end = buffer.indexOf('\n\n');
      const event = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      assert.match(event, /^event: reminder\ndata: /);
      return JSON.parse(event.split('data: ')[1]).id;
    },
    async closed() {
      assert.equal(buffer, '');
      const done = await bounded(reader.read().then(chunk => chunk.done, () => true), 'scope revocation');
      assert.equal(done, true);
    },
  };
}

async function integration() {
  const live = folder('live');
  const server = await startIdentityServer({ database: path.join(live, 'anjian.db'),
    filesRoot: path.join(live, '案件夹'), reminderPollSeconds: 1 });
  resources.directory(server.root);
  resources.cleanup('scope backend', () => server.stop(), 20);
  const db = resources.database(new Database(server.database, { fileMustExist: true }));
  async function api(account, route, method = 'GET', body, status = 200, code) {
    const result = await server.request('/api' + route, { method, cookie: account?.cookie, body });
    assert.equal(result.status, status, [account?.user?.username, method, route, result.status, result.json?.code].join(' '));
    if (code) assert.equal(result.json?.code, code);
    return result.json;
  }
  async function login(username) {
    const res = await server.request('/api/login', { method: 'POST', body: { username, password } });
    assert.equal(res.status, 200);
    return { cookie: res.cookie, user: res.json.user };
  }
  const boot = await server.request('/api/bootstrap/initialize', { method: 'POST',
    headers: { 'X-Anjuan-Bootstrap': server.key }, body: { username: 'ScopeAdmin', password } });
  assert.equal(boot.status, 201);
  const admin = await login('ScopeAdmin');
  const createUser = async (username, role_key, scope = {}) => {
    await api(admin, '/users', 'POST', { username, password, role_key, ...scope }, 201);
    return login(username);
  };
  for (const [role_key, scope, code] of [['admin', scopeA, 'user_scope_invalid'],
    ['editor', { data_scope: 'scoped', scope_department: ' ' }, 'user_scope_required'],
    ['viewer', { data_scope: 'invalid' }, 'user_scope_invalid']]) {
    await api(admin, '/users', 'POST', { username: 'Invalid', password, role_key, ...scope }, 400, code);
  }
  const group = await createUser('GroupLegal', 'editor', { scope_department: '清空' });
  const local = await createUser('LocalLegal', 'editor', { ...scopeA, scope_subsidiary: ' 公司A ' });
  const reader = await createUser('Department', 'viewer', scopeA1);
  const leader = await createUser('Leader', 'viewer');
  const accounts = [admin, group, local, reader, leader];
  const globals = [admin, group, leader];
  assert.equal(group.user.scope_department, '');
  assert.equal(leader.user.data_scope, 'all');
  assert.equal(local.user.scope_subsidiary, '公司A');
  const options = async user => (await api(user, '/case-options')).case_field_options;
  assert.deepEqual((await options(admin)).department, ['部门1']);
  assert.deepEqual(db.prepare('SELECT value FROM case_field_options ORDER BY value').pluck().all(), ['公司A', '部门1']);
  await api(reader, '/auth/change-password', 'POST', { old_password: password, password, version: 1, data_scope: 'all' }, 400);
  await api(group, '/users', 'GET', undefined, 403);
  await api(admin, '/users/' + admin.user.id, 'PATCH', { version: admin.user.version, ...scopeA }, 400, 'user_scope_invalid');
  await api(admin, '/reminder-settings', 'PUT', { remind_enabled: 'false' });

  const create = (account, name, data = {}) => api(account, '/cases', 'POST', { name, ...data }, 201);
  const route = c => '/cases/' + c.id;
  const legacy = await create(group, '未归属');
  await api(group, route(legacy), 'PATCH', { version: legacy.version, note: '补充' });
  const first = await create(local, '甲案', { department: ' 部门1 ', inhouse_lead: '旧法务', external_counsel: '旧律师' });
  assert.equal(first.subsidiary, '公司A');
  const a1 = await api(local, route(first), 'PATCH', { version: first.version, inhouse_lead: ' 法务甲 ', external_counsel: '律师甲' });
  const a2 = await create(local, '乙案', { subsidiary: '', department: '部门2', inhouse_lead: '法务乙' });
  const initialB = await create(admin, '丙案', { subsidiary: '原公司', department: '原部门' });
  const b = await api(group, route(initialB), 'PATCH', { version: initialB.version, subsidiary: '公司B', department: '部门3',
    inhouse_lead: '法务丙', external_counsel: '律师丙' });
  const allCases = [legacy, a1, a2, b];
  const denied = (account, path, method = 'GET', body) => api(account, path, method, body, 403, 'case_scope_forbidden');
  await denied(local, '/cases', 'POST', { name: '越权', subsidiary: '公司B' });
  for (const subsidiary of ['公司B', '', '公司a']) {
    await denied(local, route(a1), 'PATCH', { version: a1.version, subsidiary, department: '越权部门' });
  }
  await denied(local, route(b), 'PATCH', { version: b.version, subsidiary: '公司A' });
  await api(local, '/cases', 'POST', { name: '非法输入', external_counsel: 'a\nb' }, 400);
  const globalOptions = await options(group);
  for (const key of fields) {
    assert(globalOptions[key].includes(b[key]));
    assert(globalOptions[key].includes(a1[key]));
    assert.deepEqual(globalOptions[key], db.prepare('SELECT value FROM case_field_options WHERE field_key=? ORDER BY value').pluck().all(key));
    for (const filter of [key, 'q']) {
      const search = '/cases?' + new URLSearchParams({ [filter]: b[key] });
      assert.deepEqual(sorted(await api(group, search)), [b.id]);
      assert.deepEqual(await api(local, search), []);
    }
  }
  assert(globalOptions.subsidiary.includes('原公司') && globalOptions.department.includes('原部门'));
  assert(!globalOptions.department.includes('越权部门'));
  assert.deepEqual(await options(local), { law_firm: [], subsidiary: ['公司A'], department: ['部门1', '部门2'],
    inhouse_lead: ['旧法务', '法务乙', '法务甲'].sort(), external_counsel: ['旧律师', '律师甲'].sort() });
  assert.deepEqual(await options(reader), { law_firm: [], subsidiary: ['公司A'], department: ['部门1'], inhouse_lead: ['法务甲'], external_counsel: ['律师甲'] });

  for (const suffix of ['contacts', 'facts', 'fees', 'expenses', 'reminders', 'audit', 'files', 'file', 'files/events', 'files/sig']) {
    await denied(local, route(b) + '/' + suffix);
  }
  await api(local, route(b) + '/file', 'HEAD', undefined, 403);
  await api(local, route(a1) + '/files/sig');
  await api(local, route(a1) + '/contacts', 'POST', { name: '甲联系人', role: '其他' }, 201);
  assert.equal((await api(reader, route(a1) + '/contacts')).length, 1);
  for (const account of [local, reader, leader]) {
    const base = route(account === local ? b : a1);
    for (const suffix of ['contacts', 'facts', 'fees', 'expenses', 'reminders', 'attachments']) {
      await api(account, base + '/' + suffix, 'POST', {}, 403);
      if (suffix !== 'attachments') await api(account, base + '/' + suffix + '/1', 'PATCH', {}, 403);
    }
    await api(account, base + '/reminders/1/cancel', 'POST', { version: 1 }, 403);
    await api(account, base + '/files?name=test.txt', 'PUT', {}, 403);
    if (account !== local) {
      await api(account, '/cases', 'POST', { name: '只读' }, 403);
      await api(account, base, 'PATCH', { version: a1.version, note: '只读' }, 403);
    }
  }

  const today = todayCN();
  for (const c of allCases) {
    db.prepare("INSERT INTO tasks(case_id,title,due_on) VALUES(?, '待办', ?), (?, '未排期', '')").run(c.id, today, c.id);
    if (c === a2) continue;
    db.prepare("INSERT INTO events(case_id,type,occurred_on) VALUES(?,'hearing',?)").run(c.id, today);
    db.prepare("INSERT INTO deadlines(case_id,name,due_on,review_status) VALUES(?,'今日期限',?,'confirmed')").run(c.id, today);
  }
  db.prepare("INSERT INTO deadlines(case_id,name,due_on,review_status) VALUES(?,'逾期',?,'confirmed')").run(b.id, addDays(today, -1));
  db.prepare("INSERT INTO tasks(case_id,title,due_on) VALUES(?,'逾期',?)").run(b.id, addDays(today, -1));
  for (const account of accounts) {
    const visible = globals.includes(account) ? allCases : account === local ? [a1, a2] : [a1];
    assert.deepEqual(sorted(await api(account, '/cases')), sorted(visible));
    for (const c of allCases) {
      if (visible.includes(c)) assert.equal((await api(account, route(c))).case.id, c.id);
      else await denied(account, route(c));
    }
    const dashboard = await api(account, '/case-dashboard/today');
    const calendar = await api(account, '/case-dashboard/calendar?month=' + today.slice(0, 7));
    const scheduled = visible.filter(c => c !== a2);
    assert.equal(dashboard.counts.active_cases, visible.length);
    assert.equal(dashboard.counts.open_tasks, visible.length * 2 + Number(visible.includes(b)));
    assert.deepEqual(sorted(dashboard.no_deadline_cases), sorted(visible.filter(c => c === a2)));
    assert.deepEqual(sorted(dashboard.hearings), sorted(scheduled));
    assert.deepEqual(sorted(calendar.hearings), sorted(scheduled));
    assert.deepEqual(sorted(calendar.unplanned_tasks), sorted(visible));
    assert.deepEqual(sorted(dashboard.red), sorted([...scheduled, ...visible.filter(c => c === b)]));
    assert.deepEqual(sorted(dashboard.all_tasks), sorted([...visible, ...visible, ...visible.filter(c => c === b)]));
    const inMonth = visible.filter(c => c === b && addDays(today, -1).slice(0, 7) === today.slice(0, 7));
    assert.deepEqual(sorted(calendar.deadlines), sorted([...scheduled, ...inMonth]));
    assert.deepEqual(sorted(calendar.tasks), sorted([...visible, ...inMonth]));
    assert.equal((await api(account, '/notifications/status')).overdue, visible.includes(b) ? 2 : 0);
  }

  const streams = new Map();
  for (const account of accounts) streams.set(account, await stream(server, account));
  const remind = c => api(admin, route(c) + '/reminders', 'POST', {
    title: '合成通知' + c.name, fire_at_local: addDays(today, -1) + 'T09:00',
  }, 201);
  const noticeB = await remind(b);
  const bIds = new Map();
  for (const account of globals) {
    const id = await streams.get(account).next();
    bIds.set(account, id);
    assert.equal((await api(account, '/notifications/' + id)).reminder_id, noticeB.id);
  }
  const recipients = db.prepare('SELECT user_id FROM reminder_deliveries WHERE reminder_id=? ORDER BY user_id');
  assert.deepEqual(recipients.pluck().all(noticeB.id), globals.map(a => a.user.id).sort());
  for (const account of [reader, local]) {
    assert.deepEqual(await api(account, '/notifications'), []);
    assert.equal((await api(account, '/notifications/status')).unread, 0);
  }
  // A visible event is a deterministic boundary for the preceding, forbidden event.
  const noticeA = await remind(a1);
  const aIds = new Map();
  for (const account of accounts) {
    const id = await streams.get(account).next();
    aIds.set(account, id);
    assert.equal((await api(account, '/notifications/' + id)).reminder_id, noticeA.id);
  }

  const changed = (await api(admin, '/users/' + leader.user.id, 'PATCH', { version: leader.user.version, ...scopeA1 })).user;
  assert.equal(changed.session_version, leader.user.session_version + 1);
  assert.equal(changed.version, leader.user.version + 1);
  await streams.get(leader).closed();
  await api(leader, '/cases', 'GET', undefined, 401);
  assert.equal(db.prepare('SELECT count(*) FROM user_sessions WHERE user_id=?').pluck().get(leader.user.id), 0);
  const detail = JSON.parse(db.prepare("SELECT detail FROM audit_log WHERE target_user_id=? AND action='identity.user-update'").pluck().get(leader.user.id));
  for (const [key, value] of Object.entries(scopeA1)) assert.equal(detail[key], value);
  const restricted = await login(leader.user.username);
  const replay = await stream(server, restricted);
  assert.equal(await replay.next(), aIds.get(leader));
  assert.deepEqual(sorted(await api(restricted, '/notifications')), [a1.id]);
  const status = await api(restricted, '/notifications/status');
  assert.equal(status.unread, 1);
  assert.equal(status.overdue, 0);
  const hidden = '/notifications/' + bIds.get(leader);
  await api(restricted, hidden, 'GET', undefined, 404);
  for (const action of ['shown', 'read']) await api(restricted, hidden + '/' + action, 'POST', {}, 404);
  assert.equal((await api(restricted, '/notifications/read-all', 'POST', {})).changed, 1);
  assert.deepEqual(db.prepare('SELECT read_at,shown_at FROM reminder_receipts WHERE delivery_id=?').get(bIds.get(leader)),
    { read_at: null, shown_at: null });
  const moved = await api(admin, route(a1), 'PATCH', { version: a1.version, subsidiary: b.subsidiary });
  assert.deepEqual(await api(local, '/notifications'), []);
  assert.deepEqual((await options(local)).external_counsel, []);
  await api(admin, route(a1), 'PATCH', { version: moved.version, subsidiary: a1.subsidiary });
  const deptOnly = (await api(admin, '/users/' + changed.id, 'PATCH', { version: changed.version, scope_subsidiary: '' })).user;
  assert.equal(deptOnly.session_version, changed.session_version + 1);
  await replay.closed();
  const byDept = await login(changed.username);
  assert.deepEqual(sorted(await api(byDept, '/cases')), [a1.id]);
  assert.deepEqual((await options(byDept)).subsidiary, [a1.subsidiary]);
  const newDept = (await api(admin, '/users/' + changed.id, 'PATCH', { version: deptOnly.version, scope_department: '独立部门' })).user;
  assert.equal(newDept.session_version, deptOnly.session_version + 1);
  await api(byDept, '/auth/me', 'GET', undefined, 401);
  assert((await options(admin)).department.includes('独立部门'));

  const transfer = async (kind, body) => {
    const job = await api(admin, '/data-transfers/' + kind, 'POST', { request_key: crypto.randomUUID(), ...body }, 202);
    for (let i = 0; i < 200; i++) {
      const result = await api(admin, '/data-transfers/' + job.id);
      if (result.state !== 'running') {
        assert.equal(result.state, 'succeeded', JSON.stringify(result));
        return result;
      }
      await wait(100);
    }
    assert.fail(kind + ' timeout');
  };
  const backup = await transfer('backup', { parent: folder('backups') });
  const restored = await transfer('restore', { parent: folder('restores'), backup: backup.result_path, backupId: backup.id, confirm: true });
  const snapshot = resources.database(new Database(path.join(restored.result_path, 'anjian.db'), { readonly: true }));
  assert.equal(snapshot.pragma('integrity_check', { simple: true }), 'ok');
  assert.equal(snapshot.pragma('user_version', { simple: true }), 32);
  for (const sql of ['SELECT id,subsidiary,department,inhouse_lead,external_counsel FROM cases ORDER BY id',
    'SELECT * FROM case_field_options ORDER BY field_key,value',
    'SELECT id,data_scope,scope_subsidiary,scope_department FROM users ORDER BY id']) {
    assert.deepEqual(snapshot.prepare(sql).all(), db.prepare(sql).all());
  }
}

try {
  migrationAndPolicy();
  await integration();
  console.log('Enterprise scope passed: migration, options, five roles, dashboard, calendar, reminders, SSE, revocation and restore');
} catch (error) {
  failure = error;
  console.error(error);
  process.exitCode = 1;
} finally {
  await resources.finish(failure);
}
