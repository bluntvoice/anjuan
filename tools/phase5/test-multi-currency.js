import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { startIdentityServer } from '../phase1/http-fixture.js';
import { TestResources } from '../phase1/test-resources.js';
import { runLocalMigrations } from '../../src/lib/local-migrations.js';
import { CURRENCY_CODES } from '../../public/js/currency.js';
import { overviewModel } from '../../public/js/overview-model.js';

// fx-rates 引用的全局审计连接也必须与工作树和真实数据库隔离。
process.env.DB_PATH = ':memory:';
const { parseBocVndHtml, parsePbocCcpr, syncOfficialFxRates, buildOverviewFxPayload, setFxEnabled } =
  await import('../../src/lib/fx-rates.js');
const resources = new TestResources(import.meta.url);
resources.database((await import('../../src/db.js')).db);
const root = resources.directory(fs.mkdtempSync(path.join(os.tmpdir(), 'anjuan-currency-')));
const folder = name => {
  const dir = path.join(root, name);
  fs.mkdirSync(dir);
  return dir;
};
const password = crypto.randomBytes(12).toString('base64');
let failure;

function migration() {
  const db = resources.database(new Database(':memory:'));
  const src = path.resolve(import.meta.dirname, '../../src');
  const files = name => fs.readdirSync(path.join(src, name)).filter(file => file.endsWith('.sql')).sort();
  for (const name of files('migrations')) db.exec(fs.readFileSync(path.join(src, 'migrations', name), 'utf8'));
  db.pragma('user_version = 32');
  const directory = folder('migrations');
  const target = '009_multi_currency.sql';
  for (const name of files('local-migrations').filter(name => name < target)) {
    fs.copyFileSync(path.join(src, 'local-migrations', name), path.join(directory, name));
  }
  runLocalMigrations(db, { directory });
  db.exec("INSERT INTO cases(name) VALUES('存量旧案')");
  db.exec("INSERT INTO case_expenses(case_id,kind,amount_fen,status) VALUES(1,'litigation',1000,'unpaid')");
  db.exec("INSERT INTO fee_items(case_id,label,status) VALUES(1,'律师费','unpaid')");
  const sql = fs.readFileSync(path.join(src, 'local-migrations', target), 'utf8');
  fs.writeFileSync(path.join(directory, target), sql + '\nINSERT INTO missing_ccy_table VALUES(1);', 'utf8');
  assert.throws(() => runLocalMigrations(db, { directory }), /missing_ccy_table/);
  assert(!db.pragma('table_info(cases)').some(col => col.name === 'currency'));
  assert(!db.pragma('table_info(case_expenses)').some(col => col.name === 'currency'));
  assert(!db.pragma('table_info(fee_items)').some(col => col.name === 'currency'));
  assert.deepEqual(runLocalMigrations(db), [target, '010_case_claims_and_attribution_date.sql', '011_case_finance_multi_currency.sql', '012_case_disposition_items.sql']);
  assert.deepEqual(runLocalMigrations(db), []);
  assert.equal(db.pragma('user_version', { simple: true }), 32);
  assert.equal(db.prepare('SELECT currency FROM cases WHERE id=1').pluck().get(), 'CNY');
  assert.equal(db.prepare('SELECT currency FROM case_expenses WHERE id=1').pluck().get(), 'CNY');
  assert.equal(db.prepare('SELECT currency FROM fee_items WHERE id=1').pluck().get(), 'CNY');
  assert.throws(() => db.exec("UPDATE cases SET currency='BTC' WHERE id=1"), /CHECK/);
  assert.throws(() => db.exec("UPDATE case_expenses SET currency='BTC' WHERE id=1"), /CHECK/);
  assert.throws(() => db.exec("UPDATE fee_items SET currency='BTC' WHERE id=1"), /CHECK/);
  for (const code of ['CNY', 'USD', 'EUR', 'JPY', 'HKD', 'GBP', 'SGD', 'AUD', 'CHF', 'KRW', 'THB', 'VND']) {
    db.prepare('UPDATE cases SET currency=? WHERE id=1').run(code);
  }
  db.close();
}

async function integration() {
  const live = folder('live');
  const server = await startIdentityServer({ database: path.join(live, 'anjian.db'), filesRoot: path.join(live, '案件夹') });
  resources.directory(server.root);
  resources.cleanup('multi-currency backend', () => server.stop(), 20);
  async function api(account, route, method = 'GET', body, status = 200, code) {
    const result = await server.request('/api' + route, { method, cookie: account?.cookie, body });
    assert.equal(result.status, status, [method, route, result.status, result.json?.code].join(' '));
    if (code) assert.equal(result.json?.code, code);
    return result.json;
  }
  const boot = await server.request('/api/bootstrap/initialize', { method: 'POST',
    headers: { 'X-Anjuan-Bootstrap': server.key }, body: { username: 'CcyAdmin', password } });
  assert.equal(boot.status, 201);
  const loginRes = await server.request('/api/login', { method: 'POST', body: { username: 'CcyAdmin', password } });
  const admin = { cookie: loginRes.cookie, user: loginRes.json.user };

  const opts = await api(admin, '/case-options');
  assert.deepEqual(opts.currencies.map(c => c.code), CURRENCY_CODES);
  assert.deepEqual(CURRENCY_CODES.slice(0, 4), ['CNY', 'USD', 'EUR', 'JPY']);
  assert(CURRENCY_CODES.includes('THB') && CURRENCY_CODES.includes('VND'));

  await api(admin, '/cases', 'POST', { name: '非法币种案', currency: 'BTC' }, 400);

  const cnyCase = await api(admin, '/cases', 'POST', {
    name: '国内买卖合同案', subsidiary: '华东公司', claim_amount: '1200000.00', exposure_amount: '400000.00',
    accepted_at: '2026-03-01',
  }, 201);
  assert.equal(cnyCase.currency, 'CNY');

  const usdCase = await api(admin, '/cases', 'POST', {
    name: '美国跨境经销纠纷', subsidiary: '北美公司', currency: 'USD', claim_amount: '500000.00',
    exposure_amount: '150000.00', accepted_at: '2026-04-10',
  }, 201);
  assert.equal(usdCase.currency, 'USD');

  const thbCase = await api(admin, '/cases', 'POST', {
    name: '曼谷工厂建设纠纷', subsidiary: '东南亚公司', currency: 'THB', claim_amount: '3500000.00',
    accepted_at: '2026-05-05',
  }, 201);
  assert.equal(thbCase.currency, 'THB');

  const vndCase = await api(admin, '/cases', 'POST', {
    name: '河内供应链采购案', subsidiary: '东南亚公司', currency: 'VND', claim_amount: '250000000.00',
    accepted_at: '2026-06-01',
  }, 201);
  assert.equal(vndCase.currency, 'VND');

  // 律师费默认继承案件主币种 USD，也允许逐笔覆盖为 CNY
  const usdFee = await api(admin, `/cases/${usdCase.id}/fees`, 'POST', {
    agreed_amount: '20000.00', payable_percent: '50', status: 'paid', note: '美国律所首期',
  }, 201);
  assert.equal(usdFee.currency, 'USD');
  assert.equal(usdFee.payable_amount, '10000.00');

  const cnyFeeOnUsdCase = await api(admin, `/cases/${usdCase.id}/fees`, 'POST', {
    currency: 'CNY', agreed_amount: '80000.00', payable_percent: '100', status: 'unpaid', note: '境内协同律师费',
  }, 201);
  assert.equal(cnyFeeOnUsdCase.currency, 'CNY');

  await api(admin, `/cases/${usdCase.id}/fees`, 'POST', {
    currency: 'INVALID', agreed_amount: '100', payable_percent: '100', status: 'unpaid',
  }, 400, 'fee_currency_invalid');

  const feeList = await api(admin, `/cases/${usdCase.id}/fees`);
  assert.deepEqual(feeList.totals_by_currency, {
    unpaid: { CNY: '8000000' },
    paid: { USD: '1000000' },
  });

  // 案件费用默认继承案件主币种，也允许逐笔切换币种
  const usdExpense = await api(admin, `/cases/${usdCase.id}/expenses`, 'POST', {
    kind: 'litigation', amount: '3500.00', status: 'paid', note: '仲裁受理费',
  }, 201);
  assert.equal(usdExpense.currency, 'USD');

  const hkdExpense = await api(admin, `/cases/${usdCase.id}/expenses`, 'POST', {
    kind: 'other', name: '香港公证费', currency: 'HKD', amount: '6200.00', status: 'unpaid', note: '',
  }, 201);
  assert.equal(hkdExpense.currency, 'HKD');

  await api(admin, `/cases/${usdCase.id}/expenses`, 'POST', {
    kind: 'litigation', currency: 'NOPE', amount: '100', status: 'unpaid',
  }, 400, 'expense_currency_invalid');

  const expList = await api(admin, `/cases/${usdCase.id}/expenses`);
  assert.deepEqual(expList.totals_by_currency, {
    unpaid: { HKD: '620000' },
    paid: { USD: '350000' },
  });

  // 案件列表按币种筛选
  const onlyThb = await api(admin, '/cases?currency=THB');
  assert.deepEqual(onlyThb.map(c => c.id), [thbCase.id]);
  await api(admin, '/cases?currency=NOPE', 'GET', undefined, 400);

  // 统计总览：严格分币种汇总，绝不跨币种相加
  const ov = await api(admin, '/case-overview');
  assert.deepEqual(ov.summary.currencies_present, ['CNY', 'USD', 'THB', 'VND']);
  assert.deepEqual(ov.summary.claim_by_currency, {
    CNY: '120000000',
    USD: '50000000',
    THB: '350000000',
    VND: '25000000000',
  });
  assert.deepEqual(ov.summary.exposure_by_currency, {
    CNY: '40000000',
    USD: '15000000',
  });
  assert.deepEqual(ov.summary.lawyer_fee_payable_by_currency, { CNY: '8000000', USD: '1000000' });
  assert.deepEqual(ov.summary.lawyer_fee_paid_by_currency, { USD: '1000000' });
  assert.deepEqual(ov.summary.lawyer_fee_unpaid_by_currency, { CNY: '8000000' });
  assert.deepEqual(ov.summary.expense_total_by_currency, { USD: '350000', HKD: '620000' });
  assert.deepEqual(ov.summary.total_cost_by_currency, { CNY: '8000000', USD: '1350000', HKD: '620000' });
  assert.equal(ov.charts.by_currency.length, 4);

  const seaSub = ov.charts.by_subsidiary.find(g => g.value === '东南亚公司');
  assert.deepEqual(seaSub.claim_by_currency, { THB: '350000000', VND: '25000000000' });

  // 按币种筛选统计总览
  const usdOv = await api(admin, '/case-overview?currency=USD');
  assert.deepEqual(usdOv.cases.map(c => c.id), [usdCase.id]);
  assert.deepEqual(usdOv.summary.claim_by_currency, { USD: '50000000' });

  // 离线 HTML 导出安全与数据一致
  const html = await server.request('/api/case-overview/export.html', { cookie: admin.cookie });
  assert.equal(html.status, 200);
  assert.doesNotMatch(html.text, /https?:\/\/|innerHTML|<img|<link|<script src=/i);
  const embedded = JSON.parse(html.text.match(/<script type="application\/json" id="anjuan-report-data">([\s\S]*?)<\/script>/)[1]);
  assert.deepEqual(embedded.summary.claim_by_currency, ov.summary.claim_by_currency);

  // CSV 导出包含币种列与混合币种费用分列文本
  const csv = await server.request('/api/case-overview/export.csv', { cookie: admin.cookie });
  assert.equal(csv.status, 200);
  assert(csv.text.includes('币种'));
  assert(csv.text.includes('THB ฿ · 泰铢'));
  assert(csv.text.includes('VND ₫ · 越南盾'));
  assert(csv.text.includes('CNY 80000.00 + USD 10000.00'));
  assert(csv.text.includes('USD 3500.00 + HKD 6200.00'));

  // 默认关闭汇率联网，refresh 返回 403 fx_disabled
  const fxInit = await api(admin, '/fx-settings');
  assert.equal(fxInit.enabled, false);
  await api(admin, '/fx-rates/refresh', 'POST', {}, 403, 'fx_disabled');
  assert.equal(ov.fx.enabled, false);

  // 非管理员无权读写 fx-settings
  await api(admin, '/users', 'POST', { username: 'CcyViewer', password, role_key: 'viewer' }, 201);
  const viewerLogin = await server.request('/api/login', { method: 'POST', body: { username: 'CcyViewer', password } });
  const viewer = { cookie: viewerLogin.cookie };
  await api(viewer, '/fx-settings', 'GET', undefined, 403);
  await api(viewer, '/fx-settings', 'PUT', { enabled: true }, 403);

  // 解析人行中间价 + 中行越南盾折算价 + BigInt 精确折算 + 离线缓存回退（零真实外联）
  const mockPboc = {
    data: { lastDate: '2026-12-25 09:15' },
    records: [
      { vrtEName: 'USD/CNY', price: '6.7004' },
      { vrtEName: 'EUR/CNY', price: '7.1619' },
      { vrtEName: '100JPY/CNY', price: '4.1342' },
      { vrtEName: 'HKD/CNY', price: '0.85483' },
      { vrtEName: 'GBP/CNY', price: '8.5541' },
      { vrtEName: 'SGD/CNY', price: '5.1491' },
      { vrtEName: 'AUD/CNY', price: '4.3628' },
      { vrtEName: 'CHF/CNY', price: '7.7482' },
      { vrtEName: 'CNY/KRW', price: '199.57' },
      { vrtEName: 'CNY/THB', price: '5.0698' },
    ],
  };
  const mockBocHtml = `<table><tr data-currency='越南盾'><td>越南盾</td><td></td><td>0.0245</td><td></td><td>0.0271</td><td>0.0257</td><td class="pjrq">2026/12/27 10:30:00</td></tr></table>`;
  const parsedPboc = parsePbocCcpr(mockPboc);
  assert.equal(parsedPboc.pbocDate, '2026-12-25 09:15');
  assert.deepEqual([parsedPboc.rates.USD.num, parsedPboc.rates.USD.den], ['67004', '10000']);
  assert.deepEqual([parsedPboc.rates.JPY.num, parsedPboc.rates.JPY.den], ['41342', '1000000']);
  assert.deepEqual([parsedPboc.rates.THB.num, parsedPboc.rates.THB.den], ['10000', '50698']);
  const parsedBoc = parseBocVndHtml(mockBocHtml);
  assert.equal(parsedBoc.bocDate, '2026-12-27 10:30');
  assert.deepEqual([parsedBoc.rate.num, parsedBoc.rate.den], ['257', '1000000']);

  const liveDb = resources.database(new Database(server.database));
  setFxEnabled(liveDb, true, 'test-admin');
  const synced = await syncOfficialFxRates(liveDb, {
    // 使用当前同步日，防止生产模式的回环服务将固定报价样本视为过期并联网刷新。
    force: true,
    fetcher: async (url) => {
      if (url.includes('chinamoney.com.cn')) return new Response(JSON.stringify(mockPboc), { status: 200 });
      if (url.includes('boc.cn')) return new Response(mockBocHtml, { status: 200 });
      throw new Error('unexpected url: ' + url);
    },
  });
  assert.equal(synced.fresh, true);
  assert.equal(synced.sync_error, '');
  assert.equal(synced.snapshot.rates.VND.source, 'boc');

  // 断网兜底：保留上次缓存不丢失
  const offlineFallback = await syncOfficialFxRates(liveDb, {
    today: '2026-12-28',
    force: true,
    fetcher: async () => { throw new Error('offline'); },
  });
  assert.equal(offlineFallback.fresh, false);
  assert(offlineFallback.sync_error.includes('同步失败'));
  assert.equal(offlineFallback.snapshot.rates.USD.quote, '1USD=6.7004CNY');
  liveDb.close();

  // 开启汇率并已缓存快照后，统计总览自动按 BigInt 折合人民币且离线导出零 URL
  const ovFx = await api(admin, '/case-overview');
  assert.equal(ovFx.fx.enabled, true);
  assert.equal(ovFx.fx.ready, true);
  assert.equal(ovFx.fx.pboc_date, '2026-12-25 09:15');
  assert.equal(ovFx.fx.boc_date, '2026-12-27 10:30');
  assert.equal(ovFx.summary.fx_converted_any, true);
  assert.equal(ovFx.summary.fx_used_pboc, true);
  assert.equal(ovFx.summary.fx_used_boc, true);
  // 校验精确 BigInt 折算：CNY 1,200,000 + USD 500,000*6.7004 (3,350,200) + THB 3,500,000/5.0698 (690,362.54) + VND 250,000,000*0.000257 (64,250)
  const expectedClaimCnyFen = 120000000n + 335020000n + 69036254n + 6425000n;
  assert.equal(ovFx.summary.claim_cny.cny_fen, String(expectedClaimCnyFen));
  assert.deepEqual(ovFx.summary.claim_cny.missing, {});
  // 敞口：CNY 400000 + USD 150000。成本：CNY 80000 + USD 13500 + HKD 6200。
  assert.equal(ovFx.summary.exposure_cny.cny_fen, String(40000000n + 100506000n));
  assert.equal(ovFx.summary.total_cost_cny.cny_fen, String(8000000n + 9045540n + 529995n));

  const fxHtml = await server.request('/api/case-overview/export.html', { cookie: admin.cookie });
  assert.equal(fxHtml.status, 200);
  assert.doesNotMatch(fxHtml.text, /https?:\/\/|innerHTML|<img|<link|<script src=/i);
  const fxEmbedded = JSON.parse(fxHtml.text.match(/<script type="application\/json" id="anjuan-report-data">([\s\S]*?)<\/script>/)[1]);
  assert.equal(fxEmbedded.fx.pboc_date, '2026-12-25 09:15');
  assert.equal(fxEmbedded.summary.claim_cny.cny_fen, String(expectedClaimCnyFen));
  assert.deepEqual(fxEmbedded.summary.exposure_cny, ovFx.summary.exposure_cny);
  assert.deepEqual(fxEmbedded.summary.total_cost_cny, ovFx.summary.total_cost_cny);
  const modelCheck = overviewModel().convertBucketToCny({ USD: '10000', VND: '1000000' }, buildOverviewFxPayload({ enabled: true, snapshot: synced.snapshot }));
  assert.equal(modelCheck.cny_fen, String(67004n + 257n));
}

try {
  migration();
  await integration();
  console.log('Multi-currency passed: 009 migration, case/fee/expense CRUD, overview split buckets, HTML & CSV export');
} catch (error) {
  failure = error;
  console.error(error);
  process.exitCode = 1;
} finally {
  await resources.finish(failure);
}
