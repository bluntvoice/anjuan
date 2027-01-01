import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { startIdentityServer } from '../phase1/http-fixture.js';
import { TestResources } from '../phase1/test-resources.js';
import { runLocalMigrations } from '../../src/lib/local-migrations.js';
import { overviewModel } from '../../public/js/overview-model.js';

const resources = new TestResources(import.meta.url);
const target = '010_case_claims_and_attribution_date.sql';
const directory = resources.directory(fs.mkdtempSync(path.join(os.tmpdir(), 'anjuan-claims-')));

function migration() {
  const db = resources.database(new Database(':memory:'));
  const src = path.resolve(import.meta.dirname, '../../src');
  const files = name => fs.readdirSync(path.join(src, name)).filter(n => n.endsWith('.sql')).sort();
  for (const file of files('migrations')) db.exec(fs.readFileSync(path.join(src, 'migrations', file), 'utf8'));
  db.pragma('user_version = 32');
  for (const file of files('local-migrations').filter(n => n < target)) {
    fs.copyFileSync(path.join(src, 'local-migrations', file), path.join(directory, file));
  }
  runLocalMigrations(db, { directory });
  db.exec("INSERT INTO cases(name,currency,claim_amount_fen) VALUES('旧案甲','JPY',9007199254740991),('旧案乙','USD',0),('旧案丙','CNY',NULL)");
  const before = db.prepare('SELECT * FROM cases ORDER BY id').all();
  const sql = fs.readFileSync(path.join(src, 'local-migrations', target), 'utf8');
  fs.writeFileSync(path.join(directory, target), sql + '\nINSERT INTO missing_claim_table VALUES(1);');
  assert.throws(() => runLocalMigrations(db, { directory }), /missing_claim_table/);
  assert.deepEqual(db.prepare('SELECT * FROM cases ORDER BY id').all(), before);
  assert.equal(db.prepare("SELECT count(*) FROM sqlite_master WHERE name LIKE 'case_claim%' OR name LIKE 'idx_case%attributed_at'").pluck().get(), 0);
  assert(!db.prepare('SELECT 1 FROM local_schema_migrations WHERE id=?').get(target));
  fs.writeFileSync(path.join(directory, target), sql);
  assert.deepEqual(runLocalMigrations(db, { directory }), [target]);
  assert.deepEqual(runLocalMigrations(db, { directory }), []);
  assert.equal(db.pragma('user_version', { simple: true }), 32);
  assert.deepEqual(db.prepare('SELECT * FROM cases ORDER BY id').all(), before.map(c => ({ ...c, attributed_at: '' })));
  assert.deepEqual(db.prepare('SELECT case_id, sort_order, currency, amount_fen, label FROM case_claim_amounts ORDER BY case_id').raw().all(),
    [[1, 1, 'JPY', Number.MAX_SAFE_INTEGER, ''], [2, 1, 'USD', 0, '']]);
  for (const [currency, value] of [['AAA', 1], ['USD', -1], ['JPY', 1.5], ['EUR', '9007199254740992']]) {
    assert.throws(() => db.prepare('INSERT INTO case_claim_amounts(case_id,currency,amount_fen) VALUES(1,?,?)').run(currency, value), /CHECK/);
  }
  for (const table of ['case_claims', 'case_claim_amounts']) assert.equal(db.pragma('foreign_key_list(' + table + ')')[0].on_delete, 'CASCADE');
  for (const index of ['idx_case_claims_case_order', 'idx_case_claim_amounts_case', 'idx_cases_attributed_at']) {
    assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name=?").get(index));
  }
  const finance = '011_case_finance_multi_currency.sql';
  db.exec("UPDATE cases SET award_amount_fen=9007199254740991, settled_amount_fen=0 WHERE id=1");
  db.exec("UPDATE cases SET exposure_amount_fen=123 WHERE id=2");
  const previous = db.prepare('SELECT * FROM cases ORDER BY id').all();
  const migrationSql = fs.readFileSync(path.join(src, 'local-migrations', finance), 'utf8');
  fs.writeFileSync(path.join(directory, finance), migrationSql + '\nINSERT INTO missing_finance_table VALUES(1);');
  assert.throws(() => runLocalMigrations(db, { directory }), /missing_finance_table/);
  assert(!db.prepare("SELECT 1 FROM sqlite_master WHERE name IN ('case_amount_items','idx_case_amount_items_case_kind')").get());
  assert(!db.prepare('SELECT 1 FROM local_schema_migrations WHERE id=?').get(finance));
  assert.deepEqual(db.prepare('SELECT * FROM cases ORDER BY id').all(), previous);
  assert.deepEqual(runLocalMigrations(db), [finance, '012_case_disposition_items.sql']);
  assert.deepEqual(runLocalMigrations(db), []);
  assert.equal(db.pragma('user_version', { simple: true }), 32);
  assert.deepEqual(db.prepare('SELECT * FROM cases ORDER BY id').all(), previous);
  assert.deepEqual(db.prepare('SELECT case_id,kind,sort_order,currency,amount_fen,label FROM case_amount_items ORDER BY case_id,kind').raw().all(),
    [[1, 'award', 1, 'JPY', Number.MAX_SAFE_INTEGER, ''], [1, 'settled', 1, 'JPY', 0, ''], [2, 'exposure', 1, 'USD', 123, '']]);
  assert.equal(db.pragma('foreign_key_list(case_amount_items)')[0].on_delete, 'CASCADE');
  assert.deepEqual(db.pragma('index_info(idx_case_amount_items_case_kind)').map(r => r.name), ['case_id', 'kind', 'sort_order', 'id']);
  for (const args of [['claim', 'USD', 1], ['award', 'AAA', 1], ['settled', 'USD', -1], ['exposure', 'JPY', 1.5], ['award', 'EUR', '9007199254740992']]) {
    assert.throws(() => db.prepare('INSERT INTO case_amount_items(case_id,kind,currency,amount_fen) VALUES(1,?,?,?)').run(...args), /CHECK/);
  }
  db.close();
}

async function integration() {
  const server = await startIdentityServer();
  resources.directory(server.root);
  resources.cleanup('claims backend', () => server.stop(), 20);
  const password = crypto.randomBytes(12).toString('base64');
  const init = await server.request('/api/bootstrap/initialize', { method: 'POST',
    headers: { 'X-Anjuan-Bootstrap': server.key }, body: { username: 'ClaimsAdmin', password } });
  assert.equal(init.status, 201, init.json?.error);
  async function login(username) {
    const result = await server.request('/api/login', { method: 'POST', body: { username, password } });
    assert.equal(result.status, 200);
    return result.cookie;
  }
  const admin = await login('ClaimsAdmin');
  const db = resources.database(new Database(server.database));
  async function api(route, method = 'GET', body, status = 200, cookie = admin) {
    const r = await server.request('/api' + route, { cookie, method, body });
    assert.equal(r.status, status, method + ' ' + route + ' ' + r.status + ' ' + r.json?.error);
    return r.json ?? r.text;
  }
  for (const [username, role_key] of [['ClaimsViewer', 'viewer'], ['ClaimsOther', 'editor']]) {
    await api('/users', 'POST', { username, password, role_key, ...(role_key === 'editor'
      ? { data_scope: 'scoped', scope_subsidiary: '乙公司' } : {}) }, 201);
  }
  const viewer = await login('ClaimsViewer');
  const other = await login('ClaimsOther');
  const item = (currency, amount, label = '') => ({ currency, amount, label });
  const items = [item('USD', '0.10', '本金'), item('CNY', '10000'), item('USD', '0.20', '利息')];
  const evil = '</script><img src=x> https://example.invalid/';
  const claims = ['  支付本金\n及利息  ', '   ', { content: evil }];
  const create = { name: '合成跨境争议', subsidiary: '甲公司', claims, claim_items: items,
    accepted_at: '2021-05-01', attributed_at: '2020-02-29' };
  await api('/cases', 'POST', { ...create, attributed_at: '2021-02-29' }, 400);
  await api('/cases', 'POST', { ...create, claims: ['\0'] }, 400);
  await api('/cases', 'POST', create, 403, viewer);
  let c = await api('/cases', 'POST', create, 201);
  const route = '/cases/' + c.id;
  const detail = async () => (await api(route)).case;
  const patch = async body => { c = await api(route, 'PATCH', { version: c.version, ...body }); };
  const bucket = { CNY: '1000000', USD: '30' };
  assert.deepEqual(c.claims.map(r => [r.sort_order, r.content]), [[1, '支付本金\n及利息'], [2, evil]]);
  assert.deepEqual(c.claim_items.map(r => [r.sort_order, r.amount_fen, r.amount, r.label]),
    [[1, 10, '0.10', '本金'], [2, 1000000, '10000.00', ''], [3, 20, '0.20', '利息']]);
  assert.deepEqual([c.currency, c.claim_amount_fen, c.claim_amount], ['USD', 30, '0.30']);
  assert.deepEqual(c.claim_by_currency, bucket);
  assert.deepEqual(Object.keys(c.claim_by_currency), ['CNY', 'USD']);
  const pristine = await detail();
  for (const row of [pristine, (await api('/cases?currency=CNY'))[0], (await api('/cases?currency=USD'))[0]]) {
    for (const key of ['claims', 'claim_items', 'claim_by_currency', 'attributed_at']) assert.deepEqual(row[key], c[key]);
  }
  assert.deepEqual(await api('/cases?currency=EUR'), []);
  await api(route, 'GET', undefined, 403, other);
  for (const cookie of [viewer, other]) await api(route, 'PATCH', { version: 1, claims: [] }, 403, cookie);
  assert.deepEqual(await api('/cases?currency=CNY', 'GET', undefined, 200, other), []);
  assert.deepEqual((await api('/case-overview', 'GET', undefined, 200, other)).cases, []);
  await api(route, 'PATCH', { claims: [] }, 400);
  for (const invalid of [
    { claims: null }, { claims: 'x' }, { claims: [null] }, { claims: [{}] }, { claims: ['a\tb'] },
    { claims: ['𠀀'.repeat(1001)] }, { claims: Array(101).fill('a') }, { claim_items: {} },
    { claim_items: Array(101).fill(items[0]) }, { claim_items: [null] },
    { claim_items: [item('CNY', '90071992547409.91'), item('CNY', '0.01')] },
    ...[item('BAD', '1'), item('USD', ''), item('USD', '-1'), item('EUR', '1.001'), item('JPY', '1', 'x\n'),
      item('THB', '1', '𠀀'.repeat(81))].map(i => ({ claim_items: [i] })),
    { attributed_at: '2023-02-29' }, { attributed_at: '2024-1-01' }, { attributed_at: null },
  ]) await api(route, 'PATCH', { version: c.version, ...invalid }, 400);
  assert.deepEqual(await detail(), pristine);

  // 强制第二张子表写入失败，案件版本、第一张子表、审计都必须回滚。
  const audit = () => db.prepare("SELECT detail FROM audit_log WHERE entity='case' AND entity_id=? ORDER BY id").pluck().all(c.id);
  const before = audit();
  assert.match(before.at(-1), /claims.*claim_items.*attributed_at/);
  db.exec("CREATE TRIGGER fail_claim_insert BEFORE INSERT ON case_claim_amounts BEGIN SELECT RAISE(ABORT, 'synthetic_failure'); END");
  await api(route, 'PATCH', { version: c.version, claims: ['不应落库'], claim_items: items, attributed_at: '' }, 500);
  db.exec('DROP TRIGGER fail_claim_insert');
  assert.deepEqual(await detail(), pristine);
  assert.deepEqual(audit(), before);

  const overview = year => api('/case-overview?year=' + year);
  const ov = await api('/case-overview?year=2020&currency=CNY&q=' + encodeURIComponent('支付本金'));
  assert.equal(ov.summary.total_cases, 1);
  assert.deepEqual(ov.cases[0].claims, c.claims);
  assert.deepEqual(ov.cases[0].claim_items, c.claim_items);
  assert.deepEqual(ov.summary.currencies_present, ['CNY', 'USD']);
  assert.equal(ov.summary.total_claim_fen, null);
  assert.deepEqual(ov.summary.claim_by_currency, bucket);
  assert.deepEqual(ov.summary.active_claim_by_currency, bucket);
  for (const chart of ['by_subsidiary', 'by_department', 'by_risk', 'by_status', 'by_type']) {
    assert.deepEqual(ov.charts[chart].find(g => g.count).claim_by_currency, bucket);
  }
  for (const [code, fen] of Object.entries(bucket)) {
    const group = ov.charts.by_currency.find(g => g.value === code);
    assert.deepEqual([group.count, group.claim_fen, group.claim_by_currency], [1, fen, { [code]: fen }]);
  }
  assert.equal(ov.charts.monthly_trend[1].opened, 1);
  assert.deepEqual(ov.charts.monthly_trend[1].claim_by_currency, bucket);
  assert.equal((await overview(2021)).summary.total_cases, 0);
  assert.equal((await api('/case-overview?currency=GBP')).cases.length, 0);
  const model = overviewModel();
  const fx = { enabled: true, rates: { USD: { num: '67004', den: '10000', source: 'pboc' } } };
  const converted = model.aggregate(ov.cases, '2020', fx);
  assert.equal(converted.summary.claim_cny.cny_fen, '1000201');
  assert.equal(converted.summary.fx_used_pboc, true);
  assert.equal(converted.charts.monthly_trend[1].claim_cny.cny_fen, '1000201');
  assert.deepEqual(model.aggregate(ov.cases, '2020', { enabled: true, rates: {} }).summary.claim_cny.missing, { USD: '30' });
  const csv = await api('/case-overview/export.csv');
  assert.match(csv, /案件归属时间.*收案日/);
  assert.match(csv, /2020-02-29.*2021-05-01.*CNY 10000\.00 \+ USD 0\.30/);
  // 导出只读取本地快照，使用与官方中间价相同的有理数格式。
  const setting = db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)');
  setting.run('fx_snapshot', JSON.stringify({ rates: fx.rates, pboc_date: '2026-12-25' }));
  setting.run('fx_enabled', 'true');
  for (const layout of ['desktop', 'mobile']) {
    const html = await api('/case-overview/export.html?layout=' + layout);
    assert.match(html, /default-src 'none'.*base-uri 'none'.*form-action 'none'/);
    assert.doesNotMatch(html, /https?:\/\/|innerHTML|<img|<link|<script src=/i);
    const data = JSON.parse(html.match(/id="anjuan-report-data">([\s\S]*?)<\/script>/)[1]);
    assert.equal(data.fx.pboc_date, '2026-12-25');
    assert.deepEqual(data.summary.claim_cny, converted.summary.claim_cny);
    assert.deepEqual(data.cases[0].claim_by_currency, bucket);
    assert.equal(data.cases[0].claims[1].content, evil);
  }
  setting.run('fx_enabled', 'false');
  const original = c;
  await patch({ claims: [{ content: '变更后' }, '𠀀'.repeat(1000)] });
  assert.equal(c.version, original.version + 1);
  assert.equal(c.claims[0].content, '变更后');
  assert.deepEqual(c.claim_items, original.claim_items);
  await api(route, 'PATCH', { version: original.version, claims: [], claim_items: [] }, 409);
  assert.deepEqual((await detail()).claims, c.claims);
  await patch({ claims: [], attributed_at: '2019-11-30' });
  assert.deepEqual(c.claims, []);
  assert.match(audit().at(-1), /claims.*attributed_at/);
  assert.equal((await overview(2019)).charts.monthly_trend[10].opened, 1);
  assert.equal((await overview(2020)).summary.total_cases, 0);
  await patch({ attributed_at: '' });
  assert.equal((await overview(2021)).charts.monthly_trend[4].opened, 1);
  assert.equal((await overview(2019)).summary.total_cases, 0);
  await patch({ accepted_at: '' });
  const created = c.created_at.slice(0, 10);
  assert.equal((await overview(created.slice(0, 4))).charts.monthly_trend[Number(created.slice(5, 7)) - 1].opened, 1);

  await patch({ currency: 'CNY' });
  assert.equal(c.claim_amount_fen, 1000000);
  assert.deepEqual(c.claim_items, original.claim_items);
  await patch({ currency: 'EUR', claim_items: items });
  assert.equal(c.currency, 'USD');
  await patch({ currency: 'CNY', claim_items: items });
  assert.equal(c.claim_amount_fen, 1000000);
  await patch({ claim_items: [item('USD', '90071992547409.90'), item('USD', '0.01'), item('EUR', '90071992547409.91')] });
  assert.deepEqual(c.claim_by_currency, { USD: '9007199254740991', EUR: '9007199254740991' });
  await patch({ claim_items: [] });
  assert.deepEqual([c.currency, c.claim_amount_fen, c.claim_items, c.claim_by_currency], ['USD', null, [], {}]);
  await patch({ claim_amount: '12.34', currency: 'HKD' });
  assert.equal(c.claim_items[0].amount_fen, 1234);
  await patch({ currency: 'GBP' });
  assert.deepEqual(c.claim_by_currency, { GBP: '1234' });
  await patch({ claim_amount: '' });
  assert.deepEqual(c.claim_items, []);
  const finance = {
    award_items: [item('CNY', '0.10', '本金'), item('USD', '20'), item('CNY', '0.20')],
    settled_items: [item('EUR', '10.01')], exposure_items: [item('JPY', '0'), item('GBP', '30')],
  };
  await patch(finance);
  assert.match(audit().at(-1), /award_items.*settled_items.*exposure_items/);
  assert.deepEqual([c.award_amount_fen, c.settled_amount_fen, c.exposure_amount_fen], [null, null, 3000]);
  assert.deepEqual(c.award_by_currency, { CNY: '30', USD: '2000' });
  assert.deepEqual(c.settled_by_currency, { EUR: '1001' });
  assert.deepEqual(c.exposure_by_currency, { JPY: '0', GBP: '3000' });
  assert.deepEqual(c.award_items.map(r => [r.sort_order, r.amount, r.label]), [[1, '0.10', '本金'], [2, '20.00', ''], [3, '0.20', '']]);
  const snapshot = await detail();
  for (const currency of ['USD', 'EUR', 'JPY']) {
    const list = await api('/cases?currency=' + currency);
    assert.deepEqual(list.map(r => r.id), [c.id]);
    assert.deepEqual((await api('/cases?currency=' + currency, 'GET', undefined, 200, other)), []);
    const overviewData = await api('/case-overview?currency=' + currency);
    assert.equal(overviewData.summary.total_cases, 1);
    assert.deepEqual(overviewData.summary.currencies_present, ['CNY', 'USD', 'EUR', 'JPY', 'GBP']);
    assert.equal(overviewData.charts.by_currency.find(g => g.value === currency).count, 1);
    for (const key of Object.keys(finance)) {
      for (const row of [list[0], overviewData.cases[0], snapshot]) assert.deepEqual(row[key], c[key]);
    }
    assert.equal(overviewData.summary.total_award_fen, null);
    assert.equal(overviewData.summary.total_exposure_fen, null);
  }
  for (const key of Object.keys(finance)) {
    for (const invalid of [null, Array(101).fill(item('CNY', '1')), [item('USD', '90071992547409.91'), item('USD', '0.01')],
      [item('CNY', '-1')], [item('XYZ', '1')], [item('USD', '1.001')], [item('JPY', '1', 'x\t')], [item('JPY', '1', '甲'.repeat(81))]]) {
      await api(route, 'PATCH', { version: c.version, [key]: invalid }, 400);
    }
  }
  await api(route, 'PATCH', { version: c.version, award_items: [] }, 403, viewer);
  await api(route, 'PATCH', { version: c.version, award_items: [] }, 403, other);
  await api(route, 'PATCH', { version: c.version - 1, award_items: [] }, 409);
  const priorAudit = audit();
  db.exec("CREATE TRIGGER fail_amount BEFORE INSERT ON case_amount_items WHEN NEW.kind='settled' BEGIN SELECT RAISE(ABORT, 'synthetic_failure'); END");
  await api(route, 'PATCH', { version: c.version, award_items: [], settled_items: [item('CNY', '2')] }, 500);
  db.exec('DROP TRIGGER fail_amount');
  assert.deepEqual(await detail(), snapshot);
  assert.deepEqual(audit(), priorAudit);
  await patch({ currency: 'USD' });
  assert.equal(c.award_amount_fen, 2000);
  for (const key of Object.keys(finance)) assert.deepEqual(c[key], snapshot[key]);
  await patch({ award_amount: '0', settled_amount: '4.56', exposure_amount: '' });
  assert.deepEqual(c.award_by_currency, { USD: '0' });
  assert.deepEqual(c.settled_by_currency, { USD: '456' });
  assert.deepEqual(c.exposure_items, []);
  await patch({ currency: 'JPY' });
  assert.deepEqual(c.settled_by_currency, { JPY: '456' });
  await patch({ award_items: [], settled_amount: null, exposure_items: [item('USD', '1')], exposure_amount: '2' });
  assert.deepEqual([c.award_items, c.settled_items, c.exposure_amount_fen], [[], [], null]);
  assert.deepEqual(c.exposure_by_currency, { USD: '100' });
  const keys = ['judgment_items', 'mediation_items', 'ruling_items'];
  const dispositions = Object.fromEntries(keys.map(key => [key, ['  ' + key + '\r\n首项 ', ' ', { content: '第二项' }]]));
  let result = await api('/cases', 'POST', { name: '合成裁判', subsidiary: '甲公司', close_method: '裁定',
    claims: ['独有诉请'], ...dispositions }, 201);
  const url = '/cases/' + result.id;
  assert.equal(result.close_method, '裁定');
  for (const keyword of ['独有诉请', ...keys]) {
    const query = '/cases?q=' + encodeURIComponent(keyword);
    assert.deepEqual((await api(query)).map(row => row.id), [result.id]);
    assert.deepEqual(await api(query, 'GET', undefined, 200, other), []);
  }
  for (const key of keys) {
    assert.deepEqual(result[key].map(r => [r.sort_order, r.content]), [[1, key + '\n首项'], [2, '第二项']]);
    const { version } = result;
    for (const cookie of [viewer, other]) await api(url, 'PATCH', { version, [key]: [] }, 403, cookie);
    for (const value of [null, '单项', [{}], ['a\tb'], ['\0'], ['𠀀'.repeat(1001)], Array(101).fill('项')]) {
      await api(url, 'PATCH', { version, [key]: value }, 400);
    }
    const items = Array.from({ length: 100 }, (_, i) => i ? String(i) : '𠀀'.repeat(1000));
    const replaced = await api(url, 'PATCH', { version, [key]: items });
    assert.deepEqual(replaced[key].map(r => r.content), items);
    for (const untouched of keys.filter(k => k !== key)) assert.deepEqual(replaced[untouched], result[untouched]);
    await api(url, 'PATCH', { version, [key]: [] }, 409);
    assert.deepEqual((await api(url)).case[key], replaced[key]);
    result = await api(url, 'PATCH', { version: replaced.version, [key]: [] });
    assert.deepEqual(result[key], []);
  }
  // 同时提交四类满额的 UTF-8 文本时超过通用 JSON 限制，仍须作为一次案件事务保存。
  const full = Object.fromEntries(['claims', ...keys].map(key => [key, Array(100).fill('𠀀'.repeat(1000))]));
  const maximum = await api('/cases', 'POST', { name: '合成满额', ...full }, 201);
  const updated = await api('/cases/' + maximum.id, 'PATCH', { version: maximum.version, ...full });
  for (const [key, items] of Object.entries(full)) {
    assert.deepEqual(maximum[key].map(row => row.content), items);
    assert.deepEqual(updated[key].map(row => row.content), items);
  }
  await api('/cases/' + maximum.id + '/contacts', 'POST', full, 413);
  const legacy = await api('/cases', 'POST', { name: '合成单笔', claim_amount: '0.00' }, 201);
  assert.deepEqual(legacy.claim_by_currency, { CNY: '0' });
  db.prepare('DELETE FROM case_claim_amounts WHERE case_id=?').run(legacy.id);
  assert.deepEqual((await api('/case-overview')).cases.find(row => row.id === legacy.id).claim_by_currency, { CNY: '0' });
  db.close();
}

let failure;
try {
  migration();
  await integration();
  console.log('010/011/012 migrations, dispositions, finance, claims, multi-currency amounts, attribution and exports passed');
} catch (error) {
  failure = error;
  console.error(error);
  process.exitCode = 1;
} finally {
  await resources.finish(failure);
}
