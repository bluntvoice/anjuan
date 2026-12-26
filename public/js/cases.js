// 案件列表：分组案件卡网格 + 状态/关键词筛选 + 新建案件弹窗。
// DOM 契约（改这里必须对着 cases.html 改）：
//   静态 id —— #f-status #f-q #new-case #new-case-dialog #new-case-form #nc-procedure #nc-stage
//              #subtitle(.page-sub) #case-list
//   建案表单靠 name 属性经 FormData 序列化，name 一个都不能改/丢。
import { attributionFields, attributionLabels, fillOptions, lockScope, bindParentPicker, bindIntakeFolds, riskBadge } from './case-attribution.js';
import { api, el, fmtDaysLeft, todayStr } from './api.js';
import { mountNav, mayWriteCases } from './nav.js';
import { miniStepper } from './charts.js';
import { bindFold } from './fold.js';
import { mountCriminalFields } from './criminal-fields.js';

import { caseType, typeClass, typeOrder, procedureLabel, proceduresForCaseType } from './case-types.js';
import { CURRENCIES, currencyShortLabel, currencySymbol, DEFAULT_CURRENCY } from './currency.js';
const user = await mountNav();
const canWrite = mayWriteCases(user);
const options = await api('/case-options');
fillOptions(options.case_field_options);
let listRequest = 0;
const create = document.getElementById('new-case');
const filters = {
  risk_level: document.getElementById('f-risk_level'),
  ...Object.fromEntries(attributionFields.map(key => [key, document.getElementById('f-' + key)])),
  q: document.getElementById('f-q'),
  status: document.getElementById('f-status'),
  type: document.getElementById('f-type'),
  group: document.getElementById('f-group'),
};
const defaults = Object.fromEntries(Object.entries(filters).map(([name, field]) => [name, field.value]));
const sharedFilters = new URLSearchParams(location.search);
for (const [name, field] of Object.entries(filters)) {
  const value = sharedFilters.get(name);
  if (value !== null && (name === 'q' || attributionFields.includes(name) || [...field.options].some(option => option.value === value))) {
    field.value = value;
  }
}

function rememberFilters() {
  const params = new URLSearchParams();
  for (const [name, field] of Object.entries(filters)) {
    const value = name === 'q' || attributionFields.includes(name) ? field.value.trim() : field.value;
    if (value !== defaults[name]) params.set(name, value);
  }
  const query = params.toString();
  history.replaceState(null, '', '/cases.html' + (query ? '?' + query : ''));
}

if (canWrite) {
  const dialog = document.getElementById('new-case-dialog');
  const form = document.getElementById('new-case-form');
  bindParentPicker(form);
  bindIntakeFolds(form);
  lockScope(form, user);
  const procSel = document.getElementById('nc-procedure');
  const stageSel = document.getElementById('nc-stage');
  const typeSel = form.elements.case_type;
  const currencySel = form.elements.currency;
  const criminal = document.getElementById('nc-criminal-fields');
  const summary = document.getElementById('nc-defaults-summary');
  const errorMessage = document.getElementById('nc-error');
  function syncCurrencyTags() {
    if (!currencySel) return;
    const label = currencyShortLabel(currencySel.value || DEFAULT_CURRENCY);
    for (const tag of form.querySelectorAll('[data-case-currency-tag]')) tag.textContent = label;
  }
  if (currencySel) {
    currencySel.replaceChildren(...CURRENCIES.map(c => el('option', { value: c.code, title: c.optionLabel }, c.shortLabel)));
    currencySel.value = DEFAULT_CURRENCY;
    currencySel.addEventListener('change', syncCurrencyTags);
    syncCurrencyTags();
  }
  function syncSummary() {
    summary.textContent = '当前设置：' + [typeSel.value, procedureLabel(procSel.value), stageSel.value].filter(Boolean).join(' · ');
  }
  function syncProcedures() {
    const previous = procSel.value;
    const list = proceduresForCaseType(Object.keys(options.procedures), typeSel.value);
    procSel.replaceChildren(...list.map(p => el('option', { value: p }, procedureLabel(p))));
    const preferred = typeSel.value === '非诉' ? '非诉' : previous;
    procSel.value = list.includes(preferred) ? preferred : list[0] || '';
    if (procSel.value !== previous) procSel.dispatchEvent(new Event('change'));
    else syncSummary();
  }
  function syncStages() {
    const stages = options.procedures[procSel.value] || [];
    stageSel.replaceChildren(...stages.map(s => el('option', { value: s }, s)));
    stageSel.value = stages[0] || '';
    syncSummary();
  }
  stageSel.addEventListener('change', syncSummary);
  procSel.addEventListener('change', syncStages);
  typeSel.addEventListener('change', syncProcedures);
  syncProcedures();
  mountCriminalFields(criminal, options, procSel, stageSel);
  // 刑事快捷切换会在程序联动后再写入阶段。
  criminal.addEventListener('change', syncSummary);

  create.addEventListener('click', () => {
    if (dialog.showModal) dialog.showModal();
    else dialog.open = true;
    form.elements.name.focus();
  });
  function closeDialog() {
    if (dialog.close) dialog.close();
    else dialog.open = false;
  }
  document.getElementById('new-case-close').addEventListener('click', closeDialog);
  document.getElementById('new-case-cancel').addEventListener('click', closeDialog);
  dialog.addEventListener('click', event => {
    if (event.target === dialog) closeDialog();
  });
  form.addEventListener('input', () => { errorMessage.hidden = true; });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const button = event.submitter || form.querySelector('button[type="submit"]');
    errorMessage.hidden = true;
    const body = Object.fromEntries(new FormData(event.currentTarget));
    if (!body.folder_path?.trim()) delete body.folder_path;
    button.disabled = true;
    try {
      const created = await api('/cases', { body });
      fillOptions(options.case_field_options, created);
      location.href = '/case.html?id=' + created.id;
    } catch (error) {
      // 原生弹窗位于页面提示之上，在弹窗内显示错误并保留草稿。
      errorMessage.textContent = error.message || '创建案件失败，请重试';
      errorMessage.hidden = false;
    } finally {
      button.disabled = false;
    }
  });
  create.hidden = false;
}

// 搁置/已结的案子不追期限，底行改用静态状态签
const STATUS_PILL = { active: null, shelved: ['warn', '搁置'], closed: ['ok', '已结'] };

const daysUntil = (due) => Math.round((new Date(due) - new Date(todayStr())) / 86400000);

// 期限是本设计的母题：卡片底行让「剩 N 日」用 .days-left 领读——粗体 + 等宽/衬线数字 + 状态色，
// 而不是塞进一枚与「程序 · 阶段」等权的 chip 里。无在追期限 = 真实的健康警告（期限缺口），留琥珀签。
function deadlineEls(c) {
  if (!c.next_due) return [el('span', { class: 'pill warn' }, '无在追期限')];
  const d = daysUntil(c.next_due);
  const tone = d <= 3 ? 'crit' : d <= 7 ? 'warn' : '';
  return [
    el('span', { class: ('days-left ' + tone).trim() }, fmtDaysLeft(d)),
    el('span', { class: 'meta' }, `${c.next_due.slice(5)} 到期`),
  ];
}

function caseCard(c) {
  const sp = STATUS_PILL[c.status];
  const stale = c.status === 'active' && c.stage_days > 30;
  const sym = currencySymbol(c.currency);
  const ccyTag = c.currency && c.currency !== DEFAULT_CURRENCY ? c.currency + ' ' : '';
  const typePill = el('span', { class: 'pill case-type ' + typeClass(c) + (caseType(c) === '未分类' ? ' case-type-untyped' : '') }, caseType(c));
  const card = el('a', { class: 'case-card', href: `/case.html?id=${c.id}` },
    el('span', { class: 'cname' }, c.name), typePill, riskBadge(c),
    el('span', { class: 'cmeta' }, [c.claim_amount && '标的 ' + ccyTag + sym + c.claim_amount, c.exposure_amount && '敞口 ' + ccyTag + sym + c.exposure_amount,
      c.closed_on, c.close_method].filter(Boolean).join(' · ')),
    el('span', { class: 'cmeta' },
      c.case_no ? el('span', { class: 'case' }, c.case_no) : el('span', {}, '案号待补'),
      c.court ? el('span', {}, c.court) : null,
      c.cause ? el('span', {}, c.cause) : null
    ),
    attributionFields.some(key => c[key]) ? el('span', { class: 'cmeta' },
      attributionFields.filter(key => c[key]).map(key =>
        el('span', { class: 'pill', title: attributionLabels[key] }, attributionLabels[key] + ' · ' + c[key]))
    ) : null,
    el('span', { class: 'cfoot' },
      miniStepper(options.procedures[c.procedure] || [], c.stage),
      el('span', { class: 'pill acc' }, `${procedureLabel(c.procedure)} · ${c.stage || '阶段待补'}`),
      c.stage_days == null
        ? el('span', { class: 'meta' }, '阶段起算日待补')
        : stale
        ? el('span', { class: 'pill warn' }, `停留 ${c.stage_days} 天`)
        : el('span', { class: 'meta' }, `停留 ${c.stage_days} 天`)
    ),
    el('span', { class: 'cfoot' },
      sp ? el('span', { class: `pill ${sp[0]}` }, sp[1]) : deadlineEls(c),
      el('span', { class: 'meta' }, `期限 ${c.pending_deadlines} · 待办 ${c.open_tasks}`)
    )
  );
  return el('div', { class: 'case-card-wrap' }, card);
}

async function load() {
  rememberFilters();
  const status = filters.status.value;
  const q = filters.q.value.trim();
  // 默认视图（在办）拉全部：active 渲染为主体、shelved/closed 进归档门（规格 §03.D）。
  // 用户主动选特定状态时，只看那个状态，不叠归档门。
  const fetchStatus = status === 'active' ? '' : status;
  const params = new URLSearchParams();
  if (fetchStatus) params.set('status', fetchStatus);
  if (q) params.set('q', q);
  for (const key of [...attributionFields, 'risk_level']) {
    const value = filters[key].value.trim();
    if (value) params.set(key, value);
  }
  const sequence = ++listRequest;
  const rows = await api('/cases?' + params.toString());
  if (sequence !== listRequest) return;
  const type = filters.type.value;
  const cases = rows.filter(c => !type || caseType(c) === type);
  const grouping = filters.group.value;
  if (grouping === 'type') cases.sort(typeOrder);

  // 副题 = 当前视图的期限体检；0 值一律不出现（CRITIQUE 修复项 4「0 值降权」）
  let over = 0, soon = 0, gap = 0;
  for (const c of cases) {
    if (!c.next_due) {
      if (c.status === 'active') gap++;
      continue;
    }
    const d = daysUntil(c.next_due);
    if (d < 0) over++;
    else if (d <= 7) soon++;
  }
  const parts = [`${cases.length} 件`];
  if (over) parts.push(`${over} 件 DDL 逾期`);
  if (soon) parts.push(`${soon} 件 7 日内到期`);
  if (gap) parts.push(`${gap} 件无在追期限`);
  document.getElementById('subtitle').textContent = parts.join(' · ');

  const untypedN = cases.filter((c) => caseType(c) === '未分类').length;
  const chip = document.getElementById('chip-untyped');
  if (chip) {
    if (untypedN) {
      chip.hidden = false;
      chip.textContent = `未分类 ${untypedN} 件`;
    } else {
      chip.hidden = true;
    }
  }

  const box = document.getElementById('case-list');
  box.replaceChildren();
  if (!cases.length) {
    box.append(el('div', { class: 'panel' },
      el('div', { class: 'section-empty' },
        q ? `没有匹配「${q}」的案件` : '该状态下还没有案件')
    ));
    return;
  }

  // 在办案件按程序分组平铺（规格 §03.D：账本行，不折叠）；
  // 已结/搁置合并到表底一道归档门（只在"全部/在办"视图生效——用户主动筛"已结/搁置"时它们是主体）。
  const active = cases.filter((c) => c.status === 'active');
  const archived = cases.filter((c) => c.status === 'shelved' || c.status === 'closed');
  const showArchive = archived.length && (!status || status === 'active');

  const mainCases = showArchive ? active : cases;
  const groups = new Map();
  for (const c of mainCases) {
    const key = grouping === 'type' ? caseType(c) : grouping === 'procedure' ? procedureLabel(c.procedure)
      : attributionFields.includes(grouping) ? c[grouping] || '未填写' : '全部案件';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(c);
  }
  for (const [proc, list] of groups) {
    box.append(el('div', { class: 'group-title case-procedure-title' },
      el('span', {}, proc),
      el('span', { class: 'count' }, `${list.length} 件`)
    ));
    box.append(el('div', { class: 'case-grid' }, list.map(caseCard)));
  }

  if (showArchive) {
    const shelvedN = archived.filter((c) => c.status === 'shelved').length;
    const closedN = archived.filter((c) => c.status === 'closed').length;
    const parts = [];
    if (closedN) parts.push(`已结 ${closedN} 件`);
    if (shelvedN) parts.push(`搁置 ${shelvedN} 件`);
    const archive = el('details', { class: 'archive-door cases-archive' },
      el('summary', { class: 'archive-door-summary' },
        el('span', { class: 'archive-door-caret' }, '▸'),
        el('span', { class: 'archive-door-text' }, '已结与搁置'),
        el('span', { class: 'archive-door-count' }, parts.join(' · ')),
      ),
      el('div', { class: 'archive-door-body' },
        el('div', { class: 'case-grid' }, archived.map(caseCard))
      ),
    );
    bindFold(archive, 'cases-archived', false);
    archive.addEventListener('toggle', () => {
      const caret = archive.querySelector('.archive-door-caret');
      if (caret) caret.textContent = archive.open ? '▾' : '▸';
    });
    box.append(archive);
  }
}

for(const id of ['f-type','f-group','f-status','f-risk_level'])document.getElementById(id).addEventListener('change',load);
let timer;
for (const key of ['q', ...attributionFields]) filters[key].addEventListener('input', () => {
  clearTimeout(timer);
  timer = setTimeout(load, 250);
});
document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || e.key !== '/') return;
  const t = e.target;
  const typing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
  if (typing) return;
  e.preventDefault();
  document.getElementById('f-q').focus();
});
document.addEventListener('anjian:changed', load);

document.getElementById('chip-untyped')?.addEventListener('click', () => {
  document.getElementById('f-type').value = '未分类';
  load();
});
await load();
