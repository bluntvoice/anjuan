// SPDX-License-Identifier: AGPL-3.0-only
// Copyright © 2026 缪奇川
// 改编自 MiaoQichuan/new-litigation-visualization v3.1.0 案件看板，2026-12-26 修改。

import { el } from './api.js';

// 离线版内联本函数与 el。所有写操作都由在线页面显式注入。
export function renderBoard(data, actions = {}, ui = {}) {
  const root = document.getElementById('case-board');
  const events = data.events || [];
  const deadlines = data.deadlines || [];
  ui.showEvents ??= true;
  ui.showDeadlines ??= true;
  const materials = new Map(data.materials.map(m => [m.id, m]));
  const facts = new Map(data.facts.map(f => [f.id, f]));
  const button = (label, onclick, cls = 'btn small') => el('button', { type: 'button', class: cls, onclick }, label);
  const tag = (text, severity = '') => el('span', { class: 'cb-tag ' + severity }, text);
  const row = (...items) => el('div', { class: 'cb-row' }, ...items);
  const meta = text => el('span', { class: 'cb-meta' }, text);
  const money = fen => fen == null ? '' : '¥' + (BigInt(fen) / 100n).toLocaleString('zh-CN') + '.' + String(BigInt(fen) % 100n).padStart(2, '0');
  const date = (p, lo, hi) => {
    if (!lo || p === 'none') return '无日期';
    if (p === 'month') return lo.slice(0, 7);
    return (['approx', 'arange'].includes(p) ? '约 ' : '') + lo + (hi && hi !== lo ? ' 至 ' + hi : '');
  };
  function when(f) {
    const d = f.state.displayDate;
    if (f.state.dateConflict) return '日期记载不一';
    if (d) return date(d.p, d.lo, d.hi);
    return f.occurred_on || (f.state.wasConflict ? '待定' : '无日期');
  }
  const codes = f => [...new Set(f.sources.map(s => materials.get(s.material_id).code))].join('、') || '缺少结构化来源';
  function badges(f) {
    const items = [];
    if (f.decision.is_key) items.push(tag('关键', 'ok'));
    if (f.fact_state !== 'occ') items.push(tag(f.fact_state === 'agr' ? '约定' : '推定'));
    if (f.state.dateConflict) items.push(tag('日期冲突', 'risk'));
    if (f.state.amountConflict) items.push(tag('金额冲突', 'risk'));
    if (f.state.stmtOnly) items.push(tag('仅陈述', 'warn'));
    if (f.state.omissionReview) items.push(tag('删减预警', 'warn'));
    if (f.state.adopted) items.push(tag('已采信', 'ok'));
    if (f.decision.conflict_resolution) items.push(tag(f.decision.conflict_resolution === 'split' ? '已拆分' : '计划差异'));
    if (f.decision.review_status === 'reviewed') items.push(tag('已核', 'ok'));
    return items;
  }

  const tools = row();
  if (actions.material) {
    tools.append(button('新增材料', () => actions.material()), button('新增事实', () => actions.fact(), 'btn primary small'));
    if (data.materials.length) tools.append(button('管理材料', () => { inspect(); highlight(); detail.focus(); }));
  }
  if (actions.exportUrl) {
    for (const [i, label] of ['脱敏版', '含原文'].entries()) {
      tools.append(el('a', { class: 'btn small', href: actions.exportUrl + i, download: '' }, '导出离线看板（' + label + '）'));
    }
  }
  tools.append(button('打印', () => window.print()));
  const heading = el('header', { class: 'cb-head' });
  if (actions.back) heading.append(el('a', { href: actions.back }, '← 返回案件详情'));
  heading.append(row(el('h1', {}, data.case.name), meta(data.case.case_no || '未登记案号')), tools);
  const stats = el('div', { class: 'cb-stats' });
  for (const [key, label] of [
    ['materials', '材料数'], ['facts', '事实数'], ['review', '待审项'], ['conflicts', '冲突项'], ['events', '程序事件'], ['deadlines', 'DDL'],
  ]) {
    stats.append(el('div', {}, meta(label), el('b', { class: key }, data.summary[key] ?? data[key]?.length ?? 0)));
  }
  const tabs = el('div', { class: 'cb-row cb-tabs', role: 'group', 'aria-label': '看板视图' });
  const filters = row();
  const content = el('section', { class: 'cb-content' });
  const detail = el('aside', { class: 'cb-detail', 'aria-label': '看板详情', tabindex: '-1' });
  root.replaceChildren(heading, stats, tabs, filters, el('div', { class: 'cb-body' }, content, detail));

  function inspect(f, focusSource) {
    ui.selected = f?.id;
    detail.replaceChildren();
    if (!f) {
      detail.append(el('h2', {}, '案件材料'), meta('选择一条事实查看引语与出处。'));
      for (const m of data.materials) {
        const item = row(tag(m.code), m.name);
        if (actions.material) item.append(button('编辑材料', () => actions.material(m)));
        detail.append(item);
      }
      return;
    }
    detail.append(row(el('h2', {}, '来源与裁决'), meta(f.sources.length + ' 条记载')), el('strong', {}, f.content), row(...badges(f)));
    if (f.reasons.length) detail.append(el('p', { class: 'cb-warning' }, f.reasons.join(' · ')));
    if (f.source) detail.append(meta('原登记来源：' + f.source));
    if (actions.source) {
      const decide = input => actions.decide(f, input);
      const buttons = row(button('新增来源', () => actions.source(f)),
        button(f.decision.review_status === 'reviewed' ? '退回待审' : '标为已核',
          () => decide({ review_status: f.decision.review_status === 'reviewed' ? 'todo' : 'reviewed' })),
        button(f.decision.is_key ? '取消关键' : '标为关键', () => decide({ is_key: !f.decision.is_key })));
      if (f.state.adopted) buttons.append(button('撤回采信', () => decide({ adopted_source_id: null, review_status: 'todo' })));
      if (f.state.wasConflict || f.decision.conflict_resolution) {
        buttons.append(button(f.decision.conflict_resolution ? '撤回差异处理' : '记为计划差异',
          () => decide({ conflict_resolution: f.decision.conflict_resolution ? '' : 'planned', adopted_source_id: null })));
      }
      detail.append(buttons);
    }
    for (const s of f.sources) {
      const m = materials.get(s.material_id);
      const article = el('article', { class: 'cb-source' },
        row(tag(m.code), el('strong', {}, m.name), meta('第 ' + s.line_no + ' 行')),
        meta([s.location, date(s.date_precision, s.date_start, s.date_end), money(s.amount_fen)].filter(Boolean).join(' · ')),
        el('blockquote', {}, s.quote));
      for (const quote of s.extra_quotes || []) article.append(el('blockquote', {}, quote));
      if (s.provenance_level === 'review') article.append(el('p', { class: 'cb-warning' }, s.omission_flags?.join('；') || '请复核删减及标题'));
      if (s.is_suspicious) article.append(tag('来源存疑', 'warn'));
      const buttons = row();
      if (f.decision.adopted_source_id === s.id) buttons.append(tag('已采信', 'ok'));
      else if (actions.decide) buttons.append(button('采信此来源', () => actions.decide(f, { adopted_source_id: s.id, conflict_resolution: '' })));
      if (actions.source) buttons.append(button('编辑来源', () => actions.source(f, s)));
      article.append(buttons);
      if (m.lines) {
        const line = s.line_no - 1;
        const original = el('details', { class: 'cb-original' }, el('summary', {}, '定位原文 · 第 ' + s.line_no + ' 行'));
        const block = el('div', {});
        original.append(block);
        original.addEventListener('toggle', () => {
          if (!original.open) return;
          if (!block.childElementCount) {
            m.lines.forEach((text, i) => block.append(el(i === line ? 'mark' : 'div', {}, (i + 1) + '  ' + text)));
          }
          const target = block.children[line];
          if (target) block.scrollTop = target.offsetTop - block.clientHeight / 3;
        });
        article.append(original);
        if (focusSource === s.id || (focusSource === true && s === f.sources[0])) original.open = true;
      }
      detail.append(article);
    }
    detail.scrollTop = 0;
  }

  function select(f, sourceId = true) {
    inspect(f, sourceId);
    highlight(true);
  }
  function highlight(scroll = false) {
    for (const node of content.querySelectorAll('.cb-card')) {
      node.classList.toggle('chosen', (node.dataset.fact ?? node.dataset.record) === String(ui.selected));
    }
    if (scroll && matchMedia('(max-width: 900px)').matches) detail.scrollIntoView({ block: 'start' });
  }
  function card(f, review = false, materialId) {
    const source = f.sources.find(s => s.material_id === materialId);
    const node = button('', () => select(f, source?.id ?? true), 'cb-card');
    node.dataset.fact = String(f.id);
    node.append(row(el('time', {}, when(f)), money(f.state.displayAmountFen)), el('strong', {}, f.content),
      row(...badges(f)), meta(codes(f)));
    if (review) node.append(el('span', { class: 'cb-warning' }, f.reasons.join(' · ')));
    return node;
  }
  function matrix(rows) {
    const table = el('table', {}, el('thead', {}, el('tr', {}, el('th', {}, '事实 / 出处'),
      data.materials.map(m => el('th', {}, m.code + ' ' + m.name)))));
    const body = el('tbody');
    for (const f of rows) {
      const tr = el('tr', {}, el('th', {}, button(f.content, () => select(f), 'cb-cell')));
      for (const m of data.materials) {
        const cell = el('td');
        for (const s of f.sources.filter(s => s.material_id === m.id)) {
          const b = button('', () => select(f, s.id), 'cb-cell');
          b.append(el('span', { class: f.state.dateConflict && s.date_start ? 'cb-warning' : '' }, date(s.date_precision, s.date_start, s.date_end)),
            el('span', { class: f.state.amountConflict ? 'cb-warning' : '' }, money(s.amount_fen)));
          cell.append(b);
        }
        if (!cell.childElementCount) cell.textContent = '—';
        tr.append(cell);
      }
      body.append(tr);
    }
    table.append(body);
    content.append(el('div', { class: 'cb-matrix' }, table));
  }
  // 事实沿用数值 ID，程序事件和 DDL 用带前缀的键，避免不同表的同号记录同时选中。
  const eventDate = e => [e.occurred_on, e.occurred_time].filter(Boolean).join(' ');
  const severity = d => ({ critical: '紧急', high: '重要', normal: '一般' }[d.severity] || d.severity);
  const status = d => ({ done: '已完成', waived: '已放弃', missed: '已错过', pending: '待办' }[d.status] || d.status);
  function inspectRecord(kind, item) {
    const event = kind === 'event';
    ui.selected = kind + ':' + item.id;
    const fields = event ? [
      ['事件编号', item.id], ['类型', item.type_label + '（' + item.type + '）'], ['发生时间', eventDate(item)],
      ['地点', item.location], ['送达方式', item.service_method], ['文书', item.instrument], ['备注', item.note],
    ] : [
      ['DDL 编号', item.id], ['名称', item.name], ['截止日', item.due_on], ['状态', status(item)],
      ['级别', severity(item)], ['参考期限', item.advisory ? '是' : '否'], ['顺延前日期', item.rolled_from],
      ['依据', item.basis],
    ];
    if (item.trigger_event_id) {
      const trigger = events.find(e => e.id === item.trigger_event_id);
      fields.push(['触发事件', '#' + item.trigger_event_id + (trigger ? ' · ' + trigger.type_label + ' ' + eventDate(trigger) : '')]);
    }
    const list = el('dl', { class: 'cb-fields' });
    for (const [label, value] of fields) list.append(el('dt', {}, label), el('dd', {}, value || '—'));
    detail.replaceChildren(el('h2', {}, event ? '程序事件详情' : 'DDL 详情'), list);
    if (actions.back) detail.append(el('a', { href: actions.back + (event ? '#case-trace' : '#case-actions') },
      event ? '返回案件时间线' : '返回期限与待办'));
    detail.scrollTop = 0;
  }
  function recordCard(kind, item) {
    const node = button('', () => { inspectRecord(kind, item); highlight(true); }, 'cb-card');
    node.dataset.record = kind + ':' + item.id;
    if (kind === 'event') {
      node.append(el('time', {}, eventDate(item)), el('strong', {}, item.type_label),
        row(...[item.location, item.instrument].filter(Boolean).map(value => tag(value))));
      if (item.note) node.append(meta(item.note));
    } else {
      const level = item.advisory ? '参考' : severity(item);
      node.append(el('time', {}, item.due_on), el('strong', {}, item.name),
        row(tag(level, level === '紧急' ? 'risk' : level === '重要' ? 'warn' : ''),
          tag(status(item), item.status === 'done' ? 'ok' : item.status === 'missed' ? 'risk' : '')));
      if (item.basis) node.append(meta(item.basis));
    }
    return node;
  }
  function timeline(rows) {
    const lanes = new Map();
    for (const f of rows) {
      const keys = ui.byMaterial ? new Set(f.sources.length ? f.sources.map(s => s.material_id) : [0]) : [f.fact_type];
      for (const key of keys) {
        if (!lanes.has(key)) lanes.set(key, []);
        lanes.get(key).push(f);
      }
    }
    for (const [key, list] of lanes) {
      const m = materials.get(key);
      const label = ui.byMaterial ? (m ? m.code + ' ' + m.name : '未关联材料') : (key === 'other' ? '其他' : key);
      content.append(el('h2', {}, label, ' · ', list.length), el('div', { class: 'cb-lane' }, list.map(f => card(f, false, key))));
    }
    const visibleEvents = ui.showEvents ? events.filter(e => !ui.query ||
      [e.type_label, e.occurred_on, e.location, e.instrument, e.note, e.service_method].join(' ').includes(ui.query)) : [];
    const visibleDeadlines = ui.showDeadlines ? deadlines.filter(d => !ui.query ||
      [d.name, d.due_on, d.basis].join(' ').includes(ui.query)) : [];
    let selected;
    for (const [kind, label, items] of [['event', '程序事件', visibleEvents], ['ddl', 'DDL', visibleDeadlines]]) {
      if (!items.length) continue;
      content.append(el('h2', {}, label + ' · ' + items.length),
        el('div', { class: 'cb-lane cb-lane-' + kind }, items.map(item => recordCard(kind, item))));
      const chosen = items.find(item => ui.selected === kind + ':' + item.id);
      if (chosen) selected = [kind, chosen];
      else if (!rows.length && !selected) selected = [kind, items[0]];
    }
    if (!rows.length && !visibleEvents.length && !visibleDeadlines.length) {
      content.append(el('p', { class: 'cb-empty' }, data.facts.length || events.length || deadlines.length
        ? '没有符合当前条件的记录' : '尚无事实、程序事件或 DDL'));
    }
    return selected;
  }
  function narrative(rows) {
    const visible = new Set(rows.map(f => f.id));
    for (const thread of data.threads) {
      const ids = thread.fact_ids.filter(id => visible.has(id));
      if (!ids.length) continue;
      content.append(el('h2', {}, thread.title));
      for (const id of ids) {
        const f = facts.get(id);
        const prefix = f.state.stmtOnly ? '据' + codes(f) + '陈述，' : '';
        const sentence = when(f) + '，' + prefix + f.content + '〔' + codes(f) + '〕';
        content.append(button(sentence, () => select(f), 'cb-sentence'));
      }
    }
  }
  function paint() {
    const rows = data.facts.filter(f =>
      (!ui.conflicts || f.state.anyConflict) &&
      (!(ui.pending || ui.view === 3) || f.reasons.length) &&
      (!ui.key || f.decision.is_key) &&
      (!ui.query || [f.content, f.thread_title, codes(f), ...f.sources.map(s => s.quote)].join(' ').includes(ui.query)));
    content.replaceChildren();
    let record;
    if (ui.view === 0) record = timeline(rows);
    else if (!rows.length) content.append(el('p', { class: 'cb-empty' }, data.facts.length ? '没有符合当前条件的事实' : '尚无事实记录'));
    else if (ui.view === 1) matrix(rows);
    else if (ui.view === 2 && ui.narrative) narrative(rows);
    else content.append(el('div', { class: 'cb-list' }, rows.map(f => card(f, ui.view === 3))));
    if (record) inspectRecord(...record);
    else inspect(rows.find(f => f.id === ui.selected) || rows[0]);
    highlight();
  }
  function switchView(index) {
    ui.view = index;
    tabs.replaceChildren();
    filters.replaceChildren();
    ['时间线', '对照矩阵', '事实列表与经过', '待审与裁决'].forEach((label, i) => {
      const tab = button(label, () => switchView(i), 'cb-tab');
      tab.setAttribute('aria-pressed', String(i === index));
      tabs.append(tab);
    });
    const toggle = (key, label) => {
      const input = el('input', { type: 'checkbox', onchange: () => { ui[key] = input.checked; paint(); } });
      input.checked = !!ui[key];
      filters.append(el('label', {}, input, label));
    };
    const placeholder = index === 0 ? '查找事实、程序事件或 DDL' : '查找事实、引语或出处编号';
    const search = el('input', { type: 'search', placeholder, 'aria-label': placeholder,
      value: ui.query || '', oninput: () => { ui.query = search.value.trim(); paint(); } });
    filters.append(search);
    if (index === 0) {
      toggle('byMaterial', '按材料分道');
      toggle('showEvents', '叠加程序事件');
      toggle('showDeadlines', '叠加 DDL');
    }
    if (index === 2) toggle('narrative', '线索分段叙述');
    toggle('conflicts', '仅看冲突');
    if (index !== 3) toggle('pending', '仅待审');
    toggle('key', '仅关键');
    paint();
  }
  switchView(ui.view || 0);
}
