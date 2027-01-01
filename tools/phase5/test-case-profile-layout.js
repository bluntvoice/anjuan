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
    award_items: [{ currency: 'USD', amount: '1500.01' }, { currency: 'CNY', amount: '200' }],
    settled_items: [{ currency: 'EUR', amount: '10' }, { currency: 'USD', amount: '2' }],
    exposure_items: [{ currency: 'JPY', amount: '300' }, { currency: 'CNY', amount: '50' }],
    case_no: '（2027）合成案号', court: '合成法院', client: '原告甲', client_role: '原告',
    judgment_items: ['第一项', '第二项'], mediation_items: ['合成调解'], ruling_items: ['合成裁定'],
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
    const overflow = all('html, body, main, .panel, .panel-body, .claim-block, .claim-row, .claim-amount-row, .claim-money, .case-card, .case-intake-dialog, .intake-modal-body, .intake-tabs, .intake-content, .intake-group, .case-context-header, #case-finance-strip, #case-attribution, .case-stages, .settings-row, .settings-actions, .sync-status-bar, .sync-side-card, .claim-editor-foot')
      .filter(n => n.scrollWidth > n.clientWidth + 0.5).map(n => [n.id || n.className || n.tagName, n.scrollWidth - n.clientWidth]);
    const editors = {};
    for (const id of ['new-case-form', 'edit-form', 'case-claims']) {
      const rows = all('#' + id + (id === 'case-claims' ? ' .claim-row' : ' [data-claim-rows] .claim-row'));
      if (!rows.length) continue;
      const boxes = rows.map(row => rect(row.querySelector('textarea')));
      editors[id] = {
        count: rows.length, left: boxes[0].left, delta: spread(boxes.map(b => b.left)),
        topDelta: Math.max(...rows.map((row, i) => Math.abs(rect(row.querySelector('.claim-remove')).top - boxes[i].top))),
      };
    }
    const finance = all('[data-intake-group="outcome"] [data-amount-kind]').map(block => {
      const rows = [...block.querySelectorAll('.claim-amount-row')];
      const heading = block.querySelector('.claim-heading');
      const title = rect(heading.querySelector('strong')), add = rect(heading.querySelector('button'));
      const panel = block.parentElement;
      const style = getComputedStyle(panel);
      const width = panel.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      return {
        count: rows.length, full: Math.abs(width - rect(block).width) <= 1,
        aligned: title.right <= add.left && title.bottom > add.top && title.top < add.bottom &&
          ['select', '.claim-money', '.claim-label', '.claim-remove'].every(selector =>
            spread(rows.map(row => rect(row.querySelector(selector)).left)) <= 0.5),
        separated: rows.every(row => {
          const boxes = [...row.children].map(rect);
          return boxes.every((a, i) => boxes.slice(i + 1).every(b =>
            a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top));
        }),
      };
    });
    const modal = document.querySelector('.case-intake-dialog[open]');
    const tabs = modal?.querySelector('.intake-tabs');
    const content = modal?.querySelector('.intake-content');
    const foot = document.querySelector('.claim-editor-foot');
    const actions = all('.claim-editor-actions button').map(rect);
    const filters = all('#case-filters input, #case-filters select, #chip-untyped').map(rect);
    return {
      skin: document.documentElement.dataset.skin, overflow, editors, finance,
      ...(modal && {
        dialogWidth: rect(modal).width, dialogHeight: rect(modal).height,
        horizontal: rect(tabs).bottom <= rect(content).top,
        railWidth: rect(tabs).width, tabHeight: rect(tabs.querySelector('button')).height,
        dispositionCount: all('.case-intake-dialog [data-disposition-kind] textarea').length,
        pinned: rect(modal.querySelector('header')).bottom <= rect(content).top &&
          rect(modal.querySelector('footer')).top >= rect(content).bottom,
      }),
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
  if (name.startsWith('case-') || name.startsWith('new-')) {
    assert.equal(metrics.dialogWidth, Math.min(860, width - 24));
    assert(metrics.dialogHeight <= 780 && metrics.pinned);
    assert.equal(metrics.horizontal, width <= 720);
    if (width > 720) assert.equal(metrics.railWidth, 196);
    assert.equal(metrics.tabHeight, width <= 720 ? 44 : 36);
    assert.deepEqual(metrics.rowHeights, [width <= 720 ? 44 : 36]);
  }
  if (name.endsWith('-outcome')) {
    assert.equal(metrics.dispositionCount, name === 'case-outcome' ? 4 : 3);
    assert.deepEqual(metrics.finance, Array(3).fill({ count: 2, full: true, aligned: true, separated: true }));
  }
  if (name === 'case-claims') {
    assert(metrics.editors['edit-form'] && metrics.editors['case-claims']);
    assert(metrics.rightDelta <= 0.5 && metrics.actionsTopDelta <= 0.5 && metrics.gap === 8);
  }
  if (name === 'new-claims') assert(metrics.editors['new-case-form']);
  if (name === 'cases') {
    assert.deepEqual([metrics.filterHeight, metrics.filterHeightDelta], [width <= 720 ? 44 : 34, 0]);
    if (width >= 1000) assert.equal(metrics.filterRows, 2);
  }
  if (name === 'profile') {
    assert.deepEqual(metrics.settingsHeights, [width <= 720 ? 44 : 36]);
    assert(metrics.nicknameTopDelta <= 0.5);
  }
}

// 每页从可见的业务内容取色。沿祖先查找实际不透明底，避免把透明背景当黑色。
const samples = {
  cases: ['.case-card', '.case-card .cname', '.case-card-amount .meta'],
  case: ['#case-overview', '#case-overview .p-title', '#case-profile-panel #case-attribution dt'],
  profile: ['.theme-card[data-skin-value="paper"]', '.theme-card .name', '.theme-card .desc'],
  overview: ['.ov-panel', '.ov-panel h2', '.ov-panel .ov-dot-legend'],
  index: ['.today-dashboard', '.today-dashboard .p-title', '#strip-range'],
  calendar: ['.cal-tray', '.cal-tray-title', '.cal-dow'],
};

function luminance(rgb) {
  const channels = rgb.match(/^rgb\((\d+), (\d+), (\d+)\)$/);
  assert(channels, 'expected opaque sRGB, got ' + rgb);
  const [r, g, b] = channels.slice(1).map(v => {
    const c = Number(v) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast([ink, bg]) {
  const a = luminance(ink), b = luminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

async function checkSkins(page, name) {
  const selectors = samples[name];
  for (const selector of selectors) await page.locator(selector).first().waitFor();
  await page.mouse.move(0, 0);
  for (const width of [1440, 390, 360]) {
    await page.setViewportSize({ width, height: 900 });
    let explicit;
    for (const skin of ['pro', 'paper', 'jade', 'auto']) {
      const context = [name, width, skin].join(' ');
      await page.emulateMedia({ colorScheme: skin === 'jade' ? 'light' : 'dark', reducedMotion: 'reduce' });
      await page.evaluate(async value => (await import('/js/skin.js')).setSkin(value), skin);
      const result = await page.evaluate(async ([card, title, label]) => {
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const root = document.documentElement;
        const style = getComputedStyle(root);
        const first = selector => [...document.querySelectorAll(selector)].find(el => el.getClientRects().length);
        function pair(selector) {
          const el = first(selector);
          if (!el?.textContent.trim()) throw new Error('Missing text ' + selector);
          for (let p = el; p; p = p.parentElement) {
            const s = getComputedStyle(p);
            if (s.backgroundImage !== 'none' || s.opacity !== '1') throw new Error('Unexpected layer ' + selector);
            if (s.backgroundColor !== 'rgba(0, 0, 0, 0)') return [getComputedStyle(el).color, s.backgroundColor];
          }
          throw new Error('No background ' + selector);
        }
        const colors = {};
        for (const selector of ['.sk.on', '.topnav .active', 'input[type=search]', '.btn.primary',
          '.case-type', '.sync-pill', '.sync-conflict-title', '.cal-daynum.is-today > span', '.theme-card.selected']) {
          const el = first(selector);
          if (!el) continue;
          const s = getComputedStyle(el);
          colors[selector] = [s.color, s.backgroundColor, s.borderColor, s.boxShadow];
        }
        return {
          pref: localStorage.getItem('anjian-skin'), skin: root.getAttribute('data-skin'),
          active: document.querySelector('.sk[aria-pressed=true]')?.dataset.skinValue,
          overflow: [root, document.body, document.querySelector('main')].filter(n => n.scrollWidth > n.clientWidth).map(n => n.tagName),
          palette: ['--bg-base', '--ink', '--surface-solid', '--muted'].map(k => style.getPropertyValue(k).trim()),
          dark: ['pro', 'paper'].includes(root.dataset.skin) ? null : {
            colors, title: pair(title), label: pair(label), card: getComputedStyle(first(card)).backgroundColor,
            body: getComputedStyle(document.body).backgroundColor, theme: document.querySelector('meta[name=theme-color]').content,
            effects: ['--bf', '--atmo', '--grain', '--grain-img'].map(k => style.getPropertyValue(k).trim()),
            blurred: [...document.querySelectorAll('body, body *')].filter(el => getComputedStyle(el).backdropFilter !== 'none')
              .map(el => el.id || el.className || el.tagName),
          },
        };
      }, selectors);
      assert.equal(result.pref, skin, context);
      assert.equal(result.skin, skin === 'auto' ? null : skin, context);
      assert.equal(result.active, skin === 'auto' ? 'jade' : skin, context);
      assert.deepEqual(result.overflow, [], context);
      if (skin === 'pro' || skin === 'paper') {
        assert.deepEqual(result.palette, skin === 'pro'
          ? ['#F7F8FA', '#111827', '#FFFFFF', '#525B68']
          : ['#F4EFE3', '#1C1A17', '#FDFCF8', '#6E675E'], context);
        continue;
      }
      const d = result.dark;
      assert.equal(d.body, 'rgb(17, 19, 24)', context);
      assert.equal(d.theme, '#111318', context);
      assert.equal(d.card, 'rgb(24, 27, 34)', context);
      assert.deepEqual(d.effects, ['none', 'none', '0', 'none'], context);
      assert.deepEqual(d.blurred, [], context);
      assert.equal(d.title[1], d.card, context);
      // 案件归属字段位于卡片内的次级表面，同时校验两层。
      assert.equal(d.label[1], name === 'case' ? 'rgb(31, 36, 45)' : d.card, context);
      assert(contrast([d.label[0], d.card]) >= 4.5, context);
      const main = contrast(d.title), aux = contrast(d.label);
      console.log(context, 'WCAG', main.toFixed(2), aux.toFixed(2));
      assert(main >= 10 && aux >= 4.5, context);
      for (const selector of ['.sk.on', '.btn.primary', '.cal-daynum.is-today > span']) {
        if (d.colors[selector]) assert(contrast(d.colors[selector]) >= 10, context + ' ' + selector);
      }
      if (skin === 'jade') explicit = d;
      else assert.deepEqual(d, explicit, context);
    }
  }
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
}

async function run() {
  const { page, caseId } = await setup();
  async function check(name) {
    for (const width of [1440, 721, 720, 390, 360]) {
      for (const skin of ['pro', 'paper', 'jade']) await measure(page, name, width, skin);
    }
  }
  await page.addInitScript(() => {
    if (!localStorage.getItem('anjian-skin')) localStorage.setItem('anjian-theme', 'dark');
  });
  await page.goto('/cases.html');
  await page.waitForSelector('.case-card .claim-summary');
  assert.equal(await page.textContent('.case-card .claim-summary'), expected);
  assert.deepEqual(await page.evaluate(() => [
    localStorage.getItem('anjian-theme'), localStorage.getItem('anjian-skin'),
    document.documentElement.dataset.skin, document.querySelector('meta[name=theme-color]').content,
  ]), [null, 'jade', 'jade', '#111318']);
  assert.equal(await page.textContent('.sk[data-skin-value=jade]'), '深色');
  await checkSkins(page, 'cases');
  await check('cases');
  await page.click('#new-case');
  await page.click('[data-intake-tab="team"]');
  await page.fill('[name=parent_case_id]', 'x');
  await page.click('[data-intake-tab="claims"]');
  await page.click('#new-case-form [type=submit]');
  assert(await page.locator('.case-hero-input').evaluate(n => n === document.activeElement));
  await page.fill('.case-hero-input', '合成草稿');
  await page.click('#new-case-form [type=submit]');
  assert(await page.locator('[name=parent_case_id]').evaluate(n => n === document.activeElement));
  await page.fill('[name=parent_case_id]', '');
  await page.click('[data-intake-tab="claims"]');
  for (let i = 1; i < claims.length; i++) await page.click('[data-add-claim]');
  await check('new-claims');
  await page.click('[data-intake-tab="outcome"]');
  for (const block of await page.locator('#nc-outcome [data-amount-kind]').all()) {
    await block.locator('.claim-money').fill('1000.01');
    await block.locator('[data-add-amount]').click();
    await block.locator('select').last().selectOption('USD');
    await block.locator('.claim-money').last().fill('15');
    assert.equal(await block.locator('output').textContent(), '小计 CNY ¥1,000.01 + USD $15.00');
  }
  await check('new-outcome');
  const judgment = page.locator('#new-case-form [data-disposition-kind="judgment"] textarea');
  await judgment.fill('𠀀'.repeat(1001));
  await page.click('[data-intake-tab="basic"]');
  await page.click('#new-case-form [type=submit]');
  assert(await judgment.evaluate(n => n === document.activeElement && !n.validity.valid));
  await judgment.fill('𠀀'.repeat(1000));
  assert(await judgment.evaluate(n => n.validity.valid));
  for (const value of ['jade', 'auto']) {
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await page.evaluate(async skin => (await import('/js/skin.js')).setSkin(skin), value);
    assert.deepEqual(await page.locator('#new-case-dialog[open]').evaluate(dialog => [
      getComputedStyle(dialog).backgroundColor, getComputedStyle(dialog, '::backdrop').backdropFilter,
    ]), ['rgb(32, 37, 48)', 'none'], value);
  }
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
  await page.click('#new-case-form [type=submit]');
  await page.waitForURL('**/case.html?id=*');
  await page.waitForSelector('#case-dispositions ol');
  assert.equal(await page.textContent('#case-dispositions ol li'), '𠀀'.repeat(1000));
  await page.goto('/case.html?id=' + caseId);
  await page.waitForSelector('#case-claims-edit');
  assert.equal(await page.textContent('#case-finance-strip .claim-summary'), expected);
  await checkSkins(page, 'case');
  assert.equal(await page.locator('#case-dispositions ol').count(), 3);
  assert.equal(await page.locator('#case-team .prop-more').count(), 1);
  await page.click('[data-stage-mode="dated"]');
  assert(await page.locator('.case-stages [aria-current="step"]').isVisible());
  await page.click('[data-stage-mode="all"]');
  await page.click('#case-dispositions-edit');
  await page.fill('#case-dispositions [data-disposition-kind="ruling"] textarea', '变更后的裁定');
  await page.click('#case-dispositions [type=submit]');
  await page.getByText('变更后的裁定', { exact: true }).waitFor();
  await page.click('#case-claims-edit');
  await page.click('#case-edit-open');
  assert(await page.locator('#edit-case-dialog .case-hero-input').evaluate(n => n === document.activeElement));
  await page.click('[data-intake-tab="claims"]');
  await check('case-claims');
  await page.click('[data-intake-tab="outcome"]');
  await check('case-outcome');
  await page.click('#edit-case-cancel');
  await page.click('[data-edit-group="team"]');
  await page.fill('#edit-form [name=law_firm]', '合成律所');
  await page.click('#edit-form [data-intake-tab="outcome"]');
  await page.fill('#edit-form [data-disposition-kind="mediation"] textarea', '修改调解');
  await page.click('#edit-form [type=submit]');
  await page.waitForSelector('#edit-case-dialog', { state: 'hidden' });
  await page.locator('#case-team').getByText('合成律所').waitFor();
  await page.locator('#case-dispositions').getByText('修改调解').waitFor();
  await page.goto('/profile.html');
  await page.click('#profile-security-toggle');
  await page.waitForSelector('.sync-side-card');
  await page.locator('#sync-panel details').evaluateAll(nodes => nodes.forEach(n => { n.open = true; }));
  await checkSkins(page, 'profile');
  await check('profile');
  assert.equal(await page.textContent('#skin-now'), '深色 · 暗');
  for (const name of ['overview', 'index', 'calendar']) {
    await page.goto('/' + name + '.html');
    await checkSkins(page, name);
  }
  assert.deepEqual(errors, []);
  console.log('Edge layout passed; no console or page errors');
}

let failure;
try { await run(); }
catch (error) { failure = error; console.error(error, errors); process.exitCode = 1; }
finally { await resources.finish(failure); }
