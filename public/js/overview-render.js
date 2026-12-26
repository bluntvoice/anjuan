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
  let filters = {}, order = 'next_due', direction = 1;
  const controls = new Map();
  const toolbar = node('header', 'ov-row');
  const title = node('div', 'ov-title');
  title.append(node('h1', '', '统计总览'), node('small', '', [data.scope_label, data.today,
    live ? '实时台账' : '离线快照', '金额单位 · 元'].join('　/　')));
  toolbar.append(title);
  if (live) {
    toolbar.append(button('导出交互式离线网页 (HTML)', () => live.download('html', filters), 'ov-primary'),
      button('导出 Excel 台账 (CSV)', () => live.download('csv', filters)));
  }
  toolbar.append(button('打印 / 另存 PDF', () => window.print()));
  const bar = node('div', 'ov-row ov-filters');
  const search = node('input');
  search.type = 'search';
  search.placeholder = '案件、案号、当事人、审批号…';
  search.setAttribute('aria-label', '关键词');
  search.oninput = () => change('q', search.value || undefined);
  bar.append(search);
  for (const [key, label] of Object.entries(dimensions)) {
    const select = node('select');
    select.setAttribute('aria-label', label);
    const values = [...new Set(key === 'year' ? data.cases.flatMap(years) : data.cases.map(c => c[key]))];
    values.sort((a, b) => a.localeCompare(b, 'zh'));
    select.append(node('option', '', label + ' · 全部'));
    for (const v of values) select.append(node('option', '', display(key, v) || '未填写'));
    select.onchange = () => change(key, values[select.selectedIndex - 1]);
    controls.set(key, { select, values });
    bar.append(select);
  }
  bar.append(button('重置筛选', () => { filters = {}; search.value = ''; draw(); }));
  const pills = node('div', 'ov-row ov-pills');
  const cards = node('div', 'ov-cards');
  const charts = node('div', 'ov-charts');
  const ledger = node('section', 'ov-ledger');
  root.append(toolbar);
  const labelFor = (key, v) => (dimensions[key] || '关键词') + ' · ' + (display(key, v) || '未填写');
  if (!live && Object.keys(data.filters).length) root.append(node('p', '', '导出范围　' +
    Object.entries(data.filters).map(([k, v]) => labelFor(k, v)).join(' / ')));
  root.append(bar, pills, cards, node('p', 'ov-caption',
    '期限达标率按已完成、已错过及逾期未完成的约束性期限计算，排除放弃项。未填收案日按建档日统计。律师费仅含已登记应付条款。'),
  charts, ledger);
  function change(key, value) {
    if (value === undefined) delete filters[key];
    else filters[key] = value;
    if (key === 'q' && value === undefined) search.value = '';
    draw();
  }
  const toggle = (key, value) => change(key, filters[key] === value ? undefined : value);
  function panel(name) {
    const box = node('section');
    box.append(node('h2', '', name));
    charts.append(box);
    return box;
  }
  function bars(name, list, key, amounts = false) {
    const box = panel(name);
    const wrap = node('div', 'ov-bars');
    const max = Math.max(1, ...list.map(g => g.total));
    const peak = Math.max(1, ...list.map(g => Number(g.claim_fen)));
    for (const g of list) {
      const row = button('', () => toggle(key, g.value), 'ov-bar');
      row.setAttribute('aria-pressed', String(filters[key] === g.value));
      const chart = svg('svg', { viewBox: '0 0 200 20', preserveAspectRatio: 'none', 'aria-hidden': true });
      chart.append(svg('rect', { x: 0, y: 3, width: 200 * g.total / max, height: amounts ? 6 : 14, rx: 2, fill: 'var(--ov-teal)' }));
      if (amounts) chart.append(svg('rect', { x: 0, y: 12, width: 200 * Number(g.claim_fen) / peak, height: 5, rx: 2, fill: 'var(--ov-blue)' }));
      row.append(node('span', '', g.label), chart, node('b', '', g.total + ' 件' + (amounts ? ' / ¥' + model.yuan(g.claim_fen) : '')));
      wrap.append(row);
    }
    if (!list.length) wrap.append(node('small', '', '暂无匹配案件'));
    box.append(wrap);
  }
  function ring(box, name, list, key, colors) {
    const group = node('div', 'ov-ring');
    const chart = svg('svg', { viewBox: '0 0 120 120', 'aria-label': name });
    const total = list.reduce((n, g) => n + g.count, 0);
    const track = { cx: 60, cy: 60, r: 47, fill: 'none', 'stroke-width': 15 };
    chart.append(svg('circle', { ...track, stroke: 'var(--rule)' }),
      svg('text', { x: 60, y: 57, 'text-anchor': 'middle', fill: 'currentColor', 'font-size': 19 }, total),
      svg('text', { x: 60, y: 76, 'text-anchor': 'middle', fill: 'currentColor', 'font-size': 11 }, name));
    group.append(chart);
    let offset = 0;
    list.forEach((g, i) => {
      const select = () => toggle(key, g.key);
      if (g.count) {
        const share = 100 * g.count / total;
        const arc = svg('circle', { ...track, pathLength: 100, stroke: colors[i], 'stroke-dasharray': share + ' 100',
          'stroke-dashoffset': -offset, transform: 'rotate(-90 60 60)', cursor: 'pointer' });
        arc.append(svg('title', {}, g.label + ' ' + g.count + ' 件'));
        arc.addEventListener('click', select);
        chart.append(arc);
        offset += share;
      }
      const legend = button(g.label + '　' + g.count, select);
      legend.style.borderLeft = '5px solid ' + colors[i];
      legend.setAttribute('aria-pressed', String(filters[key] === g.key));
      group.append(legend);
    });
    box.append(group);
  }
  function trend(list, year) {
    const box = panel(year + ' 年　新收与结案');
    const chart = svg('svg', { viewBox: '0 0 480 184', class: 'ov-trend' });
    const peak = Math.max(1, ...list.flatMap(g => [g.opened, g.closed]));
    list.forEach((g, i) => {
      const x = 20 + 40 * i;
      chart.append(svg('text', { x, y: 178, 'text-anchor': 'middle', fill: 'currentColor' }, i + 1 + '月'));
      for (const [key, dx, color] of [['opened', -14, 'var(--ov-teal)'], ['closed', 1, 'var(--ov-blue)']]) {
        const h = g[key] * 130 / peak;
        const rect = svg('rect', { x: x + dx, y: 154 - h, width: 13, height: h || 1, rx: 2, fill: color });
        rect.append(svg('title', {}, g.month + (dx < 0 ? ' 新收 ' : ' 结案 ') + g[key]));
        chart.append(rect);
        if (h) chart.append(svg('text', { x: x + dx + 6, y: 149 - h, 'text-anchor': 'middle', fill: 'currentColor' }, g[key]));
      }
    });
    box.append(chart, node('small', '', '绿色 · 新收　　蓝色 · 结案'));
  }
  function detail(c) {
    const dialog = node('dialog', 'ov-detail');
    const close = button('关闭', () => dialog.close());
    const header = node('header', 'ov-row');
    header.append(node('h2', 'ov-title', c.name), close);
    const grid = node('dl');
    for (const [key, label] of Object.entries(columns)) {
      if (key !== 'name') grid.append(node('dt', '', label), node('dd', '', display(key, c[key]) || '—'));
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
  function table(rows) {
    const keys = ['name', 'case_no', 'risk_level', 'status', 'next_due', 'claim_amount_fen', 'exposure_amount_fen',
      'subsidiary', 'department', 'case_type', 'stage', 'inhouse_lead', 'law_firm', 'accepted_at', 'closed_on',
      'award_amount_fen', 'settled_amount_fen', 'lawyer_fee_payable_fen', 'expense_total_fen'];
    const wrap = node('div', 'ov-scroll');
    const table = node('table'), head = node('thead'), tr = node('tr'), body = node('tbody');
    for (const key of keys) {
      const th = node('th');
      th.append(button(columns[key] + (order === key ? direction === 1 ? ' ▲' : ' ▼' : ''), () => {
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
    rows.sort((a, b) => {
      const x = a[order], y = b[order];
      const blank = v => v === null || v === '';
      if (blank(x) || blank(y)) return Number(blank(x)) - Number(blank(y));
      const cmp = order.endsWith('_fen') ? Number(BigInt(x) - BigInt(y))
        : display(order, x).localeCompare(display(order, y), 'zh', { numeric: true });
      return cmp * direction;
    });
    for (const c of rows) {
      const row = node('tr');
      row.tabIndex = 0;
      row.onclick = () => live ? live.open(c.id) : detail(c);
      row.onkeydown = e => { if (e.key === 'Enter') row.click(); };
      for (const key of keys) {
        const warn = key === 'risk_level' && c[key] === 'major' || key === 'next_due' && c[key] && c[key] < data.today;
        row.append(node('td', warn ? 'ov-warn' : '', display(key, c[key]) || '—'));
      }
      body.append(row);
    }
    table.append(head, body);
    wrap.append(table);
    ledger.replaceChildren(node('h2', '', '案件台账　' + rows.length + ' 件'), wrap);
    if (!rows.length) ledger.append(node('p', '', '没有符合条件的案件，请调整筛选条件。'));
  }
  function draw() {
    for (const [key, { select, values }] of controls) select.selectedIndex = values.indexOf(filters[key]) + 1;
    pills.replaceChildren(...Object.entries(filters).map(([key, value]) =>
      button(labelFor(key, value) + ' ×', () => change(key, undefined))));
    const rows = data.cases.filter(c => matches(c, filters));
    const year = filters.year || data.year;
    const { summary: s, charts: g } = aggregate(rows, year);
    cards.replaceChildren();
    const money = v => '¥' + model.yuan(v);
    for (const [label, value, caption] of [
      ['案件总数', s.total_cases, '在办 ' + s.active_cases + '　搁置 ' + s.shelved_cases + '　已结 ' + s.closed_cases],
      ['重大风险', s.major_risk_cases, '重要 ' + s.important_risk_cases + ' 件'],
      ['诉讼标的额', money(s.total_claim_fen), '在办 ' + money(s.active_claim_fen)],
      ['风险敞口', money(s.total_exposure_fen), '裁判或调解 ' + money(s.total_award_fen)],
      ['已回款或赔付', money(s.total_settled_fen), '按登记金额合计'],
      ['应付律师费', money(s.lawyer_fee_payable_fen), '已付 ' + money(s.lawyer_fee_paid_fen) + '　未付 ' + money(s.lawyer_fee_unpaid_fen)],
      ['案件费用', money(s.expense_total_fen), '已付 ' + money(s.expense_paid_fen) + '　未付 ' + money(s.expense_unpaid_fen)],
      ['期限达标率', s.deadline_compliance_rate == null ? '—' : s.deadline_compliance_rate + '%',
        '按期 ' + s.deadlines_on_time + '　超期 ' + s.deadlines_overdue],
    ]) {
      const card = node('section');
      card.append(node('span', '', label), node('strong', label === '重大风险' && value ? 'ov-warn' : '', value), node('small', '', caption));
      cards.append(card);
    }
    charts.replaceChildren();
    bars('分子公司　案件数 / 标的额', g.by_subsidiary, 'subsidiary', true);
    charts.firstChild.append(node('small', '', '绿色 · 案件数　　蓝色 · 标的额　　各按本列最大值比较'));
    const rings = panel('案件状态与风险等级');
    rings.className = 'ov-rings';
    ring(rings, '案件状态', g.by_status, 'status', ['var(--ov-teal)', '#d69a3b', 'var(--ov-blue)']);
    ring(rings, '风险等级', g.by_risk, 'risk_level', ['#cf5051', '#d69a3b', 'var(--ov-teal)']);
    trend(g.monthly_trend, year);
    bars('所属部门', g.by_department, 'department');
    bars('案件类型', g.by_type, 'case_type');
    bars('企业法务工作量', g.by_inhouse_lead, 'inhouse_lead');
    bars('代理律所工作量', g.by_law_firm, 'law_firm');
    table(rows);
  }
  draw();
}
