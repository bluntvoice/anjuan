import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import Database from 'better-sqlite3';
import { startIdentityServer } from '../phase1/http-fixture.js';
import { TestResources } from '../phase1/test-resources.js';
import { addDays, todayCN } from '../../src/lib/dates.js';
import { runLocalMigrations } from '../../src/lib/local-migrations.js';
const resources = new TestResources(import.meta.url);
const root = resources.directory(fs.mkdtempSync(path.join(os.tmpdir(), 'anjuan-p0-p1-')));
const folder = name => {
  const dir = path.join(root, name);
  fs.mkdirSync(dir);
  return dir;
};
const password = crypto.randomBytes(12).toString('base64');
const scopeA = { data_scope: 'scoped', scope_subsidiary: '公司A' };
let failure;

function migration() {
  const db = resources.database(new Database(':memory:'));
  const src = path.resolve(import.meta.dirname, '../../src');
  const files = name => fs.readdirSync(path.join(src, name)).filter(file => file.endsWith('.sql')).sort();
  for (const name of files('migrations')) db.exec(fs.readFileSync(path.join(src, 'migrations', name), 'utf8'));
  db.pragma('user_version = 32');
  const directory = folder('migrations');
  const migration = '007_enterprise_p0_p1.sql';
  for (const name of files('local-migrations').filter(name => name < migration)) {
    fs.copyFileSync(path.join(src, 'local-migrations', name), path.join(directory, name));
  }
  runLocalMigrations(db, { directory });
  db.exec("INSERT INTO cases(name) VALUES('旧案')");
  db.exec("INSERT INTO case_field_options VALUES('department','原部门','2025-01-01')");
  db.exec("INSERT INTO events(case_id,type,occurred_on) VALUES(1,'hearing','2025-01-03')");
  const original = db.prepare('SELECT * FROM case_field_options').all();
  const sql = fs.readFileSync(path.join(src, 'local-migrations', migration), 'utf8');
  fs.writeFileSync(path.join(directory, migration), sql + '\nINSERT INTO missing_scope_table VALUES(1);', 'utf8');
  assert.throws(() => runLocalMigrations(db, { directory }), /missing_scope_table/);
  assert(!db.pragma('table_info(cases)').some(col => col.name === 'risk_level'));
  assert(!db.pragma('table_info(events)').some(col => col.name === 'version'));
  assert.deepEqual(db.prepare('SELECT * FROM case_field_options').all(), original);
  assert.throws(() => db.exec("INSERT INTO case_field_options(field_key,value) VALUES('law_firm','原所')"), /CHECK/);
  assert.deepEqual(runLocalMigrations(db), [migration, '008_fact_chronology.sql', '009_multi_currency.sql', '010_case_claims_and_attribution_date.sql', '011_case_finance_multi_currency.sql', '012_case_disposition_items.sql']);
  assert.deepEqual(runLocalMigrations(db), []);
  assert.equal(db.pragma('user_version', { simple: true }), 32);
  assert.deepEqual(db.prepare('SELECT * FROM case_field_options').all(), original);
  assert.deepEqual(db.prepare('SELECT name,risk_level,claim_amount_fen FROM cases').get(),
    { name: '旧案', risk_level: 'normal', claim_amount_fen: null });
  assert.equal(db.prepare('SELECT version FROM events').pluck().get(), 1);
  assert.throws(() => db.exec("UPDATE cases SET claim_amount_fen = 0.1"), /CHECK/);
  db.close();
}

async function integration() {
  const live = folder('live');
  const server = await startIdentityServer({ database: path.join(live, 'anjian.db'),
    filesRoot: path.join(live, '案件夹'), reminderPollSeconds: 1 });
  resources.directory(server.root);
  resources.cleanup('enterprise backend', () => server.stop(), 20);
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
  const local = await createUser('BranchEditor', 'editor', scopeA);
  const reader = await createUser('BranchReader', 'viewer', scopeA);
  const viewer = await createUser('GroupReader', 'viewer');
  const evil = '</script><img src=x onerror=alert(1)> & \u2028\u2029 https://example.invalid/';
  const create = data => api(admin, '/cases', 'POST', data, 201);
  const outside = await create({ name: '保密乙案', subsidiary: '公司B', department: '秘密部', law_firm: '乙方秘密律所',
    risk_level: 'important', claim_amount: '9876543.21', accepted_at: '2026-01-01' });
  const c = await api(local, '/cases', 'POST', { name: '甲案', risk_level: 'major', department: '法务部',
    inhouse_lead: '甲法务', external_counsel: '陈律师', law_firm: ' 甲所 ', claim_amount: '90071992547409.91',
    award_amount: '120.03', settled_amount: '1.50', exposure_amount: '12', approval_no: '=SUM(A1)',
    accepted_at: '2026-02-01', note: evil }, 201);
  assert.equal(c.claim_amount_fen, Number.MAX_SAFE_INTEGER);
  assert.equal(c.claim_amount, '90071992547409.91');
  assert.deepEqual([c.award_amount_fen, c.settled_amount_fen, c.exposure_amount_fen], [12003, 150, 1200]);
  assert.equal(c.law_firm, '甲所');
  const parent = '/cases/' + c.id;
  const child = await create({ name: '甲案二审', parent_case_id: c.id, subsidiary: '公司A', claim_amount: '0.02',
    accepted_at: '2026-03-01', department: '法务部' });
  const sub = '/cases/' + child.id;
  const second = await api(local, sub, 'PATCH', { version: 1, status: 'closed', closed_on: '2026-04-09',
    close_method: '调解', outcome_summary: '  达成\n协议  ', award_amount: '2.05', settled_amount: '', exposure_amount: null,
    law_firm: '甲所新名' });
  assert.deepEqual([second.closed_on, second.close_method, second.outcome_summary, second.award_amount_fen,
    second.settled_amount_fen, second.exposure_amount], ['2026-04-09', '调解', '达成\n协议', 205, null, '']);
  for (const invalid of [{ risk_level: 'high' }, { claim_amount: 1 }, { claim_amount: '0.001' },
    { claim_amount: '90071992547409.92' }, { settled_amount: '-1' }, { closed_on: '2026-02-29' },
    { close_method: '错误' }, { outcome_summary: 'x\t' }, { approval_no: 'x\n' }, { law_firm: 'x'.repeat(101) },
    { parent_case_id: c.id }, { parent_case_id: child.id }, { parent_case_id: 999 }]) {
    await api(local, parent, 'PATCH', { version: 1, ...invalid }, 400);
  }
  await api(local, parent, 'PATCH', { version: 1, parent_case_id: outside.id }, 403, 'case_scope_forbidden');
  await api(local, '/cases', 'POST', { name: '非法关联', parent_case_id: outside.id }, 403, 'case_scope_forbidden');
  await api(admin, parent, 'PATCH', { version: 1, parent_case_id: outside.id });
  await api(admin, '/cases/' + outside.id, 'PATCH', { version: 1, parent_case_id: null });
  await api(local, '/cases', 'POST', { name: '无效状态', status: 'invalid' }, 400);
  const hidden = await create({ name: '秘密子案', status: 'shelved', subsidiary: '公司B', parent_case_id: c.id, accepted_at: '2025-12-01' });
  const limited = await api(reader, parent);
  assert.equal(limited.case.parent_case_id, null);
  assert.equal(limited.related_cases.parent, null);
  assert.deepEqual(limited.related_cases.children.map(r => r.id), [child.id]);
  assert.equal((await api(viewer, parent)).related_cases.parent.id, outside.id);
  assert.equal((await api(reader, sub)).related_cases.parent.id, c.id);
  const options = await api(reader, '/case-options');
  assert.deepEqual(options.risk_levels, ['major', 'important', 'normal']);
  assert(options.close_methods.includes('调解'));
  assert.deepEqual(options.case_field_options.law_firm, ['甲所', '甲所新名']);
  assert((await api(admin, '/case-options')).case_field_options.law_firm.includes('乙方秘密律所'));
  for (const filter of [{ risk_level: 'major' }, { law_firm: '甲所' }, { q: 'SUM' }]) {
    assert.deepEqual((await api(reader, '/cases?' + new URLSearchParams(filter))).map(x => x.id), [c.id]);
  }

  const base = parent + '/';
  const post = (kind, body, status = 201) => api(local, base + kind, 'POST', body, status);
  const patch = (kind, row, body, status = 200, code) => api(local, base + kind + '/' + row.id, 'PATCH',
    { version: row.version, ...body }, status, code);
  const list = kind => api(reader, base + kind);
  const event = await post('events', { type: 'judgment_served', occurred_on: '2026-03-02', occurred_time: '10:25',
    location: '甲法院', instrument: '文书', note: '当面签收' });
  const derived = (await list('deadlines')).find(d => d.id === event.derived.deadlines[0].id);
  assert.equal(derived.due_on, '2026-03-17');
  const manual = await post('deadlines', { name: '手工登记', due_on: '2026-05-01', trigger_event_id: event.id });
  assert.equal(manual.is_manual_override, 1);
  const change = { occurred_on: '2026-03-03' };
  const before = db.prepare('SELECT count(*) FROM audit_log').pluck().get();
  const preview = await patch('events', event, change);
  assert(preview.needs_confirm);
  assert.equal(preview.recalc[0].new_due, '2026-03-18');
  assert.equal(preview.excluded[0].id, manual.id);
  assert.equal((await list('events'))[0].occurred_on, event.occurred_on);
  assert.equal(db.prepare('SELECT count(*) FROM audit_log').pluck().get(), before);
  db.exec("CREATE TRIGGER fail_audit BEFORE INSERT ON audit_log WHEN NEW.action='update' AND NEW.entity='event' BEGIN SELECT RAISE(ABORT,'audit failure'); END");
  await patch('events', event, { ...change, confirm: true }, 500);
  db.exec('DROP TRIGGER fail_audit');
  assert.equal((await list('deadlines'))[0].due_on, derived.due_on);
  const revised = await patch('events', event, { ...change, confirm: true });
  assert.equal(revised.version, 2);
  const updated = (await list('deadlines'))[0];
  assert.equal(updated.due_on, '2026-03-18');
  assert.equal(updated.version, 2);
  await patch('events', event, change, 409, 'version_conflict');
  const overridden = await patch('deadlines', updated, { due_on: '2026-03-19', override_reason: '人工调整' });
  assert.equal(overridden.is_manual_override, 1);
  const method = { service_method: '公告送达' };
  const excluded = await patch('events', revised, method);
  assert.equal(excluded.excluded.length, 2);
  assert.equal(excluded.recalc.length, 0);
  const confirmed = await patch('events', revised, { ...method, confirm: true });
  assert.equal((await list('deadlines'))[0].due_on, '2026-03-19');
  const done = await patch('deadlines', manual, { status: 'done' });
  assert(done.done_at);
  const reopened = await patch('deadlines', done, { status: 'pending' });
  assert.equal(reopened.done_at, '');
  await post('events', { type: 'hearing', occurred_on: '2026-01-01', occurred_time: '25:00' }, 400);
  await post('tasks', { title: '错误', due_time: '12:30' }, 400);
  await post('tasks', { title: '错误', plan_date: '2026-02-02', due_on: '2026-02-01' }, 400);
  await post('worklog', { content: '错误', minutes: 14401 }, 400);
  await api(admin, sub + '/tasks', 'POST', { title: '跨案', deadline_id: manual.id }, 400);
  await api(admin, sub + '/deadlines', 'POST', { name: '跨案', due_on: '2026-01-02', trigger_event_id: event.id }, 400);
  const task = await post('tasks', { title: '准备答辩', deadline_id: manual.id, due_on: '2026-05-01', due_time: '09:00' });
  const finished = await patch('tasks', task, { status: 'done' });
  assert(finished.done_at);
  const cancelled = await patch('tasks', finished, { status: 'cancelled' });
  assert.equal(cancelled.status, 'cancelled');
  const log = await post('worklog', { content: '起草意见', minutes: 30 });
  const logged = await patch('worklog', log, { content: '复核意见', artifacts: '意见书' });
  assert.equal(logged.content, '复核意见');
  await post('fees', { agreed_amount: '51.02', payable_percent: '50', status: 'paid' });
  await post('expenses', { kind: 'litigation', amount: '8.75', status: 'unpaid' });
  const today = todayCN();
  for (const [offset, status] of [[-1, 'pending'], [0, 'done'], [1, 'waived']]) {
    const d = await api(local, sub + '/deadlines', 'POST', { name: '达标率样例', due_on: addDays(today, offset) }, 201);
    if (status !== 'pending') await api(local, sub + '/deadlines/' + d.id, 'PATCH', { version: d.version, status });
  }
  const rates = (await api(reader, '/case-overview?status=closed')).summary;
  assert.deepEqual([rates.deadlines_due_total, rates.deadlines_on_time, rates.deadlines_overdue,
    rates.deadline_compliance_rate], [2, 1, 1, 50]);
  const kinds = { events: confirmed, deadlines: reopened, tasks: cancelled, worklog: logged };
  for (const [kind, row] of Object.entries(kinds)) {
    const path = '/' + kind;
    await api(admin, path + '/' + row.id, 'PATCH', {}, 403, 'phase1_business_closed');
    await api(local, sub + path + '/' + row.id, 'PATCH', { version: 1 }, 404);
    await api(local, sub + path + '/' + row.id, 'DELETE', { version: 1 }, 404);
    for (const user of [local, reader, viewer]) {
      const target = '/cases/' + hidden.id + path;
      if (user !== viewer) await api(user, target, 'GET', undefined, 403);
      for (const url of [target, parent + path]) {
        if ((user === viewer && url === target) || (user === local && url !== target)) continue;
        await api(user, url, 'POST', {}, 403);
        for (const method of ['PATCH', 'DELETE']) await api(user, url + '/' + row.id, method, { version: 1 }, 403);
      }
    }
    await api(local, parent + path + '/' + row.id, 'DELETE', {}, 400, 'version_required');
    await api(local, parent + path + '/' + row.id, 'DELETE', { version: 1 }, 409, 'version_conflict');
    assert((await list(kind)).some(r => r.version === row.version && r.id === row.id));
  }

  const scopeLeak = /公司B|秘密|保密乙案|9876543/;
  for (const user of [reader, local, admin, viewer]) {
    const scoped = user === reader || user === local;
    const data = await api(user, '/case-overview');
    const { summary: s, charts: g } = data;
    assert.equal(s.total_cases, scoped ? 2 : 4);
    assert.equal(s.total_claim_fen, String(9007199254740993n + (scoped ? 0n : 987654321n)));
    assert.equal(s.total_award_fen, '12208');
    assert.equal(s.total_settled_fen, '150');
    assert.equal(s.total_exposure_fen, '1200');
    assert.equal(s.lawyer_fee_payable_fen, '2551');
    assert.equal(s.lawyer_fee_paid_fen, '2551');
    assert.equal(s.expense_total_fen, '875');
    assert.equal(s.expense_unpaid_fen, '875');
    assert.equal(s.closed_cases, 1);
    assert.equal(s.shelved_cases, scoped ? 0 : 1);
    assert.equal(s.major_risk_cases, 1);
    assert.equal(g.by_risk.find(r => r.key === 'important').count, scoped ? 0 : 1);
    assert.equal(g.by_status.find(r => r.key === 'active').count, scoped ? 1 : 2);
    assert.equal(g.by_subsidiary.length, scoped ? 1 : 2);
    assert.equal(g.by_department.find(r => r.label === '法务部').total, 2);
    assert.equal(g.by_close_method[0].label, '调解');
    const annual = await api(user, '/case-overview?year=2026');
    assert.equal(annual.charts.monthly_trend.length, 12);
    assert.equal(annual.charts.monthly_trend[1].opened, 1);
    assert.equal(annual.charts.monthly_trend[3].closed, 1);
    assert.equal(annual.summary.total_cases, scoped ? 2 : 3);
    const html = await server.request('/api/case-overview/export.html', { cookie: user.cookie });
    assert.equal(html.status, 200);
    assert.match(html.headers.get('content-type'), /^text\/html; charset=utf-8$/i);
    assert.equal(html.headers.get('cache-control'), 'no-store');
    assert.match(html.headers.get('content-disposition'), /^attachment/);
    assert.doesNotMatch(html.text, /https?:\/\/|innerHTML|<img|<link|<script src=/i);
    const json = html.text.match(/<script type="application\/json" id="anjuan-report-data">([\s\S]*?)<\/script>/)[1];
    assert.doesNotMatch(json, /[<>&\u2028\u2029]/);
    const embedded = JSON.parse(json);
    assert.deepEqual(embedded, data);
    const first = embedded.cases.find(r => r.id === c.id);
    assert.equal(first.note, evil);
    assert.deepEqual(first.timeline.map(t => t.kind).sort(), ['deadline', 'deadline', 'event', 'log', 'task']);
    assert(first.timeline.every((item, i) => !i || item.date >= first.timeline[i - 1].date));
    const csv = await fetch(server.address + '/api/case-overview/export.csv', { headers: { Cookie: user.cookie } });
    assert.equal(csv.status, 200);
    const bytes = Buffer.from(await csv.arrayBuffer());
    assert.equal(bytes.subarray(0, 3).toString('hex'), 'efbbbf');
    assert(bytes.toString().includes('"' + "'=SUM(A1)" + '"'));
    if (scoped) {
      for (const text of [JSON.stringify(data), html.text, bytes.toString()]) assert.doesNotMatch(text, scopeLeak);
    } else assert.match(bytes.toString(), /保密乙案/);
    assert.equal((await server.request('/overview.html', { cookie: user.cookie })).status, 200);
    assert.equal((await server.request('/stats.html', { cookie: user.cookie })).status, 403);
  }
  const mobileHtml = await server.request('/api/case-overview/export.html?layout=mobile', { cookie: admin.cookie });
  assert.equal(mobileHtml.status, 200);
  assert.match(mobileHtml.headers.get('content-disposition'), /-mobile\.html/);
  assert.match(mobileHtml.text, /<body class="offline" data-layout="mobile">/);
  assert.doesNotMatch(mobileHtml.text, /https?:\/\/|innerHTML|<img|<link|<script src=/i);
  await api(admin, '/case-overview/export.html?layout=invalid', 'GET', undefined, 400, 'layout_invalid');
  const anon = await server.request('/overview.html');
  assert.equal(anon.status, 302);
  assert.equal(anon.headers.get('location'), '/login.html');
  for (const ext of ['', '/export.csv', '/export.html']) await api(null, '/case-overview' + ext, 'GET', undefined, 401);
  for (const filter of [{ q: 'SUM' }, { risk_level: 'major' }, { inhouse_lead: '甲法务', external_counsel: '陈律师' },
    { law_firm: '甲所', department: '法务部', subsidiary: '公司A' }]) {
    const query = '?' + new URLSearchParams(filter);
    assert.deepEqual((await api(admin, '/case-overview' + query)).cases.map(r => r.id), [c.id]);
    const filtered = await server.request('/api/case-overview/export.csv' + query, { cookie: admin.cookie });
    assert(!filtered.text.includes('甲案二审'));
  }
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
  assert.deepEqual(snapshot.pragma('foreign_key_check'), []);
  for (const table of ['cases', 'case_field_options', ...Object.keys(kinds)]) {
    const sql = 'SELECT * FROM ' + table + ' ORDER BY rowid';
    assert.deepEqual(snapshot.prepare(sql).all(), db.prepare(sql).all());
  }
  assert(snapshot.prepare("SELECT 1 FROM case_field_options WHERE field_key='law_firm' AND value='甲所'").get());
  for (const [kind, row] of Object.entries(kinds)) {
    const current = (await list(kind)).find(r => r.id === row.id);
    if (kind === 'deadlines') assert.equal(current.trigger_event_id, null);
    if (kind === 'tasks') assert.equal(current.deadline_id, null);
    const query = kind === 'events';
    const result = await api(local, base + kind + '/' + row.id + (query ? '?version=' + current.version : ''),
      'DELETE', query ? undefined : { version: current.version });
    assert.deepEqual(result, { ok: true });
    assert(!(await list(kind)).some(r => r.id === row.id));
    const entity = kind === 'worklog' ? kind : kind.slice(0, -1);
    const actions = db.prepare('SELECT action FROM audit_log WHERE actor_user_id=? AND entity=? AND entity_id=? AND request_id IS NOT NULL')
      .pluck().all(local.user.id, entity, row.id);
    for (const action of ['create', 'update', 'delete']) assert(actions.includes(action), entity + ' ' + action);
    assert.deepEqual(db.pragma('foreign_key_check'), []);
  }
}

try {
  migration();
  await integration();
  console.log('Enterprise P0 + P1 passed: migration, scope, records, audit, overview, HTML, CSV and restore');
} catch (error) {
  failure = error;
  console.error(error);
  process.exitCode = 1;
} finally {
  await resources.finish(failure);
}
