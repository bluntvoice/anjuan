import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { crc32, inflateRawSync } from 'node:zlib';
import Database from 'better-sqlite3';
import { startIdentityServer } from '../phase1/http-fixture.js';
import { TestResources } from '../phase1/test-resources.js';
import { overviewModel } from '../../public/js/overview-model.js';
import { overviewXlsx } from '../../src/lib/overview-export-xlsx.js';
import { todayCN } from '../../src/lib/dates.js';

const resources = new TestResources(import.meta.url);
const model = overviewModel();
const parts = ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels',
  'xl/styles.xml', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml'];

// Read back the specific ZIP32 subset emitted here, checking both directory and payload.
function unzip(buffer) {
  const end = buffer.length - 22;
  assert.equal(buffer.readUInt32LE(end), 0x06054b50);
  assert.equal(buffer.readUInt32LE(end + 4), 0);
  assert.equal(buffer.readUInt16LE(end + 20), 0);
  assert.equal(buffer.readUInt16LE(end + 8), parts.length);
  assert.equal(buffer.readUInt16LE(end + 10), parts.length);
  const start = buffer.readUInt32LE(end + 16);
  assert.equal(start + buffer.readUInt32LE(end + 12), end);
  const entries = new Map();
  let pos = start, local = 0;
  for (let i = 0; i < parts.length; i++) {
    assert.equal(buffer.readUInt32LE(pos), 0x02014b50);
    assert.equal(buffer.readUInt32LE(pos + 42), local);
    assert.equal(buffer.readUInt32LE(local), 0x04034b50);
    assert.equal(buffer.readUInt16LE(local + 6), 0x0800);
    assert.equal(buffer.readUInt16LE(local + 8), 8);
    assert.deepEqual(buffer.subarray(pos + 6, pos + 32), buffer.subarray(local + 4, local + 30));
    const size = buffer.readUInt16LE(pos + 28);
    const name = buffer.toString('utf8', pos + 46, pos + 46 + size);
    assert.equal(buffer.toString('utf8', local + 30, local + 30 + size), name);
    const offset = local + 30 + size + buffer.readUInt16LE(local + 28);
    local = offset + buffer.readUInt32LE(pos + 20);
    const bytes = inflateRawSync(buffer.subarray(offset, local));
    assert.equal(bytes.length, buffer.readUInt32LE(pos + 24));
    assert.equal(crc32(bytes), buffer.readUInt32LE(pos + 16));
    const xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"/);
    assert.doesNotMatch(xml, /[\x00-\x08\x0b\x0c\x0e-\x1f]|&(?!(?:amp|lt|gt|quot|apos|#13);)|<f\b/);
    const stack = [];
    for (const [, close, tag, empty] of xml.matchAll(/<(\/?)(\w+)\b[^<>]*?(\/?)>/g)) {
      if (close) assert.equal(stack.pop(), tag, name);
      else if (!empty) stack.push(tag);
    }
    assert.deepEqual(stack, []);
    entries.set(name, xml);
    pos += 46 + size + buffer.readUInt16LE(pos + 30) + buffer.readUInt16LE(pos + 32);
  }
  assert.equal(local, start);
  assert.equal(pos, end);
  assert.deepEqual(new Set(entries.keys()), new Set(parts));
  const [types, root, book, rels, styles, ledger, summary] = parts.map(name => entries.get(name));
  assert.match(root, /officeDocument" Target="xl\/workbook.xml"/);
  for (const name of ['styles.xml', 'worksheets/sheet1.xml', 'worksheets/sheet2.xml']) {
    assert(types.includes('PartName="/xl/' + name + '"'));
    assert(rels.includes('Target="' + name + '"'));
  }
  assert.match(book, /<sheet name="案件台账".*r:id="rId1".*<sheet name="汇总统计".*r:id="rId2"/s);
  assert.match(styles, /formatCode="#,##0.00"/);
  for (const style of ['<b/>', 'patternType="solid"', 'style="thin"', 'style="hair"', 'wrapText="1"']) assert(styles.includes(style));
  for (const sheet of [ledger, summary]) assert.match(sheet, /<worksheet xmlns="[^"]+">.*<sheetData>.*<\/sheetData>.*<\/worksheet>/s);
  return { ledger, summary };
}

function rows(sheet) {
  return Array.from(sheet.matchAll(/<row [^>]+>(.*?)<\/row>/gs), row =>
    Array.from(row[1].matchAll(/<c [^>]+>.*?<\/c>/gs), cell => cell[0]));
}

function checkBoundaries() {
  const claims = Array.from({ length: 100 }, () => ({ content: '诉'.repeat(1000) }));
  const values = ['\x00=1+1', '  ＋2', '\ufeff－3', '＠cmd', '＝4', '\t5', '\r6', '\n7', ' -8'];
  const cases = values.map((name, i) => ({ name, claims: i ? [] : claims, created_at: '2026-01-01',
    currency: 'CNY', status: 'active', risk_level: 'normal', deadlines_due_total: 2, deadlines_on_time: 1 }));
  const { ledger, summary } = unzip(overviewXlsx({ cases, filters: {}, today: todayCN(), scope_label: '合成',
    ...model.aggregate(cases, '2026') }));
  const [headers, ...data] = rows(ledger);
  assert.equal(data.length, cases.length);
  for (const [i, value] of values.entries()) {
    assert(data[i][0].includes('&apos;' + value.replace('\x00', '').replace('\r', '&#13;')));
  }
  assert(headers.at(-1).includes('诉讼请求（续'));
  assert(data[0].at(-1).includes('100. ' + claims[99].content));
  assert.equal(ledger.match(/诉{1000}/g).length, 100);
  assert.match(summary, /50%/);
}

async function integration() {
  const server = await startIdentityServer();
  resources.directory(server.root);
  resources.cleanup('xlsx backend', () => server.stop(), 20);
  const password = randomBytes(12).toString('base64');
  const user = { username: 'ExcelAdmin', password };
  const init = await server.request('/api/bootstrap/initialize', { method: 'POST',
    headers: { 'X-Anjuan-Bootstrap': server.key }, body: user });
  assert.equal(init.status, 201);
  async function login(username) {
    const r = await server.request('/api/login', { method: 'POST', body: { username, password } });
    assert.equal(r.status, 200);
    return r.cookie;
  }
  const admin = await login(user.username);
  async function create(path, body) {
    const r = await server.request('/api/' + path, { method: 'POST', cookie: admin, body });
    assert.equal(r.status, 201, path + ' ' + r.json?.error);
    return r.json;
  }
  const path = '/api/case-overview/export.xlsx';
  assert.equal((await server.request(path)).status, 401);
  assert.equal((await server.request(path + '?year=bad', { cookie: admin })).status, 400);
  const subsidiary = '甲公司';
  await create('users', { username: 'ExcelViewer', password, role_key: 'viewer',
    data_scope: 'scoped', scope_subsidiary: subsidiary });
  const cookie = await login('ExcelViewer');
  const mixed = await create('cases', { name: '跨境合同纠纷', subsidiary, risk_level: 'major',
    attributed_at: '2024-06-03', accepted_at: '2025-01-01', claims: ['支付本金', '支付利息 & <费用> "\''],
    currency: 'CNY', claim_items: [{ currency: 'CNY', amount: '1000000' }, { currency: 'USD', amount: '50000' }],
    exposure_amount: '0.01', settled_amount: '12.34', award_amount: '9999999999999.99',
    case_no: '=1+1', opponent: '+SUM(A1)', note: '@cmd' });
  await create('cases/' + mixed.id + '/fees', { currency: 'USD', agreed_amount: '10', payable_percent: '100', status: 'paid' });
  await create('cases/' + mixed.id + '/expenses', { currency: 'VND', kind: 'litigation', amount: '3500', status: 'paid' });
  await create('cases', { name: '超大额案', subsidiary, claim_amount: '90071992547409.91', risk_level: 'important' });
  await create('cases', { name: '普通案', subsidiary, claim_amount: '1234.56',
    award_items: [{ currency: 'CNY', amount: '100000' }, { currency: 'USD', amount: '20000' }],
    settled_items: [{ currency: 'USD', amount: '20' }, { currency: 'USD', amount: '0.01' }],
    exposure_items: [{ currency: 'VND', amount: '3500' }, { currency: 'USD', amount: '3' }] });
  await create('cases', { name: '越权不可见', subsidiary: '乙公司', claims: ['支付本金'], claim_amount: '88888.88' });

  async function download(query = '') {
    const r = await fetch(server.address + path + query, { headers: { Cookie: cookie }, signal: AbortSignal.timeout(8000) });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    assert.equal(r.headers.get('content-disposition'), 'attachment; filename=anjuan-' + todayCN() + '.xlsx');
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const result = unzip(Buffer.from(await r.arrayBuffer()));
    assert.doesNotMatch(result.ledger + result.summary, /越权不可见|乙公司|88888\.88/);
    return result;
  }

  const { ledger, summary } = await download();
  const [headers, ...data] = rows(ledger);
  const labels = Object.entries(model.columns).map(([key, label]) => label + (key.endsWith('_fen') ? '（原币）' : ''));
  labels.push('诉讼请求');
  assert.equal(headers.length, labels.length);
  headers.forEach((cell, i) => assert(cell.includes('>' + labels[i] + '</t>')));
  assert.equal(data.length, 3);
  assert.match(ledger, /<pane ySplit="1"[^>]*state="frozen"/);
  assert.match(ledger, /<autoFilter ref="A1:[A-Z]+4"/);
  const widths = Array.from(ledger.matchAll(/<col [^>]*width="(\d+)"/g), m => Number(m[1]));
  assert.equal(widths.length, labels.length);
  assert(widths.every(w => w >= 12 && w <= 60) && new Set(widths).size > 1);
  const column = key => Object.keys(model.columns).indexOf(key);
  const claim = column('claim_amount_fen');
  const caseRow = name => data.find(row => row[0].includes(name));
  assert.match(caseRow('普通案')[claim], /t="n" s="3"><v>1234\.56<\/v>/);
  assert.match(caseRow('超大额案')[claim], /t="inlineStr".*>90071992547409\.91<\/t>/);
  const row = caseRow('跨境合同纠纷');
  assert.match(row[claim], /t="inlineStr".*>CNY 1000000\.00 \+ USD 50000\.00<\/t>/);
  assert.match(row[column('lawyer_fee_payable_fen')], /t="inlineStr".*>USD 10\.00<\/t>/);
  assert.match(row[column('award_amount_fen')], /t="n" s="3"><v>9999999999999\.99<\/v>/);
  assert.match(row[column('exposure_amount_fen')], /t="n" s="3"><v>0\.01<\/v>/);
  assert.match(row[column('attributed_at')], />2024-06-03<\/t>/);
  assert.match(row.at(-1), /1\. 支付本金\n2\. 支付利息 &amp; &lt;费用&gt; &quot;&apos;/);
  for (const value of ['=1+1', '+SUM(A1)', '@cmd']) assert(ledger.includes('>&apos;' + value + '</t>'));
  assert.match(summary, /限定范围：分子公司 · 甲公司/);
  assert.doesNotMatch(summary, /折合人民币/);
  const metric = (sheet, label, value, code = '') => assert(rows(sheet).some(([key, cell, unit]) =>
    key.includes('>' + label + '</t>') && cell.includes('>' + value + '</') && (!code || unit?.includes('>' + code + '</t>'))),
  label + ' ' + value + ' ' + code);
  for (const [label, value] of [['统计日', todayCN()], ['案件总数', 3], ['在办', 3], ['已结', 0], ['搁置', 0],
    ['重大风险', 1], ['重要风险', 1], ['期限达标率', '暂无到期项']]) metric(summary, label, value);

  const query = '?year=2024&q=' + encodeURIComponent('支付本金');
  const setting = resources.database(new Database(server.database)).prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)');
  setting.run('fx_enabled', 'true');
  assert.match((await download(query)).summary, /暂无官方汇率快照/);
  const snapshot = { pboc_date: '2026-12-23', boc_date: '2026-12-24',
    rates: { USD: { num: '7', den: '1', source: 'pboc' }, VND: { num: '1', den: '3500', source: 'boc' } } };
  setting.run('fx_snapshot', JSON.stringify(snapshot));
  const filtered = await download(query);
  assert.equal(rows(filtered.ledger).length, 2);
  assert.doesNotMatch(filtered.ledger, /普通案|超大额案/);
  const sheet = filtered.summary;
  assert.match(sheet, /归属或结案年：2024\n关键词：支付本金/);
  metric(sheet, '案件总数', 1);
  metric(sheet, '诉讼标的额', '1000000.00', 'CNY');
  metric(sheet, '诉讼标的额', '50000.00', 'USD');
  metric(sheet, '风险敞口', '0.01', 'CNY');
  metric(sheet, '裁判或调解额', '9999999999999.99', 'CNY');
  metric(sheet, '已回款或赔付', '12.34', 'CNY');
  metric(sheet, '律师费应付', '10.00', 'USD');
  metric(sheet, '案件费用', '3500.00', 'VND');
  metric(sheet, '诉讼标的额（折合人民币）', '1350000.00', 'CNY');
  metric(sheet, '案件费用（折合人民币）', '1.00', 'CNY');
  assert.match(sheet, /2026-12-23.*中国外汇交易中心.*2026-12-24.*中国银行/s);
  const financeQuery = '?currency=VND';
  const finance = await download(financeQuery);
  const [, amounts] = rows(finance.ledger);
  assert.equal(rows(finance.ledger).length, 2);
  assert.match(amounts[column('award_amount_fen')], /t="inlineStr".*>CNY 100000\.00 \+ USD 20000\.00<\/t>/);
  assert.match(amounts[column('settled_amount_fen')], /t="inlineStr".*>USD 20\.01<\/t>/);
  assert.match(amounts[column('exposure_amount_fen')], /t="inlineStr".*>USD 3\.00 \+ VND 3500\.00<\/t>/);
  metric(finance.summary, '裁判或调解额', '20000.00', 'USD');
  metric(finance.summary, '已回款或赔付', '20.01', 'USD');
  metric(finance.summary, '风险敞口', '3500.00', 'VND');
  metric(finance.summary, '裁判或调解额（折合人民币）', '240000.00', 'CNY');
  metric(finance.summary, '已回款或赔付（折合人民币）', '140.07', 'CNY');
  metric(finance.summary, '风险敞口（折合人民币）', '22.00', 'CNY');
  const financeCsv = await server.request('/api/case-overview/export.csv' + financeQuery, { cookie });
  assert.match(financeCsv.text, /"CNY 100000\.00 \+ USD 20000\.00","USD 20\.01","USD 3\.00 \+ VND 3500\.00"/);
  const html = await server.request('/api/case-overview/export.html' + financeQuery, { cookie });
  const offline = JSON.parse(html.text.match(/id="anjuan-report-data">([\s\S]*?)<\/script>/)[1]);
  assert.equal(offline.cases.length, 1);
  assert.deepEqual(offline.cases[0].exposure_by_currency, { USD: '300', VND: '350000' });
  assert.deepEqual(['award','settled','exposure'].map(k => offline.summary[k + '_cny'].cny_fen), ['24000000', '14007', '2200']);
  delete snapshot.rates.USD;
  setting.run('fx_snapshot', JSON.stringify(snapshot));
  assert.match((await download(query)).summary, /缺少汇率未计入：USD/);
  const csv = await server.request('/api/case-overview/export.csv' + query, { cookie });
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type'), /^text\/csv/);
  assert.match(csv.text, /跨境合同纠纷.*'=1\+1.*CNY 1000000\.00 \+ USD 50000\.00/);
  assert.doesNotMatch(csv.text, /越权不可见|普通案|超大额案/);
}

let failure;
try {
  checkBoundaries();
  await integration();
  console.log('Overview XLSX passed: ZIP, OOXML, scope, filters, precision, protection, FX and CSV');
} catch (error) {
  failure = error;
  console.error(error);
  process.exitCode = 1;
} finally {
  await resources.finish(failure);
}
