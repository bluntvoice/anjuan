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

  const toolbar = node('header', 'ov-header');
  const title = node('div', 'ov-title');
  const metaRow = node('div', 'ov-meta-row');
  metaRow.append(
    node('span', 'ov-meta-chip', data.scope_label),
    node('span', 'ov-meta-sep', '·'),
    node('span', '', '统计日 ' + data.today),
    node('span', 'ov-meta-sep', '·'),
    node('span', 'ov-meta-mode', live ? '实时台账' : (viewMode === 'mobile' ? '手机离线快照' : '离线快照')),
    node('span', 'ov-meta-sep', '·'),
    node('span', '', '金额单位：元 / 万元'),
  );
  title.append(node('h1', '', '企业法务统计总览'), metaRow);

  const actions = node('div', 'ov-actions');
  const switcher = node('div', 'ov-view-switch');
  switcher.setAttribute('role', 'group');
  switcher.setAttribute('aria-label', '排版视图');
  const btnDesktop = button('电脑版', () => { viewMode = 'desktop'; filtersOpen = true; applyLayout(); draw(); });
  const btnMobile = button('手机版', () => { viewMode = 'mobile'; filtersOpen = false; applyLayout(); draw(); });
  switcher.append(btnDesktop, btnMobile);
  actions.append(switcher);
  if (live) {
    actions.append(
      button('导出电脑版 (HTML)', () => live.download('html', filters, 'auto'), 'ov-primary'),
      button('导出手机版 (HTML)', () => live.download('html', filters, 'mobile'), 'ov-mobile-cta'),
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
  const cards = node('div', 'ov-cards');
  const briefBox = node('section', 'ov-brief');
  const charts = node('div', 'ov-charts');
  const digest = node('div', 'ov-digest');
  const ledger = node('section', 'ov-ledger');
  root.append(toolbar);
  const labelFor = (key, v) => (dimensions[key] || '关键词') + ' · ' + (display(key, v) || '未填写');
  if (!live && Object.keys(data.filters).length) {
    root.append(node('p', 'ov-export-scope', '导出筛选范围：' +
      Object.entries(data.filters).map(([k, v]) => labelFor(k, v)).join(' / ')));
  }
  root.append(filterWrap, pills, cards, briefBox, node('p', 'ov-caption',
    '口径说明：期限达标率按已完成、已错过及逾期未完成的约束性期限计算（排除放弃项）；未填收案日按建档日归入年度趋势；律师费仅统计已登记应付条款；点击图表项、分类胶囊或负责人行均可实时联动筛选。'),
  charts, digest, ledger);

  function change(key, value) {
    if (value === undefined) delete filters[key];
    else filters[key] = value;
    if (key === 'q' && value === undefined) search.value = '';
    draw();
  }
  const toggle = (key, value) => change(key, filters[key] === value ? undefined : value);
  const openCase = c => live ? live.open(c.id) : detail(c);

  function makePanel(parent, name, legends = [], cls = '') {
    const box = node('section', 'ov-panel' + (cls ? ' ' + cls : ''));
    const head = node('div', 'ov-panel-head');
    head.append(node('h2', '', name));
    if (legends.length) {
      const leg = node('div', 'ov-legend-inline');
      for (const [text, color] of legends) {
        const item = node('span', 'ov-leg-item');
        if (color) {
          const swatch = node('i', 'ov-swatch');
          swatch.style.background = color;
          item.append(swatch);
        }
        item.append(document.createTextNode(text));
        leg.append(item);
      }
      head.append(leg);
    }
    box.append(head);
    parent.append(box);
    return box;
  }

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
    const head = node('div', 'ov-brief-head');
    head.append(
      node('h2', '', '办理焦点与风险速览'),
      node('small', '', items.length ? '共 ' + items.length + ' 项重点事项 · 点击直达案件' : '当前无逾期或高危预警'),
    );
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
      const ok = node('p', 'ov-brief-clear',
        rows.length
          ? '当前筛选范围内共 ' + s.total_cases + ' 件案件（在办 ' + s.active_cases + ' 件，已结 ' + s.closed_cases + ' 件），无已逾期期限或 7 日内紧急到期事项。'
          : '暂无匹配案件。');
      body.append(ok);
    }
    briefBox.replaceChildren(head, body);
  }

  function bars(name, list, key, opts = {}) {
    const { amounts = false, color = 'var(--ov-teal)', totalCases = 0 } = opts;
    const legends = amounts
      ? [['案件数', 'var(--ov-teal)'], ['标的额', 'var(--ov-blue)']]
      : (list.length ? [['共 ' + list.length + ' 项 · 点击筛选', '']] : []);
    const box = makePanel(charts, name, legends);
    const wrap = node('div', 'ov-bars');
    const max = Math.max(1, ...list.map(g => g.total));
    const peak = Math.max(1, ...list.map(g => Number(g.claim_fen)));
    for (const g of list) {
      const active = filters[key] === g.value;
      const row = button('', () => toggle(key, g.value), 'ov-bar');
      row.setAttribute('aria-pressed', String(active));
      const share = pct(g.total, totalCases);
      row.title = g.label + '：' + g.total + ' 件（占 ' + share + '%）' +
        (amounts ? '，标的 ' + exactMoney(g.claim_fen) : '');
      const head = node('div', 'ov-bar-head');
      head.append(node('span', 'ov-bar-label', g.label));
      const stat = node('span', 'ov-bar-stat');
      stat.append(node('b', '', g.total + ' 件'));
      if (totalCases) stat.append(node('small', '', ' ' + share + '%'));
      if (amounts) stat.append(node('span', 'ov-bar-money', compactMoney(g.claim_fen)));
      head.append(stat);
      const h = amounts ? 22 : 10;
      const chart = svg('svg', { viewBox: '0 0 600 ' + h, preserveAspectRatio: 'none', class: amounts ? 'ov-bar-svg-dual' : 'ov-bar-svg', 'aria-hidden': true });
      const wCount = Math.max(8, 600 * g.total / max);
      if (amounts) {
        chart.append(
          svg('rect', { x: 0, y: 1, width: 600, height: 8, rx: 4, fill: 'var(--ov-track)' }),
          svg('rect', { x: 0, y: 1, width: wCount, height: 8, rx: 4, fill: 'var(--ov-teal)' }),
          svg('rect', { x: 0, y: 13, width: 600, height: 7, rx: 3.5, fill: 'var(--ov-track)' }),
        );
        if (BigInt(g.claim_fen) > 0n) {
          chart.append(svg('rect', { x: 0, y: 13, width: Math.max(8, 600 * Number(g.claim_fen) / peak), height: 7, rx: 3.5, fill: 'var(--ov-blue)' }));
        }
      } else {
        chart.append(
          svg('rect', { x: 0, y: 1, width: 600, height: 8, rx: 4, fill: 'var(--ov-track)' }),
          svg('rect', { x: 0, y: 1, width: wCount, height: 8, rx: 4, fill: color }),
        );
      }
      row.append(head, chart);
      wrap.append(row);
    }
    if (!list.length) wrap.append(node('p', 'ov-empty', '暂无匹配案件'));
    box.append(wrap);
  }

  function ring(box, name, list, key, colors) {
    const group = node('div', 'ov-ring');
    const chart = svg('svg', { viewBox: '0 0 132 132', 'aria-label': name });
    const total = list.reduce((n, g) => n + g.count, 0);
    const nonZero = list.filter(g => g.count > 0).length;
    const gap = nonZero > 1 ? 1.4 : 0;
    const track = { cx: 66, cy: 66, r: 50, fill: 'none', 'stroke-width': 15 };
    chart.append(
      svg('circle', { ...track, stroke: 'var(--ov-track)' }),
      svg('text', { x: 66, y: 62, 'text-anchor': 'middle', fill: 'currentColor', 'font-size': 24, 'font-weight': 700 }, total),
      svg('text', { x: 66, y: 82, 'text-anchor': 'middle', fill: 'var(--muted)', 'font-size': 11.5 }, name),
    );
    group.append(chart);
    let offset = 0;
    const legendList = node('div', 'ov-ring-legend');
    list.forEach((g, i) => {
      const select = () => toggle(key, g.key);
      const share = pct(g.count, total);
      if (g.count) {
        const raw = 100 * g.count / total;
        const dash = Math.max(0.8, raw - gap);
        const arc = svg('circle', {
          ...track, pathLength: 100, stroke: colors[i],
          'stroke-dasharray': dash + ' ' + (100 - dash),
          'stroke-dashoffset': -(offset + gap / 2),
          transform: 'rotate(-90 66 66)', class: 'ov-arc',
        });
        arc.append(svg('title', {}, g.label + '：' + g.count + ' 件（' + share + '%）'));
        arc.addEventListener('click', select);
        chart.append(arc);
        offset += raw;
      }
      const legend = button('', select, 'ov-ring-item' + (!g.count ? ' is-zero' : ''));
      legend.setAttribute('aria-pressed', String(filters[key] === g.key));
      const dot = node('i', 'ov-dot');
      dot.style.background = colors[i];
      legend.append(dot, node('span', 'ov-ring-label', g.label),
        node('b', 'ov-ring-count', String(g.count)),
        node('small', 'ov-ring-pct', share + '%'));
      legendList.append(legend);
    });
    group.append(legendList);
    box.append(group);
  }

  function trend(list, year) {
    const mobile = viewMode === 'mobile';
    const box = makePanel(charts, year + ' 年 · 新收与结案趋势', [['新收', 'var(--ov-teal)'], ['结案', 'var(--ov-blue)']]);
    const chart = svg('svg', { viewBox: '0 0 500 212', class: 'ov-trend' });
    const rawMax = Math.max(1, ...list.flatMap(g => [g.opened, g.closed]));
    const peak = rawMax <= 4 ? Math.max(2, rawMax) : Math.ceil(rawMax / 2) * 2;
    const top = 24, bottom = 176, left = 30, right = 492;
    const height = bottom - top;
    const ticks = peak <= 3 ? Array.from({ length: peak + 1 }, (_, i) => i) : [0, Math.round(peak / 2), peak];
    for (const t of ticks) {
      const y = bottom - (t * height / peak);
      chart.append(
        svg('line', { x1: left, y1: y, x2: right, y2: y, stroke: t === 0 ? 'var(--rule)' : 'var(--ov-grid)', 'stroke-width': 1, ...(t === 0 ? {} : { 'stroke-dasharray': '3 3' }) }),
        svg('text', { x: left - 6, y: y + 4, 'text-anchor': 'end', fill: 'var(--muted)', 'font-size': mobile ? 13 : 11 }, t),
      );
    }
    const step = (right - left) / 12;
    list.forEach((g, i) => {
      const cx = left + step * (i + 0.5);
      chart.append(svg('text', { x: cx, y: 198, 'text-anchor': 'middle', fill: 'var(--muted)', 'font-size': mobile ? 13.5 : 11.5 }, i + 1 + '月'));
      const pair = [
        ['opened', -12, 'var(--ov-teal)', '新收'],
        ['closed', 2, 'var(--ov-blue)', '结案'],
      ];
      for (const [field, dx, color, label] of pair) {
        const val = g[field];
        if (!val) continue;
        const h = Math.max(5, val * height / peak);
        const rect = svg('rect', { x: cx + dx, y: bottom - h, width: 12, height: h, rx: 3, fill: color, class: 'ov-trend-bar' });
        const tip = g.month + ' ' + label + ' ' + val + ' 件' +
          (field === 'opened' && BigInt(g.claim_fen) > 0n ? '（标的 ' + compactMoney(g.claim_fen) + '）' : '');
        rect.append(svg('title', {}, tip));
        chart.append(rect);
        chart.append(svg('text', { x: cx + dx + 6, y: bottom - h - 5, 'text-anchor': 'middle', fill: 'currentColor', 'font-size': mobile ? 13 : 11, 'font-weight': 700 }, val));
      }
    });
    box.append(chart);
  }

  // 文字结构化速览卡：比生硬的扁平条形图更省空间、信息密度更高
  function renderStructureCard(g, totalCases) {
    const box = makePanel(digest, '案件分类与归属结构', [['点击标签联动筛选', '']], 'ov-struct-panel');
    const body = node('div', 'ov-struct-groups');
    const addGroup = (heading, items, filterKey, showMoney = false) => {
      const grp = node('div', 'ov-struct-group');
      grp.append(node('div', 'ov-struct-title', heading));
      const wrap = node('div', 'ov-chip-grid');
      if (!items.length) {
        wrap.append(node('small', '', '暂无数据'));
      } else {
        for (const item of items) {
          const share = pct(item.total, totalCases);
          const chip = filterKey
            ? button('', () => toggle(filterKey, item.value), 'ov-stat-chip')
            : node('div', 'ov-stat-chip is-static');
          if (filterKey) chip.setAttribute('aria-pressed', String(filters[filterKey] === item.value));
          chip.title = item.label + '：' + item.total + ' 件（在办 ' + item.active + ' / 已结 ' + item.closed + '），标的 ' + exactMoney(item.claim_fen);
          chip.append(
            node('span', 'ov-chip-name', item.label),
            node('b', 'ov-chip-num', item.total + ' 件'),
          );
          if (totalCases && filterKey === 'case_type') chip.append(node('small', 'ov-chip-sub', share + '%'));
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
  }

  // 责任人与合作机构名录卡：呈现 在办/已结 + 标的额 + 律师费（比单维柱图清晰得多）
  function renderRosterCard(titleText, list, filterKey, { showFee = false, accent = 'teal' } = {}) {
    const box = makePanel(digest, titleText, list.length ? [['共 ' + list.length + ' 项 · 点击筛选', '']] : [], 'ov-roster-panel');
    const wrap = node('div', 'ov-roster');
    if (!list.length) {
      wrap.append(node('p', 'ov-empty', '暂无登记记录'));
    } else {
      for (const g of list) {
        const row = button('', () => toggle(filterKey, g.value), 'ov-roster-row');
        row.setAttribute('aria-pressed', String(filters[filterKey] === g.value));
        row.title = g.label + '：共 ' + g.total + ' 件（在办 ' + g.active + ' / 已结 ' + g.closed + '），标的 ' + exactMoney(g.claim_fen) +
          (showFee ? '，应付律师费 ' + exactMoney(g.fee_fen) : '');
        const avatar = node('span', 'ov-avatar ov-avatar-' + accent, [...g.label][0] || '未');
        const info = node('div', 'ov-roster-info');
        info.append(node('b', 'ov-roster-name', g.label));
        const sub = node('div', 'ov-roster-sub');
        const parts = ['在办 ' + g.active, '已结 ' + g.closed];
        if (showFee && BigInt(g.fee_fen) > 0n) parts.push('律师费 ' + compactMoney(g.fee_fen));
        sub.textContent = parts.join(' · ');
        info.append(sub);
        const right = node('div', 'ov-roster-right');
        right.append(
          node('strong', '', g.total + ' 件'),
          node('small', '', BigInt(g.claim_fen) > 0n ? '标的 ' + compactMoney(g.claim_fen) : '未填标的'),
        );
        row.append(avatar, info, right);
        wrap.append(row);
      }
    }
    box.append(wrap);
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
    const ledgerHead = node('div', 'ov-panel-head');
    ledgerHead.append(node('h2', '', '案件台账 · ' + rows.length + ' 件'), node('small', '', '轻触卡片查看详情'));
    ledger.replaceChildren(ledgerHead, sortBar, list);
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
    const ledgerHead = node('div', 'ov-panel-head');
    ledgerHead.append(
      node('h2', '', '案件台账 · ' + rows.length + ' 件'),
      node('small', '', live ? '点击任意案件行进入详情页' : '点击任意案件行查看详情与办案时间线'),
    );
    ledger.replaceChildren(ledgerHead, wrap);
    if (!rows.length) ledger.append(node('p', 'ov-empty', '没有符合条件的案件，请调整筛选条件。'));
  }

  function miniRing(percent, color) {
    const chart = svg('svg', { viewBox: '0 0 44 44', class: 'ov-mini-ring', 'aria-hidden': true });
    const track = { cx: 22, cy: 22, r: 17, fill: 'none', 'stroke-width': 4.5 };
    chart.append(svg('circle', { ...track, stroke: 'rgba(255,255,255,.18)' }));
    if (percent != null && percent > 0) {
      chart.append(svg('circle', {
        ...track, pathLength: 100, stroke: color, 'stroke-linecap': 'round',
        'stroke-dasharray': Math.min(100, percent) + ' 100',
        transform: 'rotate(-90 22 22)',
      }));
    }
    chart.append(svg('text', {
      x: 22, y: 25.5, 'text-anchor': 'middle', fill: '#fff', 'font-size': 10.5, 'font-weight': 700,
    }, percent == null ? '—' : Math.round(percent) + '%'));
    return chart;
  }

  function renderExecutiveDeck(s) {
    const feePaidPct = ratioPct(s.lawyer_fee_paid_fen, s.lawyer_fee_payable_fen);
    const expPaidPct = ratioPct(s.expense_paid_fen, s.expense_total_fen);
    const settledRatio = ratioPct(s.total_settled_fen, s.total_award_fen);
    const exposureRatio = ratioPct(s.total_exposure_fen, s.total_claim_fen);
    const totalCostFen = String(BigInt(s.lawyer_fee_payable_fen) + BigInt(s.expense_total_fen));
    const totalCostPaidFen = String(BigInt(s.lawyer_fee_paid_fen) + BigInt(s.expense_paid_fen));
    const totalCostPct = ratioPct(totalCostPaidFen, totalCostFen);
    const compRate = s.deadline_compliance_rate;
    const compColor = compRate == null ? '#8ec5ba' : compRate >= 90 ? '#5ce0b2' : compRate >= 70 ? '#f6bd60' : '#ff7b7b';

    // 板块 1：高管主视觉卡（深青墨底 — 案件总盘、风险态势、期限达标仪表）
    const hero = node('section', 'ov-deck-hero');
    const heroHead = node('div', 'ov-deck-kicker');
    heroHead.append(node('span', '', '案件总盘与履约态势'), node('span', 'ov-deck-tag', '在办占比 ' + pct(s.active_cases, s.total_cases) + '%'));
    const heroMain = node('div', 'ov-hero-main');
    const heroNum = node('div', 'ov-hero-num');
    heroNum.append(node('strong', '', String(s.total_cases)), node('span', '', '件'));
    const heroBreakdown = node('div', 'ov-hero-pills');
    heroBreakdown.append(
      node('span', '', '在办 ' + s.active_cases),
      node('span', '', '已结 ' + s.closed_cases),
      node('span', '', '搁置 ' + s.shelved_cases),
    );
    heroMain.append(heroNum, heroBreakdown);

    const statusBar = node('div', 'ov-hero-bar');
    for (const [cnt, cls] of [[s.active_cases, 'is-active'], [s.closed_cases, 'is-closed'], [s.shelved_cases, 'is-shelved']]) {
      if (!cnt) continue;
      const seg = node('i', cls);
      seg.style.flex = String(cnt);
      statusBar.append(seg);
    }

    const heroFoot = node('div', 'ov-hero-foot');
    const riskCell = node('div', 'ov-hero-cell');
    riskCell.append(
      node('small', '', '重大风险案件'),
      node('div', 'ov-hero-stat' + (s.major_risk_cases ? ' is-alert' : ''), s.major_risk_cases + ' 件'),
      node('small', '', '重要 ' + s.important_risk_cases + ' · 一般 ' + (s.total_cases - s.major_risk_cases - s.important_risk_cases)),
    );
    const compCell = node('div', 'ov-hero-cell ov-hero-comp');
    const compText = node('div', '');
    compText.append(
      node('small', '', '期限达标率'),
      node('div', 'ov-hero-stat', compRate == null ? '—' : compRate + '%'),
      node('small', '', '按期 ' + s.deadlines_on_time + ' · 超期 ' + s.deadlines_overdue),
    );
    compCell.append(compText, miniRing(compRate, compColor));
    heroFoot.append(riskCell, compCell);
    hero.append(heroHead, heroMain, statusBar, heroFoot);

    // 板块 2：财务报表式「标的与风控资金」矩阵
    const fin = node('section', 'ov-deck-fin');
    const finHead = node('div', 'ov-deck-head');
    finHead.append(node('span', 'ov-deck-title', '诉讼标的与风控资金'), node('small', '', '悬停金额可看精确至分'));
    const finPrimary = node('div', 'ov-fin-primary');
    const claimBox = node('div', '');
    const claimVal = node('strong', 'ov-fin-hero-val', compactMoney(s.total_claim_fen));
    claimVal.title = '总标的精确金额：' + exactMoney(s.total_claim_fen);
    claimBox.append(node('small', '', '累计诉讼标的额'), claimVal);
    const activePill = node('div', 'ov-fin-active');
    const activeVal = node('b', '', compactMoney(s.active_claim_fen));
    activeVal.title = '在办标的精确金额：' + exactMoney(s.active_claim_fen);
    activePill.append(node('small', '', '其中在办标的'), activeVal);
    finPrimary.append(claimBox, activePill);

    const finGrid = node('div', 'ov-fin-grid');
    const addFinCol = (label, fen, sub, cls = '') => {
      const col = node('div', 'ov-fin-col' + (cls ? ' ' + cls : ''));
      const val = node('b', '', compactMoney(fen));
      val.title = label + '精确金额：' + exactMoney(fen);
      col.append(node('small', '', label), val, node('span', '', sub));
      finGrid.append(col);
    };
    addFinCol('风险敞口', s.total_exposure_fen, exposureRatio != null ? '占总标的 ' + exposureRatio + '%' : '暂无敞口',
      BigInt(s.total_exposure_fen) > 0n ? 'is-amber' : '');
    addFinCol('裁判 / 调解额', s.total_award_fen, '涉及已结 ' + s.closed_cases + ' 件', 'is-blue');
    addFinCol('已回款 / 赔付', s.total_settled_fen, settledRatio != null ? '回款率 ' + settledRatio + '%' : '按登记合计', 'is-teal');
    fin.append(finHead, finPrimary, finGrid);

    // 板块 3：办案成本执行表（律师费 + 案件费用）
    const cost = node('section', 'ov-deck-cost');
    const costHead = node('div', 'ov-deck-head');
    const costTotal = node('b', 'ov-cost-total', compactMoney(totalCostFen));
    costTotal.title = '总办案成本：' + exactMoney(totalCostFen) + '（已付 ' + exactMoney(totalCostPaidFen) + '）';
    costHead.append(node('span', 'ov-deck-title', '办案成本与付款执行'), costTotal);

    const costList = node('div', 'ov-cost-list');
    const addCostRow = (label, totalFen, paidFen, unpaidFen, pctVal, barCls) => {
      const row = node('div', 'ov-cost-row');
      const top = node('div', 'ov-cost-top');
      const amt = node('b', '', compactMoney(totalFen));
      amt.title = label + '：' + exactMoney(totalFen) + '（已付 ' + exactMoney(paidFen) + ' / 未付 ' + exactMoney(unpaidFen) + '）';
      top.append(node('span', '', label), node('span', 'ov-cost-right', null));
      top.lastChild.append(amt, node('em', '', pctVal == null ? '—' : '已付 ' + Math.round(pctVal) + '%'));
      const meter = node('div', 'ov-meter');
      const fill = node('i', 'ov-meter-fill ' + barCls);
      fill.style.width = (pctVal == null ? 0 : Math.max(0, Math.min(100, pctVal))) + '%';
      meter.append(fill);
      const foot = node('div', 'ov-cost-foot');
      foot.append(node('small', '', '已付 ' + compactMoney(paidFen)), node('small', '', '未付 ' + compactMoney(unpaidFen)));
      row.append(top, meter, foot);
      costList.append(row);
    };
    addCostRow('应付律师费', s.lawyer_fee_payable_fen, s.lawyer_fee_paid_fen, s.lawyer_fee_unpaid_fen, feePaidPct, 'ov-tone-teal');
    addCostRow('案件费用', s.expense_total_fen, s.expense_paid_fen, s.expense_unpaid_fen, expPaidPct, 'ov-tone-blue');
    const costSummary = node('div', 'ov-cost-summary');
    costSummary.textContent = totalCostPct != null
      ? '综合付款进度 ' + totalCostPct + '% · 累计已付 ' + compactMoney(totalCostPaidFen)
      : '尚未登记办案费用';
    cost.append(costHead, costList, costSummary);

    cards.replaceChildren(hero, fin, cost);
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

    renderExecutiveDeck(s);

    renderBrief(rows, s);

    charts.replaceChildren();
    bars('分子公司 · 案件数与标的额', g.by_subsidiary, 'subsidiary', { amounts: true, totalCases: s.total_cases });
    const rings = makePanel(charts, '案件状态与风险等级', [['点击扇区或图例筛选', '']], 'ov-rings-panel');
    const ringsBody = node('div', 'ov-rings');
    ring(ringsBody, '案件状态', g.by_status, 'status', ['var(--ov-teal)', 'var(--ov-amber)', 'var(--ov-blue)']);
    ring(ringsBody, '风险等级', g.by_risk, 'risk_level', ['var(--ov-red)', 'var(--ov-amber)', 'var(--ov-teal)']);
    rings.append(ringsBody);
    trend(g.monthly_trend, year);

    digest.replaceChildren();
    renderStructureCard(g, s.total_cases);
    renderRosterCard('企业法务分工', g.by_inhouse_lead, 'inhouse_lead', { accent: 'teal' });
    renderRosterCard('代理律所合作', g.by_law_firm, 'law_firm', { showFee: true, accent: 'indigo' });

    table(rows);
  }
  applyLayout();
  draw();
}
