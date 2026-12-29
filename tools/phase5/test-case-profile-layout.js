// 与 test-overview-layout.js 共用外置 PLAYWRIGHT_PATH；本测试只使用本地回环服务及合成案件。
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { startIdentityServer } from '../phase1/http-fixture.js';
import { TestResources } from '../phase1/test-resources.js';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const resources = new TestResources(import.meta.url);
const errors = [];
const expected = '1. CNY ¥10,000.00 · 本金\n2. USD $10,000.00';
const claims = Array.from({ length: 10 }, (_, i) => '合成请求' + (i + 1) + '，支付合同款及相应利息。');

async function setup() {
  const server = await startIdentityServer();
  resources.directory(server.root);
  resources.cleanup('local server', () => server.stop(), 20);
  const user = { username: 'LayoutAdmin', password: randomBytes(12).toString('base64') };
  const post = (route, body, options) => server.request('/api/' + route, { method: 'POST', body, ...options });
  const init = await post('bootstrap/initialize', user, { headers: { 'X-Anjuan-Bootstrap': server.key } });
  assert.equal(init.status, 201);
  const { cookie } = await post('login', user);
  const created = await post('cases', {
    name: '甲公司诉乙公司技术服务合同纠纷', subsidiary: '华东分公司', department: '法务部',
    risk_level: 'important', claims, claim_items: [
      { currency: 'CNY', amount: '10000.00', label: '本金' }, { currency: 'USD', amount: '10000' },
    ],
  }, { cookie });
  assert.equal(created.status, 201);
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  resources.cleanup('Edge', () => browser.close(), 10);
  const page = await browser.newPage({ baseURL: server.address });
  page.setDefaultTimeout(8000);
  await page.context().addCookies([{ name: 'anjian_sess', value: cookie.slice(cookie.indexOf('=') + 1), url: server.address }]);
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== server.address) {
      errors.push('unexpected external request ' + url.origin);
      return route.abort();
    }
    if (url.pathname === '/api/sync/state') {
      // 覆盖默认不会出现的双端冲突对照卡，不连接实际同步服务。
      const response = await route.fetch();
      const state = await response.json();
      state.mode = 'desktop';
      state.desktop.conflict = { local: { cases_count: 1 }, remote: { revision: 3, cases_count: 2 } };
      return route.fulfill({ json: state });
    }
    return route.continue();
  });
  return { page, caseId: created.json.id };
}

async function measure(page, name, width, skin) {
  await page.setViewportSize({ width, height: 900 });
  if (name === 'profile') await page.click('.theme-card[data-skin-value="' + skin + '"]');
  else await page.evaluate(value => { document.documentElement.dataset.skin = value; }, skin);
  const metrics = await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const all = selector => [...document.querySelectorAll(selector)].filter(n => n.getClientRects().length);
    const rect = n => n.getBoundingClientRect();
    const spread = a => Math.max(...a) - Math.min(...a);
    const overflow = all('html, body, main, .panel, .panel-body, .claim-block, .claim-row, .claim-amount-row, .claim-money, .case-card, .intake-modal-body, .settings-row, .settings-actions, .sync-status-bar, .sync-side-card, .claim-editor-foot')
      .filter(n => n.scrollWidth > n.clientWidth + 0.5).map(n => [n.id || n.className || n.tagName, n.scrollWidth - n.clientWidth]);
    const editors = {};
    for (const id of ['new-case-form', 'edit-form', 'case-claims']) {
      const rows = all('#' + id + ' .claim-row');
      if (!rows.length) continue;
      const boxes = rows.map(row => rect(row.querySelector('textarea')));
      editors[id] = {
        count: rows.length, left: boxes[0].left, delta: spread(boxes.map(b => b.left)),
        topDelta: Math.max(...rows.map((row, i) => Math.abs(rect(row.querySelector('.claim-remove')).top - boxes[i].top))),
      };
    }
    const foot = document.querySelector('.claim-editor-foot');
    const actions = all('.claim-editor-actions button').map(rect);
    const filters = all('#case-filters input, #case-filters select, #chip-untyped').map(rect);
    return {
      skin: document.documentElement.dataset.skin, overflow, editors,
      ...(foot && { rightDelta: Math.abs(rect(foot).right - actions[1].right), actionsTopDelta: spread(actions.map(b => b.top)),
        gap: actions[1].left - actions[0].right }),
      ...(filters.length && { filterHeight: filters[0].height, filterRows: new Set(filters.map(b => b.top)).size, filterHeightDelta: spread(filters.map(b => b.height)) }),
      rowHeights: [...new Set(all('.claim-amount-row :is(input, select), .claim-remove').map(n => rect(n).height))],
      ...(document.querySelector('#change-display-name') && {
        nicknameTopDelta: spread(all('#change-display-name :is(input, button)').map(n => rect(n).top)),
      }),
      settingsHeights: [...new Set(all('.profile-page .btn, .profile-page input:not([type=checkbox]), #profile-security-toggle')
        .map(n => rect(n).height))],
    };
  });
  console.log(name, width, skin, JSON.stringify(metrics));
  assert.equal(metrics.skin, skin);
  assert.deepEqual(metrics.overflow, []);
  for (const editor of Object.values(metrics.editors)) {
    assert.equal(editor.count, claims.length);
    assert(editor.delta <= 0.5 && editor.topDelta <= 0.5);
  }
  if (name === 'case' || name === 'new') assert.deepEqual(metrics.rowHeights, [width <= 720 ? 44 : 36]);
  if (name === 'case') {
    assert(metrics.editors['edit-form'] && metrics.editors['case-claims']);
    assert(metrics.rightDelta <= 0.5 && metrics.actionsTopDelta <= 0.5 && metrics.gap === 8);
  }
  if (name === 'new') assert(metrics.editors['new-case-form']);
  if (name === 'cases') {
    assert.deepEqual([metrics.filterHeight, metrics.filterHeightDelta], [width <= 720 ? 44 : 34, 0]);
    if (width >= 1000) assert.equal(metrics.filterRows, 2);
  }
  if (name === 'profile') {
    assert.deepEqual(metrics.settingsHeights, [width <= 720 ? 44 : 36]);
    assert(metrics.nicknameTopDelta <= 0.5);
  }
}

async function run() {
  const { page, caseId } = await setup();
  async function check(name) {
    for (const width of [1440, 390, 360]) {
      for (const skin of ['pro', 'paper', 'jade']) await measure(page, name, width, skin);
    }
  }
  await page.goto('/cases.html');
  await page.waitForSelector('.case-card .claim-summary');
  assert.equal(await page.textContent('.case-card .claim-summary'), expected);
  await check('cases');
  await page.click('#new-case');
  for (let i = 1; i < claims.length; i++) await page.click('[data-add-claim]');
  await check('new');
  await page.goto('/case.html?id=' + caseId);
  await page.waitForSelector('#case-claims-edit');
  assert.equal(await page.textContent('#case-attribution .claim-summary'), expected);
  await page.click('.case-info-adjunct summary');
  await page.click('#case-claims-edit');
  await check('case');
  await page.goto('/profile.html');
  await page.click('#profile-security-toggle');
  await page.waitForSelector('.sync-side-card');
  await page.locator('#sync-panel details').evaluateAll(nodes => nodes.forEach(n => { n.open = true; }));
  await check('profile');
  assert.deepEqual(errors, []);
  console.log('Edge layout passed; no console or page errors');
}

let failure;
try { await run(); }
catch (error) { failure = error; console.error(error, errors); process.exitCode = 1; }
finally { await resources.finish(failure); }
