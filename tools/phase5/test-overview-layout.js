// As in tools/qa-finance-ui.js, set PLAYWRIGHT_PATH to an external Playwright package.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { overviewHtml } from '../../src/lib/overview-export-html.js';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const today = '2026-12-25';
const cases = Array.from({ length: 8 }, (_, i) => ({
  id: i + 11, name: '甲乙丙丁戊己庚辛'[i] + '公司合同争议' + 'ABC123'.repeat(8),
  subsidiary: '合成分公司' + i, procedure: '一审', stage: '待开庭', created_at: today,
  status: 'active', risk_level: 'major', currency: ['USD', 'CNY', 'VND'][i % 3],
  claim_amount_fen: String(10000 - i * 500), exposure_amount_fen: i ? null : '5000',
  deadlines_due_total: 0, deadlines_on_time: 0, timeline: [],
}));
cases[1].award_by_currency = { CNY: '12345', USD: '234' };
cases[1].settled_by_currency = { USD: '345' };
cases[1].exposure_by_currency = { CNY: '456', USD: '567' };
const fx = { enabled: true, ready: true, pboc_date: today, boc_date: today, rates: {
  USD: { num: '7', den: '1', source: 'pboc' }, VND: { num: '1', den: '3500', source: 'boc' },
} };
const data = { cases, today, year: '2026', scope_label: '全部案件', filters: {}, fx };
const origin = 'http://127.0.0.1';

async function checkCaption(page, converted) {
  assert.equal(await page.locator('.ov-caption h2').textContent(), '口径说明');
  const lines = await page.locator('.ov-caption li').allTextContents();
  assert.deepEqual(lines.map(line => line.slice(0, 3)), ['（1）', '（2）', '（3）', '（4）']);
  if (converted) {
    assert.match(lines[0], /中国人民银行授权中国外汇交易中心.*中国银行.*折合为人民币.*下方案件台账保留各案原币金额/);
  } else {
    assert.equal(lines[0], '（1）多币种金额按原币分币种汇总，不自动折算汇率。');
  }
  assert.match(lines[1], /期限达标率.*排除放弃项/);
  assert.match(lines[2], /统计归属时间优先取手动设置的「案件归属时间」，未填写时依次按收案日、建档日归入年度与月度趋势；律师费仅统计已登记应付条款/);
  assert.match(lines[3], /均可实时联动筛选；点击标的对比柱状图可先查看案件概要再跳转详情/);
}

const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || 'chrome', headless: true });
try {
  const page = await browser.newPage({ hasTouch: true });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  const darkPalette = [
    '#F3F5F8', '#111318', '#64748B', '#2B3240', '#222834', '#242A36', '#34D399', '#F87171',
    'rgb(17, 19, 24)', 'rgb(24, 27, 34)', 'rgb(43, 50, 64)', 'rgb(243, 245, 248)', 'rgb(166, 176, 191)',
  ];
  page.on('pageerror', e => errors.push(e.message));
  // Load the actual live entry point and exported document. No server, credentials or network.
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) throw new Error('Unexpected request: ' + url);
    const path = url.pathname;
    if (path === '/report') return route.fulfill({ contentType: 'text/html', body: overviewHtml(data) });
    if (path === '/api/case-overview') return route.fulfill({ json: data });
    if (path === '/api/auth/me') return route.fulfill({ json: { user: { role_key: 'viewer', display_name: '测试' } } });
    if (path === '/api/notifications') return route.fulfill({ json: [] });
    if (path === '/api/notifications/status') return route.fulfill({ json: { enabled: false } });
    if (path === '/case.html') return route.fulfill({ contentType: 'text/html', body: '<title>案件</title>' });
    if (path === '/api/notifications/stream') return route.fulfill({ status: 204 });
    return route.fulfill({ path: fileURLToPath(new URL('../../public' + path, import.meta.url)) });
  });
  for (const live of [true, false]) {
    const url = origin + (live ? '/overview.html' : '/report');
    for (const width of [360, 390, 430, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(url);
      const chart = page.locator('.ov-mini-chart');
      await chart.waitFor();
      await checkCaption(page, true);
      if (width === 1280) {
        const ledger = await page.locator('tbody').textContent();
        assert.match(ledger, /¥123\.45 \+ \$2\.34/);
        assert.match(ledger, /\$3\.45/);
        assert.match(ledger, /¥4\.56 \+ \$5\.67/);
      }
      const bars = chart.locator('.ov-click-bar');
      assert.equal(await bars.count(), 8);
      const preview = page.locator('.ov-claim-preview');
      for (const skin of ['pro', 'paper', 'jade', 'auto']) {
        const context = [live ? 'live' : 'offline', width, skin].join(' ');
        await page.emulateMedia({ colorScheme: skin === 'auto' ? 'dark' : 'light', reducedMotion: 'reduce' });
        await page.evaluate(s => {
          if (s === 'auto') document.documentElement.removeAttribute('data-skin');
          else document.documentElement.dataset.skin = s;
        }, skin);
        if (skin === 'jade' || skin === 'auto') {
          const palette = await page.locator('#overview').evaluate(root => {
            const style = getComputedStyle(root);
            const panel = getComputedStyle(root.querySelector('.ov-panel'));
            return [
              ...['ink-line', 'ink-invert', 'silver-line', 'axis', 'grid', 'track', 'up', 'down']
                .map(k => style.getPropertyValue('--ov-' + k).trim()),
              getComputedStyle(document.body).backgroundColor, panel.backgroundColor, panel.borderTopColor,
              style.color, getComputedStyle(root.querySelector('.ov-caption')).color,
            ];
          });
          assert.deepEqual(palette, darkPalette, context);
        }
        await chart.scrollIntoViewIfNeeded();
        const metrics = await chart.evaluate(async svg => {
          await document.fonts.ready;
          const frame = svg.getBoundingClientRect();
          const labels = [...svg.querySelectorAll('text.ov-claim-label')];
          const boxes = labels.map(t => t.getBoundingClientRect());
          const overlaps = boxes.filter((a, i) => boxes.slice(i + 1).some(b =>
            a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom));
          return { count: boxes.length, overlaps: overlaps.length, inside: boxes.every(b =>
            b.width > 0 && b.height > 0 && b.left >= frame.left && b.right <= frame.right && b.bottom <= frame.bottom) };
        });
        assert.deepEqual(metrics, { count: 8, overlaps: 0, inside: true }, context);
        const first = bars.first();
        if (width < 720) await first.tap();
        else await first.click();
        await preview.waitFor();
        assert.equal(page.url(), url);
        assert.equal(await page.locator('dialog[open]').count(), 0);
        assert.equal(await first.getAttribute('aria-pressed'), 'true');
        assert.equal(await preview.locator('h3').textContent(), cases[0].name);
        assert.match(await preview.textContent(), /折合人民币 ≈ ¥700\.00.*原币 USD \$100\.00.*风险敞口 USD \$50\.00/);
        assert.equal(await preview.evaluate(card => {
          const box = card.getBoundingClientRect(), panel = card.closest('.ov-panel').getBoundingClientRect();
          return box.left >= Math.max(0, panel.left) && box.right <= Math.min(innerWidth, panel.right)
            && box.top >= Math.max(0, panel.top) && box.bottom <= Math.min(innerHeight, panel.bottom)
            && document.documentElement.scrollWidth <= document.documentElement.clientWidth
            && [card, ...card.querySelectorAll('*')].every(el => el.scrollWidth <= el.clientWidth);
        }), true, context + ' preview overflow');
        assert.equal(await page.locator('.ov-caption li').evaluateAll(items => {
          const rows = items.map(item => item.getBoundingClientRect());
          return rows.every((r, i) => r.height > 0 && (!i || rows[i - 1].bottom < r.top));
        }), true, context + ' caption rows');
        await page.keyboard.press('Escape');
        assert.equal(await preview.isVisible(), false);
        assert.equal(await first.getAttribute('aria-pressed'), 'false');
        console.log(context, metrics, 'preview and caption passed');
      }
      await bars.first().press('Enter');
      await preview.getByText('关闭').click();
      assert.equal(await preview.isVisible(), false);
      await bars.first().press('Space');
      await preview.getByText('查看案件').click();
      if (live) await page.waitForURL(origin + '/case.html?id=11');
      else assert.equal(await page.locator('dialog[open] h2').first().textContent(), cases[0].name);
    }
    data.fx = { enabled: false };
    await page.goto(url);
    await checkCaption(page, false);
    await page.locator('.ov-inline-select').selectOption('USD');
    await page.locator('.ov-click-bar').first().click();
    const original = await page.locator('.ov-claim-preview').textContent();
    assert.match(original, /标的额 \$100\.00/);
    assert.doesNotMatch(original, /折合人民币/);
    data.fx = fx;
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
