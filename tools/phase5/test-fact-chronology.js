import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { startIdentityServer } from '../phase1/http-fixture.js';
import { TestResources } from '../phase1/test-resources.js';
import { runLocalMigrations } from '../../src/lib/local-migrations.js';
const resources = new TestResources(import.meta.url);
const root = resources.directory(fs.mkdtempSync(path.join(os.tmpdir(), 'anjuan-board-')));
const folder = name => {
  const dir = path.join(root, name);
  fs.mkdirSync(dir);
  return dir;
};
const password = crypto.randomBytes(12).toString('base64');
const scopeA = { data_scope: 'scoped', scope_subsidiary: '公司A' };
let failure;

// 最小单页文字层，偏移量按 ASCII 字节计算，走真实 unpdf 解析和释放路径。
function samplePdf() {
  const stream = 'BT /F1 12 Tf 20 250 Td (Board PDF) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  let refs = 'xref\n0 6\n0000000000 65535 f \n';
  objects.forEach((object, i) => {
    refs += String(pdf.length).padStart(10, '0') + ' 00000 n \n';
    pdf += (i + 1) + ' 0 obj\n' + object + '\nendobj\n';
  });
  return pdf + refs + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + pdf.length + '\n%%EOF\n';
}

function migration() {
  const db = resources.database(new Database(':memory:'));
  const src = path.resolve(import.meta.dirname, '../../src');
  const files = name => fs.readdirSync(path.join(src, name)).filter(file => file.endsWith('.sql')).sort();
  for (const name of files('migrations')) db.exec(fs.readFileSync(path.join(src, 'migrations', name), 'utf8'));
  db.pragma('user_version = 32');
  const directory = folder('migrations');
  const migration = '008_fact_chronology.sql';
  for (const name of files('local-migrations').filter(name => name < migration)) {
    fs.copyFileSync(path.join(src, 'local-migrations', name), path.join(directory, name));
  }
  runLocalMigrations(db, { directory });
  db.exec("INSERT INTO cases(name) VALUES('旧案')");
  db.exec("INSERT INTO facts(case_id,content) VALUES(1,'原有记录')");
  const sql = fs.readFileSync(path.join(src, 'local-migrations', migration), 'utf8');
  fs.writeFileSync(path.join(directory, migration), sql + '\nINSERT INTO missing_board VALUES(1);', 'utf8');
  assert.throws(() => runLocalMigrations(db, { directory }), /missing_board/);
  assert(!db.pragma('table_info(facts)').some(c => c.name === 'fact_type'));
  assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name='case_materials'").get(), undefined);
  assert.deepEqual(runLocalMigrations(db), [migration, '009_multi_currency.sql', '010_case_claims_and_attribution_date.sql', '011_case_finance_multi_currency.sql', '012_case_disposition_items.sql']);
  assert.deepEqual(runLocalMigrations(db), []);
  assert.deepEqual(db.prepare('SELECT content,fact_kind,fact_state,actors_json FROM facts').get(),
    { content: '原有记录', fact_kind: 'point', fact_state: 'occ', actors_json: '[]' });
  assert.equal(db.pragma('user_version', { simple: true }), 32);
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

  const evil = '</script><script>alert(1)</script> & \u2028\u2029';
  const c = await api(local, '/cases', 'POST', { name: '甲案' }, 201);
  const other = await api(admin, '/cases', 'POST', { name: '乙案', subsidiary: '公司B' }, 201);
  const base = '/cases/' + c.id;
  const outside = '/cases/' + other.id;
  const read = () => api(reader, base + '/chronology');
  assert.equal((await server.request('/case-board.html')).status, 302);
  assert.equal((await server.request('/case-board.html', { cookie: reader.cookie })).status, 200);
  for (const suffix of ['/chronology', '/materials', '/chronology/export.html']) {
    await api(local, outside + suffix, 'GET', undefined, 403, 'case_scope_forbidden');
  }
  await api(local, outside + '/materials', 'POST', { name: '越界' }, 403, 'case_scope_forbidden');
  await api(reader, base + '/materials', 'POST', { name: '禁写' }, 403, 'case_forbidden');
  const event = await api(local, base + '/events', 'POST', {
    type: 'hearing', occurred_on: '2026-05-12', occurred_time: '09:30', location: '第三法庭', note: evil + '备注',
  }, 201);
  const deadline = await api(local, base + '/deadlines', 'POST', {
    name: '提交代理意见', due_on: '2026-05-19', severity: 'high', basis: evil + '依据', trigger_event_id: event.id,
  }, 201);
  const initial = await read();
  assert.equal(initial.facts.length, 0);
  assert.equal(initial.summary.events, 1);
  assert.equal(initial.summary.deadlines, 1);
  assert.equal(initial.events[0].id, event.id);
  assert.equal(initial.events[0].type_label, '开庭');
  assert.equal(initial.events[0].note, evil + '备注');
  assert.equal(initial.deadlines[0].id, deadline.id);
  assert.equal(initial.deadlines[0].trigger_event_id, event.id);
  assert.equal(initial.deadlines[0].basis, evil + '依据');

  const mats = base + '/materials';
  const directory = path.join(live, '案件夹', '甲案');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, '合同.txt'), '仅全文出现的秘密\r\n3月甲未付款\r\n' + evil, 'utf8');
  for (const rel_path of ['../合同.txt', '财务凭证/合同.txt', 'C:/合同.txt']) {
    await api(local, mats, 'POST', { name: '非法', rel_path }, 400);
  }
  const m = await api(local, mats, 'POST', { name: '合同', rel_path: '合同.txt' }, 201);
  assert.equal(m.code, 'L-01');
  assert.deepEqual(m.lines, ['仅全文出现的秘密', '3月甲未付款', evil]);
  const m2 = await api(local, mats, 'POST', { name: '流水', raw_text: '3月15日甲付款\n3月18日甲付款\n' + evil }, 201);
  assert.equal(m2.code, 'L-02');
  assert.equal((await api(reader, mats)).length, 2);
  fs.writeFileSync(path.join(directory, '凭证.pdf'), samplePdf(), 'utf8');
  const pdf = await api(local, mats, 'POST', { name: '凭证', rel_path: '凭证.pdf' }, 201);
  assert.equal(pdf.medium, 'pdf');
  assert.deepEqual(pdf.lines, ['Board PDF']);
  await api(local, mats + '/' + pdf.id, 'DELETE', { version: 1 });
  const changed = await api(local, mats + '/' + m2.id, 'PATCH', { version: 1, name: '银行流水' });
  assert.equal(changed.version, 2);
  await api(local, mats + '/' + m2.id, 'PATCH', { version: 1, name: '过期' }, 409, 'version_conflict');
  const f = await api(local, base + '/facts', 'POST', { content: '甲付款', thread_title: '付款线索', fact_type: '付款' }, 201);
  const f2 = await api(local, base + '/facts', 'POST', { content: '旧事实' }, 201);
  const facts = base + '/facts/' + f.id;
  const sources = facts + '/sources';
  const decision = facts + '/decision';
  const one = async () => (await read()).facts.find(row => row.id === f.id);
  assert.ok((await one()).reasons.includes('缺少结构化来源'));
  const input = { material_id: m.id, quote: m.lines[1], date_start: '2024-03', date_precision: 'month', raw_date: '3月', amount: '100.01' };
  for (const bad of [{ quote: '引语不存在' }, { quote: '3月' }, { date_precision: 'day', date_start: '2026-02-29' },
    { date_precision: 'range', date_start: '2024-03-15', date_end: '2024-03-01' }]) {
    const error = await api(local, sources, 'POST', { ...input, ...bad }, 422, 'provenance_blocked');
    assert(error.errors.length);
  }
  assert.equal((await one()).sources.length, 0);
  const a = await api(local, sources, 'POST', input, 201);
  assert.equal(a.amount_fen, 10001);
  assert.equal(a.line_no, 2);
  assert.equal(a.provenance_level, 'review');
  assert.ok(a.omission_flags.some(text => text.includes('未')));
  assert.ok((await read()).review_items.some(r => r.fact_id === f.id && r.reasons.some(reason => reason.includes('删减'))));
  await api(local, facts, 'PATCH', { version: 1, content: '编造事实' }, 422, 'provenance_blocked');
  await api(local, mats + '/' + m.id, 'PATCH', { version: 1, raw_text: '替换有引用的原文' }, 422, 'provenance_blocked');
  assert.equal((await one()).content, '甲付款');
  assert.equal((await api(reader, mats))[0].lines[1], input.quote);

  const day = { material_id: m2.id, quote: m2.lines[0], raw_date: '3月15日', date_start: '2024-03-15',
    date_precision: 'day', amount_fen: 10001, extra_quotes: [evil] };
  const b = await api(local, sources, 'POST', day, 201);
  assert.equal((await one()).state.anyConflict, false);
  const third = await api(local, sources, 'POST', { ...day, quote: m2.lines[1], raw_date: '3月18日',
    date_start: '2024-03-18', amount_fen: 10002 }, 201);
  const state = (await one()).state;
  assert(state.dateConflict && state.amountConflict);
  await api(local, sources + '/' + b.id, 'PATCH', { location: '第2页', version: 1 });
  await api(reader, decision, 'PUT', { is_key: 1 }, 403, 'case_forbidden');
  await api(local, base + '/facts/' + f2.id + '/decision', 'PUT', { adopted_source_id: a.id }, 404);
  const otherMat = await api(admin, outside + '/materials', 'POST', { name: '乙证', raw_text: input.quote }, 201);
  await api(admin, sources, 'POST', { ...input, material_id: otherMat.id }, 404);
  const result = await api(local, decision, 'PUT', { adopted_source_id: third.id, is_key: true, decision_note: '内部裁决意见' });
  assert.equal(result.decided_by, local.user.id);
  const resolved = (await one()).state;
  assert(!resolved.anyConflict && resolved.wasConflict && resolved.adopted);
  assert.equal(resolved.displayAmountFen, '10002');
  await api(local, decision, 'PUT', { adopted_source_id: null, version: 1 });
  assert((await one()).state.anyConflict);
  const board = await read();
  assert.equal(board.summary.conflicts, 1);
  assert(!('folder_path' in board.case || 'legalrag_url' in board.case));
  assert.ok(board.threads.some(t => t.title === '付款线索'));
  for (const entity of ['case-material', 'fact-source', 'fact-decision']) {
    assert((await api(admin, base + '/audit')).items.some(r => r.entity === entity));
  }

  const url = base + '/chronology/export.html';
  await api(reader, url + '?include_source=yes', 'GET', undefined, 400);
  await api(local, base + '/facts', 'POST', { content: evil }, 201);
  for (const suffix of ['', '?include_source=0', '?include_source=1']) {
    const { text, status, headers } = await server.request('/api' + url + suffix, { cookie: reader.cookie });
    assert.equal(status, 200);
    assert.equal(headers.get('cache-control'), 'no-store');
    const csp = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
    assert.equal(headers.get('content-security-policy'), csp);
    assert(text.includes(csp) && text.includes('AGPL-3.0-only') && text.includes('缪奇川') && text.includes('ANQI'));
    assert(!text.includes('内部裁决意见') && !text.includes('合同.txt'));
    assert(!text.includes('</script><script>alert') && text.includes('\\u003c\\u002fscript\\u003e'));
    const payload = JSON.parse(text.match(/id="board-data">([^<]*)<\/script>/)[1]);
    assert.deepEqual(payload.events, initial.events);
    const { trigger_event_id, ...exported } = initial.deadlines[0];
    assert.deepEqual(payload.deadlines, [exported]);
    assert(text.includes('作者：六朝声 · https://github.com/bluntvoice/anjuan'));
    const full = suffix.endsWith('1');
    assert.equal(text.includes('仅全文出现的秘密'), full);
    assert.equal('lines' in payload.materials[0], full);
    assert.equal(payload.facts.find(row => row.id === f.id).sources[0].quote, input.quote);
  }
  await api(local, sources + '/' + third.id, 'DELETE', { version: 1 });
  assert.equal((await one()).state.anyConflict, false);
  await api(local, mats + '/' + m2.id, 'DELETE', { version: 2 });
  assert.equal((await one()).sources.length, 1);
  assert.deepEqual(db.pragma('foreign_key_check'), []);
}

try {
  migration();
  await integration();
  console.log('案件看板迁移、权限、来源、裁决与离线导出通过');
} catch (error) {
  failure = error;
  console.error(error);
  process.exitCode = 1;
} finally {
  await resources.finish(failure);
}
