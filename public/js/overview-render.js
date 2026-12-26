// Serialized into offline exports. All case data goes through DOM text nodes.
export function renderOverview(data, model, live) {
  const { display, dimensions, columns, matches, years, aggregate } = model;
  const root = document.getElementById('overview');
  const node = (tag, cls, text) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  };
  const svg = (tag, attrs, text) => {
    const el = document.createElementNS('http:' + '//www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    if (text != null) el.textContent = text;
    return el;
  };
  const button = (label, action, cls = '') => {
    const el = node('button', cls, label);
    el.type = 'button';
    el.addEventListener('click', action);
    return el;
  };
  const comma = s => {
    const [whole, frac] = String(s).split('.');
    const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return frac === undefined ? grouped : grouped + '.' + frac;
  };
  const exactYuan = fen => fen == null || fen === '' ? '' : comma(model.yuan(fen));
  const exactMoney = fen => '¥' + comma(model.yuan(fen ?? 0));
  const compactMoney = fen => {
    const n = BigInt(fen ?? 0);
    if (n >= 10000000000n) {
      const scaled = (n + 50000000n) / 100000000n;
      const digits = String(scaled).padStart(3, '0');
      return '¥' + comma(digits.slice(0, -2) + '.' + digits.slice(-2)) + ' 亿';
    }
    if (n >= 1000000n) {
      const scaled = (n + 5000n) / 10000n;
      const digits = String(scaled).padStart(3, '0');
      return '¥' + comma(digits.slice(0, -2) + '.' + digits.slice(-2)) + ' 万';
    }
    return exactMoney(n);
  };
  const pct = (part, total) => total ? Math.round(part * 100 / total) : 0;
  const ratioPct = (partFen, totalFen) => {
    const t = BigInt(totalFen ?? 0);
    if (t <= 0n) return null;
    const p = BigInt(partFen ?? 0);
    return Math.min(100, Number((p * 1000n + t / 2n) / t) / 10);
  };
  const dayDiff = (a, b) => Math.round((new Date(a + 'T00:00:00Z') - new Date(b + 'T00:00:00Z')) / 86400000);
  const smoothPath = (pts, minY, maxY) => {
    if (!pts.length) return '';
    if (pts.length === 1) return 'M ' + pts[0][0] + ' ' + pts[0][1];
    const clamp = y => Math.min(maxY, Math.max(minY, y));
    let d = 'M ' + pts[0][0].toFixed(1) + ' ' + pts[0][1].toFixed(1);
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[Math.max(0, i - 1)];
      const p1 = pts[i];
      const p2 = pts[i + 1];
      const p3 = pts[Math.min(pts.length - 1, i + 2)];
      const flat = p1[1] === p2[1];
      const c1x = p1[0] + (p2[0] - p0[0]) / 6;
      const c1y = flat ? p1[1] : clamp(p1[1] + (p2[1] - p0[1]) / 6);
      const c2x = p2[0] - (p3[0] - p1[0]) / 6;
      const c2y = flat ? p2[1] : clamp(p2[1] - (p3[1] - p1[1]) / 6);
      d += ' C ' + c1x.toFixed(1) + ' ' + c1y.toFixed(1) + ', ' + c2x.toFixed(1) + ' ' + c2y.toFixed(1) + ', ' + p2[0].toFixed(1) + ' ' + p2[1].toFixed(1);
    }
    return d;
  };
  const iconSvg = (dPath) => {
    const s = svg('svg', { viewBox: '0 0 16 16', class: 'ov-ico', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': true });
    s.append(svg('path', { d: dPath }));
    return s;
  };
  const ICONS = {
    cases: 'M2.5 4.5h11v8.5h-11zM5.5 4.5V3a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1.5',
    money: 'M8 2.2v11.6M11 4.8H6.5a1.8 1.8 0 0 0 0 3.6h3a1.8 1.8 0 0 1 0 3.6H5',
    shield: 'M8 2L3 4v3.8c0 3 2.1 5.4 5 6.2 2.9-.8 5-3.2 5-6.2V4L8 2z',
    clock: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM8 4.8V8l2.2 1.4',
    trend: 'M2.5 11.5l3.5-3.8 2.8 2.3L13.5 4.5M10.5 4.5h3v3',
    rank: 'M3 13V7m5 6V3m5 10V9',
    cost: 'M2.5 4.5h11v7h-11zM2.5 7.5h11',
    people: 'M6 7.5a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4zM2.5 13c.4-2 1.8-3 3.5-3s3.1 1 3.5 3M11 7.2a1.8 1.8 0 1 0 0-3.6M11.5 10c1.2.3 2 1.1 2.2 2.5',
  };

  const narrowMedia = typeof matchMedia === 'function' ? matchMedia('(max-width: 720px)') : { matches: false };
  let viewMode = document.body.dataset.layout === 'mobile' || narrowMedia.matches ? 'mobile' : 'desktop';
  let filtersOpen = viewMode !== 'mobile';
  let filters = {}, order = 'next_due', direction = 1;
  const controls = new Map();

  const applyLayout = () => {
    document.body.dataset.layout = viewMode;
    btnDesktop.setAttribute('aria-pressed', String(viewMode === 'desktop'));
    btnMobile.setAttribute('aria-pressed', String(viewMode === 'mobile'));
    filterDrawer.hidden = !filtersOpen;
    filterToggle.setAttribute('aria-expanded', String(filtersOpen));
  };

  // 顶栏（参考图式极简：左标题+日期，右深色胶囊标签+操作）
  const toolbar = node('header', 'ov-header');
  const title = node('div', 'ov-title');
  const metaRow = node('div', 'ov-meta-row');
  metaRow.append(
    node('span', '', '统计日 ' + data.today),
    node('span', 'ov-meta-sep', '·'),
    node('span', '', live ? '实时台账' : (viewMode === 'mobile' ? '手机离线快照' : '离线快照')),
    node('span', 'ov-meta-sep', '·'),
    node('span', '', '金额单位：元 / 万元'),
  );
  title.append(node('h1', '', '企业法务统计总览'), metaRow);

  const actions = node('div', 'ov-actions');
  const scopePill = node('span', 'ov-dark-pill', data.scope_label);
  const switcher = node('div', 'ov-view-switch');
  switcher.setAttribute('role', 'group');
  switcher.setAttribute('aria-label', '排版视图');
  const btnDesktop = button('电脑版', () => { viewMode = 'desktop'; filtersOpen = true; applyLayout(); draw(); });
  const btnMobile = button('手机版', () => { viewMode = 'mobile'; filtersOpen = false; applyLayout(); draw(); });
  switcher.append(btnDesktop, btnMobile);
  actions.append(scopePill, switcher);
  if (live) {
    actions.append(
      button('导出电脑版 (HTML)', () => live.download('html', filters, 'auto'), 'ov-primary'),
      button('导出手机版 (HTML)', () => live.download('html', filters, 'mobile'), 'ov-outline-btn'),
      button('导出 Excel (CSV)', () => live.download('csv', filters)),
    );
  }
  actions.append(button('打印 / 另存 PDF', () => window.print()));
  toolbar.append(title, actions);

  const filterWrap = node('div', 'ov-filter-box');
  const filterBar = node('div', 'ov-filter-top');
  const search = node('input');
  search.type = 'search';
  search.placeholder = '搜索案件名称、案号、当事人、审批号…';
  search.setAttribute('aria-label', '关键词');
  search.oninput = () => change('q', search.value || undefined);
  const filterToggle = button('筛选条件', () => {
    filtersOpen = !filtersOpen;
    applyLayout();
  }, 'ov-filter-toggle');
  const resetBtn = button('重置筛选', () => { filters = {}; search.value = ''; draw(); }, 'ov-reset');
  filterBar.append(search, filterToggle, resetBtn);

  const filterDrawer = node('div', 'ov-filters');
  for (const [key, label] of Object.entries(dimensions)) {
    const select = node('select');
    select.setAttribute('aria-label', label);
    const values = [...new Set(key === 'year' ? data.cases.flatMap(years) : data.cases.map(c => c[key]))];
    values.sort((a, b) => a.localeCompare(b, 'zh'));
    select.append(node('option', '', label + ' · 全部'));
    for (const v of values) select.append(node('option', '', display(key, v) || '未填写'));
    select.onchange = () => change(key, values[select.selectedIndex - 1]);
    controls.set(key, { select, values });
    filterDrawer.append(select);
  }
  filterWrap.append(filterBar, filterDrawer);

  const pills = node('div', 'ov-row ov-pills');
  const kpiStrip = node('section', 'ov-kpi-strip');
  const heroCharts = node('div', 'ov-hero-charts');
  const subCharts = node('div', 'ov-sub-charts');
  const briefBox = node('section', 'ov-brief');
  const digest = node('div', 'ov-digest');
  const ledger = node('section', 'ov-ledger');
  root.append(toolbar);
  const labelFor = (key, v) => (dimensions[key] || '关键词') + ' · ' + (display(key, v) || '未填写');
  if (!live && Object.keys(data.filters).length) {
    root.append(node('p', 'ov-export-scope', '导出筛选范围：' +
      Object.entries(data.filters).map(([k, v]) => labelFor(k, v)).join(' / ')));
  }
  root.append(filterWrap, pills, kpiStrip, heroCharts, subCharts, briefBox, digest, node('p', 'ov-caption',
    '口径说明：期限达标率按已完成、已错过及逾期未完成的约束性期限计算（排除放弃项）；未填收案日按建档日归入年度趋势；律师费仅统计已登记应付条款；点击图表项、分类标签或负责人行均可实时联动筛选。'),
  ledger);

  function change(key, value) {
    if (value === undefined) delete filters[key];
    else filters[key] = value;
    if (key === 'q' && value === undefined) search.value = '';
    draw();
  }
  const toggle = (key, value) => change(key, filters[key] === value ? undefined : value);
  const openCase = c => live ? live.open(c.id) : detail(c);

  function makeCardHead(iconKey, titleText, rightEl) {
    const head = node('div', 'ov-panel-head');
    const left = node('div', 'ov-head-left');
    if (iconKey && ICONS[iconKey]) left.append(iconSvg(ICONS[iconKey]));
    left.append(node('h2', '', titleText));
    head.append(left);
    if (rightEl) head.append(rightEl);
    return head;
  }

  // 一、顶栏一体式 4 列细竖线指标条（对标参考图顶部 KPI Strip）
  function renderKpiStrip(s) {
    const activePct = pct(s.active_cases, s.total_cases);
    const exposureRatio = ratioPct(s.total_exposure_fen, s.total_claim_fen);
    const settledRatio = ratioPct(s.total_settled_fen, s.total_award_fen);
    const compRate = s.deadline_compliance_rate;
    const cells = [
      {
        icon: 'cases', label: '案件总数', value: s.total_cases + ' 件',
        delta: '在办 ' + activePct + '%', deltaCls: 'is-up',
        note: '在办 ' + s.active_cases + ' · 已结 ' + s.closed_cases + (s.shelved_cases ? ' · 搁置 ' + s.shelved_cases : ''),
      },
      {
        icon: 'money', label: '诉讼标的额', value: compactMoney(s.total_claim_fen),
        title: '总标的：' + exactMoney(s.total_claim_fen) + ' / 在办：' + exactMoney(s.active_claim_fen),
        delta: '在办 ' + compactMoney(s.active_claim_fen), deltaCls: 'is-neutral',
        note: '已回款 ' + compactMoney(s.total_settled_fen) + (settledRatio != null ? '（' + settledRatio + '%）' : ''),
      },
      {
        icon: 'shield', label: '风险敞口与高危', value: compactMoney(s.total_exposure_fen),
        title: '精确敞口：' + exactMoney(s.total_exposure_fen) + ' / 裁判调解：' + exactMoney(s.total_award_fen),
        delta: s.major_risk_cases ? ('重大 ' + s.major_risk_cases + ' 件') : '无重大风险',
        deltaCls: s.major_risk_cases ? 'is-down' : 'is-up',
        note: (exposureRatio != null ? '占总标的 ' + exposureRatio + '% · ' : '') + '重要 ' + s.important_risk_cases + ' 件',
      },
      {
        icon: 'clock', label: '期限达标率', value: compRate == null ? '—' : compRate + '%',
        delta: s.deadlines_overdue ? ('↓ 超期 ' + s.deadlines_overdue + ' 项') : '↑ 全部按期',
        deltaCls: s.deadlines_overdue ? 'is-down' : 'is-up',
        note: '按期 ' + s.deadlines_on_time + ' / 约束期限 ' + s.deadlines_due_total + ' 项',
      },
    ];
    kpiStrip.replaceChildren(...cells.map(c => {
      const cell = node('div', 'ov-strip-cell');
      const lbl = node('div', 'ov-strip-label');
      lbl.append(iconSvg(ICONS[c.icon]), node('span', '', c.label));
      const row = node('div', 'ov-strip-valrow');
      const strong = node('strong', '', c.value);
      if (c.title) strong.title = c.title;
      row.append(strong, node('span', 'ov-delta ' + c.deltaCls, c.delta));
      cell.append(lbl, row, node('small', 'ov-strip-note', c.note));
      return cell;
    }));
  }

  // 二、主行左图：平滑双折线面积趋势图（对标参考图 Total Revenue）
  function renderTrendLineChart(list, year, s) {
    const mobile = viewMode === 'mobile';
    const box = node('section', 'ov-panel ov-hero-left');
    const legend = node('div', 'ov-dot-legend');
    legend.append(
      node('span', 'ov-dl-item', null),
      node('span', 'ov-dl-item', null),
    );
    legend.firstChild.append(node('i', 'ov-dl-dot is-ink'), document.createTextNode('新收案件'));
    legend.lastChild.append(node('i', 'ov-dl-dot is-silver'), document.createTextNode('结案案件'));
    box.append(makeCardHead('trend', year + ' 年案件月度走势', legend));

    const yearOpened = list.reduce((n, g) => n + g.opened, 0);
    const yearClosed = list.reduce((n, g) => n + g.closed, 0);
    const metricLine = node('div', 'ov-card-metric');
    metricLine.append(
      node('strong', '', yearOpened + ' 件新收'),
      node('span', 'ov-delta is-up', '已结 ' + yearClosed + ' 件'),
      node('small', '', '全年收案与结案节律对比'),
    );
    box.append(metricLine);

    const w = 640, h = 228, left = 34, right = 622, top = 18, bottom = 192;
    const plotW = right - left, plotH = bottom - top;
    const rawMax = Math.max(1, ...list.flatMap(g => [g.opened, g.closed]));
    const peak = rawMax <= 3 ? Math.max(2, rawMax) : Math.ceil(rawMax / 2) * 2;
    const chart = svg('svg', { viewBox: '0 0 ' + w + ' ' + h, class: 'ov-line-svg' });

    const gradId = 'ovAreaInk' + year;
    const defs = svg('defs', {});
    const lg = svg('linearGradient', { id: gradId, x1: 0, y1: 0, x2: 0, y2: 1 });
    lg.append(
      svg('stop', { offset: '0%', 'stop-color': 'var(--ov-ink-line)', 'stop-opacity': '0.13' }),
      svg('stop', { offset: '100%', 'stop-color': 'var(--ov-ink-line)', 'stop-opacity': '0.00' }),
    );
    defs.append(lg);
    chart.append(defs);

    const ticks = peak <= 3 ? Array.from({ length: peak + 1 }, (_, i) => i) : [0, Math.round(peak / 2), peak];
    for (const t of ticks) {
      const y = bottom - (t * plotH / peak);
      chart.append(
        svg('line', {
          x1: left, y1: y, x2: right, y2: y,
          stroke: t === 0 ? 'var(--ov-axis)' : 'var(--ov-grid)', 'stroke-width': 1,
          ...(t === 0 ? {} : { 'stroke-dasharray': '3 4' }),
        }),
        svg('text', { x: left - 8, y: y + 4, 'text-anchor': 'end', fill: 'var(--muted)', 'font-size': mobile ? 13 : 11 }, t + ' 件'),
      );
    }

    const ptAt = (i, val) => [left + (plotW * i / 11), bottom - (val * plotH / peak)];
    const openedPts = list.map((g, i) => ptAt(i, g.opened));
    const closedPts = list.map((g, i) => ptAt(i, g.closed));
    const openedD = smoothPath(openedPts, top, bottom);
    const closedD = smoothPath(closedPts, top, bottom);
    const areaD = openedD + ' L ' + openedPts[11][0].toFixed(1) + ' ' + bottom + ' L ' + openedPts[0][0].toFixed(1) + ' ' + bottom + ' Z';

    chart.append(
      svg('path', { d: areaD, fill: 'url(#' + gradId + ')' }),
      svg('path', { d: closedD, fill: 'none', stroke: 'var(--ov-silver-line)', 'stroke-width': 2.2, 'stroke-linecap': 'round' }),
      svg('path', { d: openedD, fill: 'none', stroke: 'var(--ov-ink-line)', 'stroke-width': 2.4, 'stroke-linecap': 'round' }),
    );

    list.forEach((g, i) => {
      const x = openedPts[i][0];
      chart.append(svg('text', { x, y: h - 10, 'text-anchor': 'middle', fill: 'var(--muted)', 'font-size': mobile ? 13 : 11 }, (i + 1) + '月'));
      if (g.closed > 0) {
        const dotC = svg('circle', { cx: closedPts[i][0], cy: closedPts[i][1], r: 3.8, fill: 'var(--surface-solid)', stroke: 'var(--ov-silver-line)', 'stroke-width': 2 });
        dotC.append(svg('title', {}, g.month + ' 结案 ' + g.closed + ' 件'));
        chart.append(dotC);
      }
      if (g.opened > 0) {
        const dotO = svg('circle', { cx: openedPts[i][0], cy: openedPts[i][1], r: 4, fill: 'var(--surface-solid)', stroke: 'var(--ov-ink-line)', 'stroke-width': 2.2 });
        dotO.append(svg('title', {}, g.month + ' 新收 ' + g.opened + ' 件（标的 ' + compactMoney(g.claim_fen) + '）'));
        chart.append(dotO);
      }
    });
    box.append(chart);
    return box;
  }

  // 三、主行右图：彩色双层排名前置条形图（对标参考图 Popular Product）
  function renderSubsidiaryRankCard(list, totalCases) {
    const box = node('section', 'ov-panel ov-hero-right');
    const rightLegend = node('div', 'ov-dot-legend');
    rightLegend.append(node('span', 'ov-dl-item', '上条 标的 · 下灰条 件数'));
    box.append(makeCardHead('rank', '分子公司分布', rightLegend));

    const palette = ['var(--ov-p-amber)', 'var(--ov-p-violet)', 'var(--ov-p-coral)', 'var(--ov-p-sage)', 'var(--ov-p-blue)'];
    const wrap = node('div', 'ov-rank-list');
    const maxClaim = Math.max(1, ...list.map(g => Number(g.claim_fen)));
    const maxCount = Math.max(1, ...list.map(g => g.total));

    if (!list.length) {
      wrap.append(node('p', 'ov-empty', '暂无匹配案件'));
    } else {
      const sorted = [...list].sort((a, b) => (BigInt(b.claim_fen) > BigInt(a.claim_fen) ? 1 : BigInt(b.claim_fen) < BigInt(a.claim_fen) ? -1 : b.total - a.total));
      sorted.forEach((g, idx) => {
        const color = palette[idx % palette.length];
        const share = pct(g.total, totalCases);
        const row = button('', () => toggle('subsidiary', g.value), 'ov-rank-item');
        row.setAttribute('aria-pressed', String(filters.subsidiary === g.value));
        row.title = g.label + '：' + g.total + ' 件（' + share + '%），标的 ' + exactMoney(g.claim_fen);

        const head = node('div', 'ov-rank-head');
        head.append(
          node('span', 'ov-rank-name', g.label),
          node('span', 'ov-rank-val', compactMoney(g.claim_fen) + ' · ' + g.total + ' 件'),
        );
        const barW = BigInt(g.claim_fen) > 0n ? Math.max(6, Math.round(100 * Number(g.claim_fen) / maxClaim)) : 0;
        const cntW = Math.max(6, Math.round(100 * g.total / maxCount));
        const track = node('div', 'ov-rank-bars');
        const mainBar = node('i', 'ov-rank-main');
        mainBar.style.width = barW + '%';
        mainBar.style.background = color;
        const shadowBar = node('i', 'ov-rank-sub');
        shadowBar.style.width = cntW + '%';
        track.append(mainBar, shadowBar);
        row.append(head, track);
        wrap.append(row);
      });
    }
    const scale = node('div', 'ov-rank-scale');
    scale.append(node('span', '', '0'), node('span', '', '按最高标的归一化'), node('span', '', compactMoney(String(maxClaim))));
    box.append(wrap, scale);
    return box;
  }

  // 四、次行 3 张对标卡片：案件标的对比（含均值虚线）/ 案件状态与风险 / 办案成本与执行
  function renderClaimComparisonCard(rows, s) {
    const box = node('section', 'ov-panel');
    box.append(makeCardHead('money', '案件标的对比', node('small', '', '点击柱条查看案件')));
    const avgFen = rows.length ? String(BigInt(s.total_claim_fen) / BigInt(rows.length)) : '0';
    const metric = node('div', 'ov-card-metric');
    const valEl = node('strong', '', compactMoney(avgFen));
    valEl.title = '案均标的额：' + exactMoney(avgFen);
    metric.append(valEl, node('span', 'ov-delta is-neutral', '案均标的'), node('small', '', '共 ' + rows.length + ' 件'));
    box.append(metric);

    const ranked = [...rows].filter(c => c.claim_amount_fen != null)
      .sort((a, b) => (BigInt(b.claim_amount_fen) > BigInt(a.claim_amount_fen) ? 1 : -1))
      .slice(0, 8);
    if (!ranked.length) {
      box.append(node('p', 'ov-empty', '尚未登记标的额'));
      return box;
    }
    const w = 340, h = 158, left = 12, right = 296, top = 16, bottom = 132;
    const plotH = bottom - top;
    const peak = Math.max(1, ...ranked.map(c => Number(c.claim_amount_fen)));
    const avgY = bottom - (Number(avgFen) * plotH / peak);
    const chart = svg('svg', { viewBox: '0 0 ' + w + ' ' + h, class: 'ov-mini-chart' });

    for (const frac of [0, 0.5, 1]) {
      const y = bottom - frac * plotH;
      chart.append(
        svg('line', { x1: left, y1: y, x2: right, y2: y, stroke: 'var(--ov-grid)', 'stroke-width': 1 }),
        svg('text', { x: w - 4, y: y + 3.5, 'text-anchor': 'end', fill: 'var(--muted)', 'font-size': 10 }, frac === 0 ? '0' : compactMoney(String(Math.round(peak * frac))).replace('¥', '')),
      );
    }

    const slot = (right - left) / Math.max(1, ranked.length);
    const bw = Math.min(26, Math.max(10, slot * 0.52));
    ranked.forEach((c, i) => {
      const cx = left + slot * (i + 0.5);
      const bh = Math.max(6, Number(c.claim_amount_fen) * plotH / peak);
      const fill = c.risk_level === 'major' ? 'var(--ov-p-amber)' : 'var(--ov-p-amber-soft)';
      const rect = svg('rect', { x: cx - bw / 2, y: bottom - bh, width: bw, height: bh, rx: 4, fill, class: 'ov-click-bar' });
      rect.append(svg('title', {}, c.name + '：标的 ' + exactMoney(c.claim_amount_fen)));
      rect.addEventListener('click', () => openCase(c));
      chart.append(rect);
      const lead = [...(c.subsidiary || c.name)].slice(0, 2).join('');
      const proc = [...(c.procedure || '')].slice(0, 2).join('');
      const shortName = proc ? lead + '·' + proc : [...c.name].slice(0, 4).join('');
      chart.append(svg('text', { x: cx, y: h - 6, 'text-anchor': 'middle', fill: 'var(--muted)', 'font-size': 10 }, shortName));
    });

    // 均值虚线 + 炭黑胶囊徽标（呼应参考图 Avg 标记）
    chart.append(
      svg('line', { x1: left, y1: avgY, x2: right, y2: avgY, stroke: 'var(--ov-ink-line)', 'stroke-width': 1.2, 'stroke-dasharray': '3 3' }),
      svg('rect', { x: left, y: avgY - 9, width: 32, height: 18, rx: 4, fill: 'var(--ov-ink-line)' }),
      svg('text', { x: left + 16, y: avgY + 3.5, 'text-anchor': 'middle', fill: 'var(--ov-ink-invert)', 'font-size': 9.5, 'font-weight': 700 }, '均值'),
    );
    box.append(chart);
    return box;
  }

  function renderStatusRiskCard(g, s) {
    const box = node('section', 'ov-panel');
    box.append(makeCardHead('shield', '状态与风险构成', node('small', '', '点击联动筛选')));
    const metric = node('div', 'ov-card-metric');
    metric.append(
      node('strong', '', s.active_cases + ' 件在办'),
      node('span', 'ov-delta ' + (s.major_risk_cases ? 'is-down' : 'is-up'), s.major_risk_cases ? ('重大 ' + s.major_risk_cases + ' 件') : '风险平稳'),
      node('small', '', '已结 ' + s.closed_cases + ' 件'),
    );
    box.append(metric);

    const buildBand = (label, list, key, colors) => {
      const grp = node('div', 'ov-comp-group');
      grp.append(node('div', 'ov-comp-label', label));
      const bar = node('div', 'ov-seg-bar');
      const total = list.reduce((n, x) => n + x.count, 0);
      list.forEach((item, i) => {
        if (!item.count) return;
        const seg = button('', () => toggle(key, item.key), 'ov-seg');
        seg.style.flex = String(item.count);
        seg.style.background = colors[i];
        seg.title = item.label + '：' + item.count + ' 件（' + pct(item.count, total) + '%）';
        bar.append(seg);
      });
      if (!total) bar.append(node('i', 'ov-seg-empty'));
      const chips = node('div', 'ov-comp-chips');
      list.forEach((item, i) => {
        const chip = button('', () => toggle(key, item.key), 'ov-mini-chip' + (!item.count ? ' is-zero' : ''));
        chip.setAttribute('aria-pressed', String(filters[key] === item.key));
        const dot = node('i', 'ov-dot');
        dot.style.background = colors[i];
        chip.append(dot, node('span', '', item.label), node('b', '', item.count + ' 件'), node('small', '', pct(item.count, total) + '%'));
        chips.append(chip);
      });
      grp.append(bar, chips);
      return grp;
    };

    box.append(
      buildBand('案件状态', g.by_status, 'status', ['var(--ov-ink-line)', 'var(--ov-p-amber)', 'var(--ov-silver-line)']),
      buildBand('风险等级', g.by_risk, 'risk_level', ['var(--ov-p-coral)', 'var(--ov-p-amber)', 'var(--ov-p-sage)']),
    );
    return box;
  }

  function renderCostExecutionCard(s) {
    const box = node('section', 'ov-panel');
    const totalCostFen = String(BigInt(s.lawyer_fee_payable_fen) + BigInt(s.expense_total_fen));
    const totalPaidFen = String(BigInt(s.lawyer_fee_paid_fen) + BigInt(s.expense_paid_fen));
    const totalPct = ratioPct(totalPaidFen, totalCostFen);
    const feePct = ratioPct(s.lawyer_fee_paid_fen, s.lawyer_fee_payable_fen);
    const expPct = ratioPct(s.expense_paid_fen, s.expense_total_fen);

    const legend = node('div', 'ov-dot-legend');
    legend.append(node('span', 'ov-dl-item', null), node('span', 'ov-dl-item', null));
    legend.firstChild.append(node('i', 'ov-dl-dot is-ink'), document.createTextNode('已付'));
    legend.lastChild.append(node('i', 'ov-dl-dot is-silver'), document.createTextNode('未付'));
    box.append(makeCardHead('cost', '办案成本与付款', legend));

    const metric = node('div', 'ov-card-metric');
    const totalEl = node('strong', '', compactMoney(totalCostFen));
    totalEl.title = '总成本：' + exactMoney(totalCostFen) + '（已付 ' + exactMoney(totalPaidFen) + '）';
    metric.append(
      totalEl,
      node('span', 'ov-delta is-up', totalPct != null ? ('已付 ' + totalPct + '%') : '暂未登记'),
      node('small', '', '律师费 + 案件费用'),
    );
    box.append(metric);

    // 炭黑与浅灰竖条柱对照（呼应参考图 Total Sessions 的黑白灰柱感）+ 明细行
    const rows = [
      { label: '应付律师费', total: s.lawyer_fee_payable_fen, paid: s.lawyer_fee_paid_fen, unpaid: s.lawyer_fee_unpaid_fen, p: feePct },
      { label: '案件费用', total: s.expense_total_fen, paid: s.expense_paid_fen, unpaid: s.expense_unpaid_fen, p: expPct },
      { label: '已回款 / 赔付', total: s.total_award_fen, paid: s.total_settled_fen, unpaid: String(BigInt(s.total_award_fen) > BigInt(s.total_settled_fen) ? BigInt(s.total_award_fen) - BigInt(s.total_settled_fen) : 0n), p: ratioPct(s.total_settled_fen, s.total_award_fen), alt: true },
    ];
    const list = node('div', 'ov-cost-bars');
    for (const r of rows) {
      const item = node('div', 'ov-cost-item');
      const top = node('div', 'ov-cost-top');
      top.append(node('span', '', r.label), node('b', '', compactMoney(r.alt ? r.paid : r.total)));
      const track = node('div', 'ov-cost-track');
      const fill = node('i', r.alt ? 'is-sage' : 'is-ink');
      fill.style.width = (r.p == null ? 0 : r.p) + '%';
      track.append(fill);
      const sub = node('div', 'ov-cost-sub');
      sub.append(
        node('small', '', r.alt ? ('裁判/调解 ' + compactMoney(r.total)) : ('已付 ' + compactMoney(r.paid))),
        node('small', '', r.alt ? (r.p != null ? '回款率 ' + r.p + '%' : '—') : ('未付 ' + compactMoney(r.unpaid))),
      );
      item.append(top, track, sub);
      list.append(item);
    }
    box.append(list);
    return box;
  }

  // 五、办理焦点与风险文字速览卡
  function renderBrief(rows, s) {
    const overdueCases = rows.filter(c => c.status === 'active' && c.next_due && c.next_due < data.today)
      .sort((a, b) => a.next_due.localeCompare(b.next_due));
    const soonCases = rows.filter(c => c.status === 'active' && c.next_due && c.next_due >= data.today && dayDiff(c.next_due, data.today) <= 7)
      .sort((a, b) => a.next_due.localeCompare(b.next_due));
    const majorActive = rows.filter(c => c.status === 'active' && c.risk_level === 'major');
    const items = [];
    for (const c of overdueCases) {
      const days = Math.abs(dayDiff(c.next_due, data.today));
      items.push({
        tone: 'danger', tag: '已逾期 ' + days + ' 日', c,
        headline: c.name,
        meta: [c.next_due + ' 到期', c.subsidiary, c.inhouse_lead && ('法务 ' + c.inhouse_lead), c.claim_amount_fen != null && ('标的 ' + compactMoney(c.claim_amount_fen))].filter(Boolean).join(' · '),
      });
    }
    for (const c of soonCases) {
      const days = dayDiff(c.next_due, data.today);
      items.push({
        tone: 'amber', tag: days === 0 ? '今日截止' : days + ' 日内到期', c,
        headline: c.name,
        meta: [c.next_due + ' 到期', c.risk_level === 'major' ? '重大风险' : '', c.subsidiary, c.inhouse_lead && ('法务 ' + c.inhouse_lead), c.exposure_amount_fen != null && ('敞口 ' + compactMoney(c.exposure_amount_fen))].filter(Boolean).join(' · '),
      });
    }
    for (const c of majorActive) {
      if (items.some(x => x.c.id === c.id)) continue;
      items.push({
        tone: 'danger', tag: '重大风险在办', c,
        headline: c.name,
        meta: [c.subsidiary, c.stage, c.claim_amount_fen != null && ('标的 ' + compactMoney(c.claim_amount_fen)), c.exposure_amount_fen != null && ('敞口 ' + compactMoney(c.exposure_amount_fen))].filter(Boolean).join(' · '),
      });
    }
    const head = makeCardHead('clock', '办理焦点与风险速览',
      node('small', '', items.length ? '共 ' + items.length + ' 项重点事项 · 点击直达案件' : '当前无逾期或高危预警'));
    const body = node('div', 'ov-brief-body');
    if (items.length) {
      for (const it of items) {
        const row = button('', () => openCase(it.c), 'ov-alert-row ov-alert-' + it.tone);
        row.append(
          node('span', 'ov-badge ' + (it.tone === 'danger' ? 'ov-overdue' : 'ov-due-soon'), it.tag),
          node('span', 'ov-alert-main', null),
        );
        row.lastChild.append(node('b', '', it.headline), node('small', '', it.meta));
        row.append(node('span', 'ov-alert-go', '查看 ›'));
        body.append(row);
      }
    } else {
      body.append(node('p', 'ov-brief-clear',
        rows.length
          ? '当前筛选范围内共 ' + s.total_cases + ' 件案件（在办 ' + s.active_cases + ' 件，已结 ' + s.closed_cases + ' 件），无已逾期或 7 日内紧急到期事项。'
          : '暂无匹配案件。'));
    }
    briefBox.replaceChildren(head, body);
  }

  // 六、文字结构化速览卡与名录卡
  function renderStructureCard(g, totalCases) {
    const box = node('section', 'ov-panel');
    box.append(makeCardHead('cases', '案件分类与归属结构', node('small', '', '点击标签筛选')));
    const body = node('div', 'ov-struct-groups');
    const addGroup = (heading, items, filterKey, showMoney = false) => {
      const grp = node('div', 'ov-struct-group');
      grp.append(node('div', 'ov-struct-title', heading));
      const wrap = node('div', 'ov-chip-grid');
      if (!items.length) wrap.append(node('small', '', '暂无数据'));
      else {
        for (const item of items) {
          const chip = filterKey
            ? button('', () => toggle(filterKey, item.value), 'ov-stat-chip')
            : node('div', 'ov-stat-chip is-static');
          if (filterKey) chip.setAttribute('aria-pressed', String(filters[filterKey] === item.value));
          chip.title = item.label + '：' + item.total + ' 件，标的 ' + exactMoney(item.claim_fen);
          chip.append(node('span', 'ov-chip-name', item.label), node('b', 'ov-chip-num', item.total + ' 件'));
          if (totalCases && filterKey === 'case_type') chip.append(node('small', 'ov-chip-sub', pct(item.total, totalCases) + '%'));
          if (showMoney && BigInt(item.claim_fen) > 0n) chip.append(node('small', 'ov-chip-money', compactMoney(item.claim_fen)));
          wrap.append(chip);
        }
      }
      grp.append(wrap);
      body.append(grp);
    };
    addGroup('案件类型', g.by_type, 'case_type', true);
    addGroup('所属部门', g.by_department, 'department', false);
    if (g.by_close_method.length) addGroup('已结案件结案方式', g.by_close_method, null, false);
    box.append(body);
    return box;
  }

  function renderRosterCard(titleText, list, filterKey, { showFee = false } = {}) {
    const box = node('section', 'ov-panel');
    box.append(makeCardHead('people', titleText, node('small', '', list.length ? '共 ' + list.length + ' 项 · 点击筛选' : '')));
    const wrap = node('div', 'ov-roster');
    if (!list.length) wrap.append(node('p', 'ov-empty', '暂无登记记录'));
    else {
      for (const g of list) {
        const row = button('', () => toggle(filterKey, g.value), 'ov-roster-row');
        row.setAttribute('aria-pressed', String(filters[filterKey] === g.value));
        row.title = g.label + '：共 ' + g.total + ' 件（在办 ' + g.active + ' / 已结 ' + g.closed + '），标的 ' + exactMoney(g.claim_fen);
        const avatar = node('span', 'ov-avatar', [...g.label][0] || '未');
        const info = node('div', 'ov-roster-info');
        info.append(node('b', 'ov-roster-name', g.label));
        const parts = ['在办 ' + g.active, '已结 ' + g.closed];
        if (showFee && BigInt(g.fee_fen) > 0n) parts.push('律师费 ' + compactMoney(g.fee_fen));
        info.append(node('div', 'ov-roster-sub', parts.join(' · ')));
        const right = node('div', 'ov-roster-right');
        right.append(
          node('strong', '', g.total + ' 件'),
          node('small', '', BigInt(g.claim_fen) > 0n ? compactMoney(g.claim_fen) : '未填标的'),
        );
        row.append(avatar, info, right);
        wrap.append(row);
      }
    }
    box.append(wrap);
    return box;
  }

  function detail(c) {
    const dialog = node('dialog', 'ov-detail');
    const close = button('关闭', () => dialog.close());
    const header = node('header', 'ov-row');
    header.append(node('h2', 'ov-title', c.name), close);
    const grid = node('dl');
    for (const [key, label] of Object.entries(columns)) {
      if (key === 'name') continue;
      const val = key.endsWith('_fen')
        ? (c[key] == null ? '—' : exactMoney(c[key]))
        : (display(key, c[key]) || '—');
      grid.append(node('dt', '', label), node('dd', '', val));
    }
    const tools = node('div', 'ov-row');
    const list = node('ol');
    let kind = '', reverse = false;
    const states = { done: '完成', pending: '待完成', open: '未完成', cancelled: '取消', waived: '放弃', missed: '错过' };
    const kinds = { event: '事件', deadline: '期限', task: '待办', log: '日志' };
    function trace() {
      tools.replaceChildren();
      for (const [key, name] of Object.entries({ '': '全部', ...kinds })) {
        const pill = button(name, () => { kind = key; trace(); });
        pill.setAttribute('aria-pressed', String(key === kind));
        tools.append(pill);
      }
      tools.append(button(reverse ? '最新在前 ↓' : '时间正序 ↑', () => { reverse = !reverse; trace(); }));
      const items = c.timeline.filter(t => !kind || t.kind === kind);
      if (reverse) items.reverse();
      list.replaceChildren();
      if (!items.length) list.append(node('li', '', '暂无记录'));
      for (const t of items) {
        const li = node('li');
        li.append(node('small', '', [t.date, t.time, kinds[t.kind], states[t.status], t.is_manual_override && '人工设定',
          t.advisory && '参考', t.location].filter(Boolean).join('　')), node('h3', '', t.title),
        node('div', '', [t.instrument, t.service_method, t.basis, t.calc_note, t.override_reason,
          t.plan_date && '计划 ' + t.plan_date, t.done_at && '完成 ' + t.done_at, t.note,
          t.minutes != null && t.minutes + ' 分钟', t.artifacts].filter(Boolean).join(' · ')));
        list.append(li);
      }
    }
    dialog.append(header, grid, node('h2', '', '办案时间线'), tools, list);
    trace();
    dialog.addEventListener('close', () => dialog.remove());
    root.append(dialog);
    dialog.showModal();
  }

  function sortRows(rows) {
    rows.sort((a, b) => {
      const x = a[order], y = b[order];
      const blank = v => v === null || v === '';
      if (blank(x) || blank(y)) return Number(blank(x)) - Number(blank(y));
      const cmp = order.endsWith('_fen')
        ? (BigInt(x) < BigInt(y) ? -1 : BigInt(x) > BigInt(y) ? 1 : 0)
        : display(order, x).localeCompare(display(order, y), 'zh', { numeric: true });
      return cmp * direction;
    });
  }

  function mobileLedger(rows) {
    const sortKeys = ['next_due', 'claim_amount_fen', 'exposure_amount_fen', 'risk_level', 'status', 'accepted_at', 'closed_on', 'name'];
    const sortBar = node('div', 'ov-mobile-sort');
    const sel = node('select');
    sel.setAttribute('aria-label', '排序方式');
    for (const k of sortKeys) {
      const opt = node('option', '', '按 ' + columns[k] + ' 排序');
      opt.value = k;
      if (k === order) opt.selected = true;
      sel.append(opt);
    }
    sel.onchange = () => { order = sel.value; draw(); };
    const dirBtn = button(direction === 1 ? '升序 ↑' : '降序 ↓', () => { direction = -direction; draw(); });
    sortBar.append(sel, dirBtn);

    const list = node('div', 'ov-card-list');
    for (const c of rows) {
      const card = node('article', 'ov-case-card');
      card.tabIndex = 0;
      card.onclick = () => openCase(c);
      card.onkeydown = e => { if (e.key === 'Enter') card.click(); };
      const top = node('div', 'ov-case-top');
      top.append(node('h3', 'ov-case-name', c.name));
      const badges = node('div', 'ov-case-badges');
      badges.append(
        node('span', 'ov-badge ov-risk-' + c.risk_level, display('risk_level', c.risk_level)),
        node('span', 'ov-badge ov-status-' + c.status, display('status', c.status)),
      );
      top.append(badges);

      const subline = node('div', 'ov-case-sub');
      const parts = [c.case_no, c.case_type, c.stage].filter(Boolean);
      if (parts.length) subline.append(node('span', '', parts.join(' · ')));
      if (c.next_due) {
        const overdue = c.next_due < data.today;
        subline.append(node('span', 'ov-badge ' + (overdue ? 'ov-overdue' : 'ov-due-soon'),
          (overdue ? '逾期 ' : '期限 ') + c.next_due));
      }

      const metrics = node('div', 'ov-case-metrics');
      const addMetric = (lbl, fen) => {
        const item = node('div', 'ov-case-metric');
        item.append(node('small', '', lbl), node('b', '', fen == null ? '—' : compactMoney(fen)));
        metrics.append(item);
      };
      addMetric('标的额', c.claim_amount_fen);
      if (c.status === 'closed') {
        addMetric('裁判 / 调解额', c.award_amount_fen);
        addMetric('已回款 / 赔付', c.settled_amount_fen);
      } else {
        addMetric('风险敞口', c.exposure_amount_fen);
        addMetric('应付律师费', c.lawyer_fee_payable_fen);
      }

      const meta = node('div', 'ov-case-meta');
      meta.textContent = [c.subsidiary, c.department, c.inhouse_lead && ('法务 ' + c.inhouse_lead), c.law_firm]
        .filter(Boolean).join(' · ') || '归属待补';

      const foot = node('div', 'ov-case-foot');
      foot.append(
        node('small', '', c.timeline.length ? '时间线 ' + c.timeline.length + ' 条记录' : '暂无时间线记录'),
        node('span', 'ov-case-more', live ? '进入详情 ›' : '查看详情与时间线 ›'),
      );
      card.append(top, subline, metrics, meta, foot);
      list.append(card);
    }
    ledger.replaceChildren(makeCardHead('cases', '案件台账 · ' + rows.length + ' 件', node('small', '', '轻触卡片查看详情')), sortBar, list);
    if (!rows.length) ledger.append(node('p', 'ov-empty', '没有符合条件的案件，请调整筛选条件。'));
  }

  function table(rows) {
    sortRows(rows);
    if (viewMode === 'mobile') {
      mobileLedger(rows);
      return;
    }
    const keys = ['name', 'case_no', 'risk_level', 'status', 'next_due', 'claim_amount_fen', 'exposure_amount_fen',
      'subsidiary', 'department', 'case_type', 'stage', 'inhouse_lead', 'law_firm', 'accepted_at', 'closed_on',
      'award_amount_fen', 'settled_amount_fen', 'lawyer_fee_payable_fen', 'expense_total_fen'];
    const wrap = node('div', 'ov-scroll');
    const tbl = node('table'), head = node('thead'), tr = node('tr'), body = node('tbody');
    for (const key of keys) {
      const th = node('th', key.endsWith('_fen') ? 'ov-num' : '');
      th.append(button(columns[key] + (order === key ? (direction === 1 ? ' ▲' : ' ▼') : ''), () => {
        direction = order === key ? -direction : 1;
        order = key;
        const left = wrap.scrollLeft;
        draw();
        ledger.querySelector('.ov-scroll').scrollLeft = left;
      }));
      if (order === key) th.setAttribute('aria-sort', direction === 1 ? 'ascending' : 'descending');
      tr.append(th);
    }
    head.append(tr);
    for (const c of rows) {
      const row = node('tr');
      row.tabIndex = 0;
      row.onclick = () => openCase(c);
      row.onkeydown = e => { if (e.key === 'Enter') row.click(); };
      for (const key of keys) {
        const isNum = key.endsWith('_fen');
        const td = node('td', isNum ? 'ov-num' : '');
        if (key === 'risk_level') {
          td.append(node('span', 'ov-badge ov-risk-' + c.risk_level, display(key, c[key])));
        } else if (key === 'status') {
          td.append(node('span', 'ov-badge ov-status-' + c.status, display(key, c[key])));
        } else if (key === 'next_due' && c[key] && c[key] < data.today) {
          td.append(node('span', 'ov-badge ov-overdue', c[key] + ' 逾期'));
        } else if (isNum) {
          td.textContent = c[key] == null ? '—' : exactYuan(c[key]);
        } else {
          td.textContent = display(key, c[key]) || '—';
        }
        row.append(td);
      }
      body.append(row);
    }
    tbl.append(head, body);
    wrap.append(tbl);
    ledger.replaceChildren(
      makeCardHead('cases', '案件台账 · ' + rows.length + ' 件',
        node('small', '', live ? '点击任意案件行进入详情页' : '点击任意案件行查看详情与办案时间线')),
      wrap,
    );
    if (!rows.length) ledger.append(node('p', 'ov-empty', '没有符合条件的案件，请调整筛选条件。'));
  }

  function draw() {
    for (const [key, { select, values }] of controls) select.selectedIndex = values.indexOf(filters[key]) + 1;
    const dimCount = Object.keys(filters).filter(k => k !== 'q').length;
    filterToggle.textContent = (filtersOpen ? '收起筛选' : '筛选条件') + (dimCount ? ' · ' + dimCount : '');
    pills.replaceChildren(...Object.entries(filters).map(([key, value]) =>
      button(labelFor(key, value) + ' ×', () => change(key, undefined))));
    const rows = data.cases.filter(c => matches(c, filters));
    const year = filters.year || data.year;
    const { summary: s, charts: g } = aggregate(rows, year);

    renderKpiStrip(s);
    heroCharts.replaceChildren(
      renderTrendLineChart(g.monthly_trend, year, s),
      renderSubsidiaryRankCard(g.by_subsidiary, s.total_cases),
    );
    subCharts.replaceChildren(
      renderClaimComparisonCard(rows, s),
      renderStatusRiskCard(g, s),
      renderCostExecutionCard(s),
    );
    renderBrief(rows, s);
    digest.replaceChildren(
      renderStructureCard(g, s.total_cases),
      renderRosterCard('企业法务分工', g.by_inhouse_lead, 'inhouse_lead'),
      renderRosterCard('代理律所合作', g.by_law_firm, 'law_firm', { showFee: true }),
    );
    table(rows);
  }
  applyLayout();
  draw();
}
