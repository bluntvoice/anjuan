import { attributionFields, attributionLabels, fillOptions, lockScope, bindParentPicker, bindIntakeTabs, riskBadge } from './case-attribution.js';
import { caseType, typeClass, procedureLabel, proceduresForCaseType } from './case-types.js';
import { amountSummary, bindCaseClaims, dispositionLabels, itemEditor } from './case-claims.js';
import { currencyOptionLabel, DEFAULT_CURRENCY } from './currency.js';
import { mountCriminalFields } from './criminal-fields.js';
// 案件详情。DOM 契约见 case.html —— 改这里必须对着那里改。
// 设计体系 v2「一个骨架 · 三种材质」：面板 .panel/.p-head/.p-foot、期限跑道（母题）、
// 待办 .todo-row、款项 .pay-row、时间线 .tl-*。样式一律走 css/style.css 的类，不写内联样式
// （唯一例外：跑道时间轴的百分比几何 —— 颜色仍走 var()）。
import { api, el, toast, SEV_LABEL, STATUS_LABEL, todayStr } from './api.js';
import { mountNav, mayWriteCases } from './nav.js';
import { caseStageTimeline, hasStageDate } from './case-stage-timeline.js';
import { datePrompt } from './dateedit.js';
import { fileIconEl } from './icons.js';
import { bindFold, setFoldOpen } from './fold.js';
import { setLawTexts, basisBtn } from './deadline-basis.js';

import { timelineEditor } from './case-timeline.js';
import { mountCaseRecords } from './case-records.js';
import { mountCaseReminders } from './case-reminders.js';

const user = await mountNav();
const canWrite = mayWriteCases(user);
const canAudit = user.role_key === 'admin';

const id = new URLSearchParams(location.search).get('id');
if (!/^[1-9][0-9]*$/u.test(id || '') || !Number.isSafeInteger(Number(id))) {
  location.replace('/cases.html');
  throw new Error('案件编号不正确');
}

document.getElementById('case-board-link').href = '/case-board.html?id=' + id;

const remindersTarget = document.getElementById('case-reminders');
remindersTarget.parentElement.addEventListener('toggle', () => {
  if (remindersTarget.parentElement.open && !remindersTarget.firstChild) {
    mountCaseReminders(remindersTarget, id, canWrite).catch(() => { remindersTarget.textContent = ''; });
  }
});

function arrangeCaseLayout() {
  const layout = document.getElementById('case-layout');
  const sections = [...layout.children];
  const lane = (name) => el('div', { class: `case-lane case-lane-${name}` },
    ...sections
      .filter((section) => section.classList.contains(`case-${name}`))
      .sort((a, b) => Number(a.dataset.caseOrder) - Number(b.dataset.caseOrder))
  );
  layout.replaceChildren(lane('main'), lane('side'));
  layout.classList.add('is-arranged');
}

function initCaseFolds() {
  // 归档门：details.archive-door，复用 fold.js 持久化
  bindFold(document.getElementById('case-archive-door'), `case-${id}-archive`, false);
  // 变更记录门：默认收起——它是底账不是工作台，平时不该占版面
  bindFold(document.getElementById('case-changes-fold'), `case-${id}-changes`, false);
  const archiveDoor = document.getElementById('case-archive-door');
  archiveDoor.addEventListener('toggle', () => {
    const caret = archiveDoor.querySelector('.archive-door-caret');
    if (caret) caret.textContent = archiveDoor.open ? '▾' : '▸';
  });

  // 三条事实条：「展开/收起」就地展开同条内的录入区（.factstrip-more），不走 fold.js
  const bindStrip = (toggleId, moreId) => {
    const toggle = document.getElementById(toggleId);
    const more = document.getElementById(moreId);
    if (!toggle || !more) return;
    toggle.addEventListener('click', () => {
      const open = more.hasAttribute('hidden');
      if (open) more.removeAttribute('hidden'); else more.setAttribute('hidden', '');
      toggle.classList.toggle('is-active', open);
      toggle.setAttribute('aria-expanded', String(open));
      toggle.textContent = open ? '收起' : '展开';
    });
  };
  bindStrip('case-contacts-toggle', 'case-contacts-more');
}

function initSectionNav() {
  const links = [...document.querySelectorAll('#case-section-nav [data-target]')].filter(link => !link.hidden);
  const byId = new Map(links.map((link) => [link.dataset.target, link]));
  const setActive = (idToActivate) => {
    for (const link of links) link.classList.toggle('is-active', link.dataset.target === idToActivate);
  };
  const openTarget = (targetId, scroll = false) => {
    const target = document.getElementById(targetId);
    if (!target) return;
    // 命中的目标若是折叠门（.fold 或 .archive-door）或含折叠门，全部展开
    const isDoor = target.matches('details.fold, details.archive-door');
    const folds = isDoor ? [target] : [...target.querySelectorAll('details.fold, details.archive-door')];
    for (const details of folds) setFoldOpen(details, true, { persist: false });
    if (scroll) requestAnimationFrame(() => target.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };
  const applyHash = (scroll = false) => {
    let targetId = 'case-overview';
    try { targetId = decodeURIComponent(location.hash.slice(1)) || targetId; } catch { /* Invalid link fragment. */ }
    setActive(byId.has(targetId) ? targetId : (targetId.startsWith('case-') ? targetId : 'case-overview'));
    openTarget(targetId, scroll);
  };
  applyHash(false);
  for (const link of links) {
    link.addEventListener('click', () => {
      setActive(link.dataset.target);
      openTarget(link.dataset.target, true);
    });
  }
  window.addEventListener('hashchange', () => applyHash(true));
  const observer = new IntersectionObserver((entries) => {
    const visible = entries
      .filter((entry) => entry.isIntersecting)
      .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
    if (visible) setActive(visible.target.id);
  }, { rootMargin: '-150px 0px -62% 0px', threshold: [0, 0.05] });
  for (const target of byId.keys()) {
    const section = document.getElementById(target);
    if (section) observer.observe(section);
  }
}

const meta = await api('/case-options');
fillOptions(meta.case_field_options);
const evLabel = Object.fromEntries(meta.event_types.map(t => [t.id, t.label]));
setLawTexts(meta.law_texts);

// 编辑案件信息：程序 → 阶段联动（与建案表单同一模式）。改名/改程序是「录错了」的自救口。
const efType = document.querySelector('#edit-form [name="case_type"]');
const efProc = document.querySelector('#edit-form [name="procedure"]');
const efStage = document.querySelector('#edit-form [name="stage"]');
const caseClaims = canWrite && bindCaseClaims(document.getElementById('edit-form'));
function syncEditProcedures(current) {
  const list = proceduresForCaseType(Object.keys(meta.procedures), efType.value, current);
  if (current === '') list.unshift('');
  const preferred = current ?? (efType.value === '非诉' ? '非诉' : efProc.value);
  efProc.replaceChildren(...list.map(p => el('option', { value: p }, procedureLabel(p))));
  efProc.value = list.includes(preferred) ? preferred : list[0] || '';
}
function syncPrecondition() {
  document.getElementById('reconsideration-precondition-field').hidden =
    efType.value !== '行政' && !efProc.value.startsWith('行政');
}
function syncEditStages(stage) {
  syncPrecondition();
  efStage.replaceChildren();
  if (stage === '') efStage.append(el('option', { value: '' }, '阶段待补'));
  for (const s of meta.procedures[efProc.value] || []) efStage.append(el('option', { value: s }, s));
  // 当前阶段不在新程序词表里（历史自定义阶段）时保留显示，避免静默改成第一阶段
  if (stage && ![...efStage.options].some((o) => o.value === stage)) efStage.append(el('option', { value: stage }, stage));
  efStage.value = stage || efStage.options[0]?.value || '';
}
efProc.addEventListener('change', () => syncEditStages());
efType.addEventListener('change', () => {
  const previous = efProc.value;
  syncEditProcedures();
  if (efProc.value !== previous) efProc.dispatchEvent(new Event('change'));
  else syncPrecondition();
});
const criminalForm = mountCriminalFields(document.getElementById('edit-criminal-fields'), meta, efProc, efStage);

let bundle = null;
const TIMELINE_PREVIEW_LIMIT = 5;
let timelineExpanded = false;
let timelineItems = [];
let timelineFilter = 'all';
const filterNames = { all: '全部', event: '程序事件', deadline: '法定期限', task: '待办', log: '工作日志' };
const traceSearch = document.getElementById('trace-search');
const traceOrder = document.getElementById('trace-order');
traceSearch.addEventListener('input', () => drawTimeline());
traceOrder.addEventListener('change', () => drawTimeline());
const actions = timelineEditor({ id, canWrite, meta, reload: load, bundle: () => bundle });
const amountLabels = { claim: '诉讼标的额', exposure: '风险敞口', award: '裁判或调解金额', settled: '已回款或已赔付' };
const metricLabels = { closed_on: '结案日期', close_method: '结案方式', outcome_summary: '结果摘要' };

const daysTo = (dateStr, today = todayStr()) => Math.round((new Date(dateStr) - new Date(today)) / 86400000);

let caseSaving = false;
async function patchCase(fields, message = '已保存') {
  if (!canWrite || caseSaving) return false;
  caseSaving = true;
  const url = '/cases/' + id;
  const body = { ...fields, version: bundle.case.version };
  try {
    let result = await api(url, { method: 'PATCH', body });
    if (result.needs_confirm) {
      const { retire, protected: protectedRows } = result.condition_preview;
      if (!confirm('将作废 ' + retire.length + ' 条自动期限，保留 ' + protectedRows.length
        + ' 条人工期限。请核对后确认：\n' + retire.map(d => d.name).join('\n'))) return false;
      result = await api(url, { method: 'PATCH', body: { ...body, confirm_rederive: true } });
      if (result.needs_confirm) return false;
    }
    if (result.templated?.length) message += ' · 新增 ' + result.templated.length + ' 条模板待办';
    if (result.stage_change_log) message += ' · 已记入时间线';
    if (attributionFields.some(key => Object.hasOwn(fields, key))) {
      const options = await api('/case-options').catch(() => null);
      if (options) meta.case_field_options = options.case_field_options;
      fillOptions(meta.case_field_options, result);
    }
    toast(message);
    await load().catch(() => {});
    return true;
  } catch (error) {
    if (document.getElementById('edit-case-dialog').open) {
      const alert = document.getElementById('edit-error');
      alert.textContent = error.message + (error.status === 409 ? '。请先保留草稿，再刷新案件核对版本。' : '');
      alert.hidden = false;
    }
    return false;
  } finally {
    caseSaving = false;
  }
}

const CASE_STATUS_LABEL = { active: '在办', shelved: '搁置', closed: '已结' };
const ROLE_PILL = { 当事人: 'ok', 对方当事人: 'warn', 承办法官: 'acc', 法官助理: 'acc', 对方律师: 'warn', 合作律师: 'acc' };
const caseRecords = mountCaseRecords({
  id, canWrite, canAudit, options: meta, reloadCase: load,
  getCaseCurrency: () => bundle?.case?.currency || DEFAULT_CURRENCY,
});

if (canWrite) {
  const editForm = document.getElementById('edit-form');
  bindParentPicker(editForm, id);
  const tabs = bindIntakeTabs(editForm);
  for (const button of document.querySelectorAll('[data-edit-group]')) {
    button.addEventListener('click', () => {
      fillEditForm(bundle.case);
      tabs.open(button.dataset.editGroup);
    });
  }
  document.getElementById('case-dispositions-edit').addEventListener('click', editDispositions);
  const editClaims = document.getElementById('case-claims-edit');
  editClaims.addEventListener('click', () => {
    const body = document.getElementById('case-claims-body');
    const add = el('button', { type: 'button', class: 'btn small' }, '添加诉讼请求');
    const rows = el('div');
    const editor = itemEditor(rows, add, '诉讼请求', bundle.case.claims);
    const save = el('button', { type: 'button', class: 'btn small primary', onclick: async () => {
      save.disabled = true;
      try { await patchCase({ claims: editor.read() }, '诉讼请求已保存'); }
      finally { save.disabled = false; }
    } }, '保存诉讼请求');
    const cancel = el('button', { type: 'button', class: 'btn small', onclick: () => showClaims(bundle.case) }, '取消');
    editClaims.hidden = true;
    body.replaceChildren(rows, el('div', { class: 'claim-editor-foot' }, add,
      el('div', { class: 'claim-editor-actions' }, cancel, save)));
    rows.querySelector('textarea').focus();
  });
  document.getElementById('case-note-edit').addEventListener('click', async () => {
    const c = bundle.case;
    const note = (c.note || '').replace(/\r\n?/g, '\n');
    await datePrompt({
      title: c.note ? '编辑案件备注' : '添加案件备注',
      fields: [{ key: 'note', label: '案件备注', value: note, type: 'textarea', rows: 6,
        placeholder: '记录案件背景、来源、关键风险或交办要点…' }],
      save: async out => {
        if (out.note === note) return;
        if (!await patchCase({ note: out.note })) throw new Error('备注未保存，请保留草稿并刷新案件后重试。');
      },
    });
  });
  document.getElementById('c-status').addEventListener('change', async event => {
    const input = event.currentTarget;
    const next = input.value;
    if (next === bundle.case.status) return;
    if (next !== 'active' && !confirm('把案件状态改为「' + CASE_STATUS_LABEL[next] + '」？')) {
      input.value = bundle.case.status;
      return;
    }
    input.disabled = true;
    try { await patchCase({ status: next }, '状态已变更'); }
    finally { input.value = bundle.case.status; input.disabled = false; }
  });
  editForm.addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const changed = Object.fromEntries([...new FormData(form)].filter(([field, value]) => {
      const current = field === 'case_type'
        ? bundle.case.case_type || '未分类'
        : bundle.case[field] ?? '';
      return value !== String(current);
    }));
    Object.assign(changed, caseClaims.changes());
    if (!Object.keys(changed).length) return tabs.close();
    if (changed.procedure && !Object.hasOwn(changed, 'stage')) changed.stage = form.elements.stage.value;
    const button = event.submitter || form.querySelector('button[type="submit"]');
    button.disabled = true;
    try { if (await patchCase(changed)) tabs.close(); }
    finally { button.disabled = false; }
  });
}

function contactRow(p) {
  return el('div', { class: 'row' },
    el('span', { class: 'pill ' + (ROLE_PILL[p.role] || '') }, p.role),
    el('b', {}, p.name),
    p.phone ? el('span', { class: 'meta nowrap' }, p.phone) : null,
    p.id_no ? el('span', { class: 'meta nowrap' }, p.id_no) : null,
    el('span', { class: 'grow meta' }, [p.org, p.note].filter(Boolean).join('｜')),
    canWrite ? el('button', { class: 'btn small', type: 'button', onclick: () => caseRecords.editContact(p) }, '编辑联系人') : null
  );
}

// ---- 期限跑道（本设计的母题：今日 → DDL）----
// 16 日刻度 = 逾期 2 日 + 今日 + 未来 14 日；今日原点固定 12.5%，每日 6.25%。
// 只有这里用内联 style：跑道几何是数据驱动的百分比，颜色仍全部走 var()。
const TRK_STEP = 6.25;
const TRK_ORIGIN = 12.5;

function track(d) {
  const days = d.days_left;
  const trk = el('div', {
    class: 'trk',
    title: days < 0
      ? `逾期 ${-days} 日 —— DDL ${d.due_on} 已落在今日原点左侧`
      : days === 0 ? `今日截止 —— ${d.due_on}` : `剩 ${days} 日 —— 今日到 DDL ${d.due_on}`,
  });
  if (days < 0) {
    const w = Math.min(-days, 2) * TRK_STEP;   // 逾期段向原点左侧反向延伸，封顶 2 日
    trk.append(
      el('i', { class: 'trk-fill over', style: `left:${TRK_ORIGIN - w}%;width:${w}%` }),
      el('i', { class: 'trk-origin' }),
      el('i', { class: 'trk-dot crit', style: `left:${TRK_ORIGIN - w}%` })
    );
    return trk;
  }
  const w = Math.min(days, 14) * TRK_STEP;     // 未来段封顶 14 日（刻度尺右端）
  trk.append(
    el('i', { class: `trk-fill ${days <= 7 ? 'warn' : 'ok'}`, style: `left:${TRK_ORIGIN}%;width:${w}%` }),
    el('i', { class: 'trk-origin' }),
    el('i', { class: `trk-dot ${days <= 3 ? 'crit' : days <= 7 ? 'warn' : 'ok'}`, style: `left:${TRK_ORIGIN + w}%` })
  );
  return trk;
}

function deadlineMeta(d) {
  const rolled = d.rolled_from && d.rolled_from < d.due_on;
  return [
    el('span', {}, SEV_LABEL[d.severity] || '一般'),
    d.basis ? el('span', { class: 'sep' }, '·') : null,
    basisBtn(d),
    d.is_manual_override ? el('span', { class: 'sep' }, '·') : null,
    d.is_manual_override ? el('span', {}, '人工设定') : null,
    d.review_status === 'pending_review' ? el('span', { class: 'sep' }, '·') : null,
    d.review_status === 'pending_review' ? el('span', { class: 'pill review' }, 'AI 填 · 待核') : null,
    d.calc_note?.includes('节假日数据缺') ? el('span', { class: 'pill warn', title: d.calc_note }, '⚠️') : null,
    rolled ? el('span', { class: 'pill warn' }, `原届满 ${d.rolled_from} 逢节假日，已顺延至 ${d.due_on} · 建议节前办`) : null,
  ];
}

const CRIMINAL_ROLL_NOTE = '刑诉法§105②：期间的最后一日为节假日的，以节假日后的第一日为期满日期，但犯罪嫌疑人、被告人或者罪犯在押期间，应当至期满之日为止，不得因节假日而延长。本规则默认不顺延（2026-09-11 决定）；如当事人未在押，可选择按§105顺延。';

function criminalRollBox(d) {
  const option = d.holiday_roll_option;
  if (!option?.applies) return null;
  return el('details', { class: 'criminal-roll-box' },
    el('summary', {}, '刑诉法§105顺延说明'),
    el('div', {}, '默认不顺延：' + option.default_due + ' · 顺延：' + option.rolled_due),
    el('p', {}, CRIMINAL_ROLL_NOTE)
  );
}

// 头条：本案最近的那条 DDL。只在「真该喊」时出现（逾期或 ≤7 日）——
// 否则一条 60 天后的期限也顶着红色巨字，是虚假警报。
function runwayLead(d) {
  const days = d.days_left;
  const over = days < 0;
  return el('div', { class: 'rw-lead' + (!over && days > 3 ? ' amb' : '') },
    el('div', { class: 'hd-main' },
      el('div', { class: 'hd-kick' }, over ? '最近 DDL · 已逾期' : days === 0 ? '最近 DDL · 今日截止' : '最近 DDL'),
      el('div', { class: 'hd-num' },
        el('span', { class: 'w' }, over ? '逾期' : '剩'),
        el('span', { class: 'n' }, String(Math.abs(days))),
        el('span', { class: 'w' }, '天')
      ),
      el('h3', { class: 'hd-deck' }, d.name),
      el('div', { class: 'hd-rule', 'aria-hidden': 'true' }),
      el('div', { class: 'hd-meta' },
        el('span', {}, `${d.due_on} 到期`),
        el('span', { class: 'sep' }, '·'),
        ...deadlineMeta(d),
        d.calc_note ? el('span', { class: 'sep' }, '·') : null,
        d.calc_note ? el('span', {}, d.calc_note) : null
      ),
      criminalRollBox(d), actions('deadlines', d, true)
    ),
    el('div', { class: 'rw-trk' }, track(d)),
    el('div', { class: 'rw-due' }, d.due_on.slice(5))
  );
}

// 紧凑跑道行。字号梯度 28 → 20 → 15（d1/d2/d3）＝ 信息层级：越靠前越急。
function runwayRow(d, i) {
  const days = d.days_left;
  const over = days < 0;
  const tone = (over || days <= 3) ? ' crit' : days <= 7 ? ' amb' : '';
  const size = i === 0 ? ' d1' : i === 1 ? ' d2' : ' d3';
  return el('div', { class: `rw-row${size}${tone}` },
    el('div', { class: 'rw-days' },
      el('span', { class: 'pre' }, over ? '逾期' : '剩'),
      el('span', { class: 'n' }, String(Math.abs(days))),
      el('span', { class: 'u' }, '天')
    ),
    el('div', { class: 'rw-main' },
      el('div', { class: 'm1' }, d.name),
      el('div', { class: 'm2' }, ...deadlineMeta(d)),
      criminalRollBox(d), actions('deadlines', d, true)
    ),
    el('div', { class: 'rw-trk' }, track(d)),
    el('div', { class: 'rw-due' }, d.due_on.slice(5))
  );
}

function advisoryRunwayRow(d, i) {
  return el('div', { class: `rw-row advisory-row d${Math.min(i + 1, 3)}` },
    el('div', { class: 'rw-days advisory-days' }, el('span', { class: 'pre' }, '参考')),
    el('div', { class: 'rw-main' },
      el('div', { class: 'm1' }, d.name),
      el('div', { class: 'm2' }, el('span', { class: 'pill' }, '参考 · 非约束'),
        el('span', { class: 'sep' }, '·'), el('span', {}, `到期 ${d.due_on}`)),
      criminalRollBox(d), actions('deadlines', d, true)
    ),
    el('div', { class: 'rw-due' }, d.due_on.slice(5))
  );
}

function advisoryRunway(items) {
  const wrap = el('div', { class: 'runway runway-act advisory-runway' },
    el('div', { class: 'rw-colhead' },
      el('span', { class: 'h-days' }, '参考'),
      el('span', { class: 'h-item' }, '参考期限 · 非约束'),
      el('span', { class: 'h-trk' }, ''),
      el('span', { class: 'h-due' }, '到期')
    ),
  );
  items.forEach((d, i) => wrap.append(advisoryRunwayRow(d, i)));
  return wrap;
}

function caseRunway(items) {
  const wrap = el('div', { class: 'runway runway-act' },
    el('div', { class: 'rw-colhead' },
      el('span', { class: 'h-days' }, '剩余'),
      el('span', { class: 'h-item' }, '事项 · 级别 · 依据'),
      el('span', { class: 'h-trk' }, '今日 → DDL'),
      el('span', { class: 'h-due' }, '到期')
    )
  );
  const lead = items[0].days_left <= 7 ? items[0] : null;
  if (lead) wrap.append(runwayLead(lead));
  (lead ? items.slice(1) : items).forEach((d, i) => wrap.append(runwayRow(d, i)));
  return wrap;
}

// ---- 费用 ----
function taskRow(t) {
  const dl = t.due_on ? daysTo(t.due_on) : null;
  const dueCls = dl === null ? '' : dl < 0 ? 'chip c-red' : dl <= 3 ? 'chip c-amber' : 'chip';
  const urgencyClass = dl === null ? '' : dl < 0 ? ' is-overdue' : dl <= 3 ? ' is-soon' : '';
  return el('div', { class: 'todo-row' + urgencyClass },
    el('span', { class: 't-text' }, t.title),
    el('span', { class: 't-chips' },
      t.priority === 'high' ? el('span', { class: 'pill crit' }, '优先') : null,
      t.origin !== 'manual' ? el('span', { class: 'pill acc' }, t.origin === 'llm' ? 'AI' : '模板') : null,
      t.plan_date ? el('span', { class: 'chip' }, `计划 ${t.plan_date.slice(5)}`) : null,
      t.due_on ? el('span', { class: dueCls }, `截止 ${t.due_on.slice(5)}`) : null
    ), actions('tasks', t),
  );
}

function tlItem(date, nodeCls, kindPill, bodyEls, actions = null, extraClass = '') {
  return el('div', { class: `tl-item ${extraClass}`.trim() },
    el('span', { class: `tl-node ${nodeCls}`, 'aria-hidden': 'true' }),
    el('span', { class: 'tl-date' }, date),
    el('div', { class: 'tl-body' }, kindPill, ' ', ...bodyEls),
    actions ? el('span', { class: 'tl-actions' }, actions) : null
  );
}

function attachmentsFor(entity, entityId) {
  const list = (bundle.attachments || []).filter((a) => a.entity === entity && a.entity_id === entityId);
  if (!list.length) return [];
  return [el('div', { class: 't-chips' },
    ...list.map((a) => el('a', {
      class: 'chip',
      href: `/api/cases/${id}/file?path=` + encodeURIComponent(a.rel_path),
      target: '_blank', rel: 'noopener', title: a.rel_path,
    }, a.filename))
  )];
}

function drawTimeline(nextItems = timelineItems) {
  timelineItems = nextItems;
  const sourceTotal = timelineItems.length;
  const keyword = traceSearch.value.trim().toLowerCase();
  const matches = timelineItems.filter(item => !keyword || item.search.toLowerCase().includes(keyword));
  for (const button of document.querySelectorAll('[data-timeline-filter]')) {
    const key = button.dataset.timelineFilter;
    const count = key === 'all' ? matches.length : matches.filter(item => item.kind === key).length;
    button.setAttribute('aria-pressed', String(key === timelineFilter));
    button.replaceChildren(filterNames[key] + ' ', el('b', {}, String(count)));
  }
  const filtered = matches.filter(item => timelineFilter === 'all' || item.kind === timelineFilter);
  if (traceOrder.value === 'asc') filtered.reverse();
  const total = filtered.length;
  if (total <= TIMELINE_PREVIEW_LIMIT) timelineExpanded = false;

  const visible = timelineExpanded ? filtered : (() => {
    return filtered.filter((item, i) => i < TIMELINE_PREVIEW_LIMIT || item.keepVisible);
  })();
  const tl = document.getElementById('timeline');
  tl.replaceChildren(...visible.map((item) => item.build()));
  if (!total) tl.append(el('div', { class: 'section-empty' }, sourceTotal ? '未找到匹配记录' : '还没有办案记录'));
  document.getElementById('timeline-meta').textContent = timelineFilter === 'all'
    ? (total ? `${total} 条` : '事件 · 期限 · 待办 · 日志')
    : `${total} / ${sourceTotal} 条`;
  const controls = document.getElementById('timeline-controls');
  const toggle = document.getElementById('timeline-toggle');
  const state = document.getElementById('timeline-visible-meta');
  controls.hidden = total <= TIMELINE_PREVIEW_LIMIT;
  toggle.setAttribute('aria-expanded', String(timelineExpanded));
  if (controls.hidden) {
    toggle.textContent = '展开全部';
    state.textContent = '';
    return;
  }
  toggle.textContent = timelineExpanded
    ? `收起，仅看前 ${TIMELINE_PREVIEW_LIMIT} 条及待处理参考期限`
    : `展开全部（${total} 条）`;
  state.textContent = timelineExpanded
    ? `已显示全部 ${total} 条`
    : `已显示 ${visible.length} / 共 ${total} 条（含待处理参考期限）`;
}

for (const button of document.querySelectorAll('[data-timeline-filter]')) {
  button.addEventListener('click', () => {
    timelineFilter = button.dataset.timelineFilter;
    timelineExpanded = false;
    for (const item of document.querySelectorAll('[data-timeline-filter]')) {
      item.classList.toggle('is-active', item === button);
    }
    drawTimeline();
  });
}

document.getElementById('timeline-toggle').addEventListener('click', (event) => {
  const toggle = event.currentTarget;
  timelineExpanded = !timelineExpanded;
  drawTimeline();
  requestAnimationFrame(() => toggle.scrollIntoView({ behavior: 'auto', block: 'nearest' }));
});

function renderElapsed(items) {
  const section = document.getElementById('case-elapsed');
  const list = document.getElementById('elapsed-list');
  if (!section || !list) return;
  section.hidden = !items.length;
  list.replaceChildren(...items.map((item) => el('div', { class: 'elapsed-item' },
    el('div', {}, el('b', {}, item.event_label), ` · ${item.occurred_on} · ${item.elapsed_text}`),
    el('div', { class: 'elapsed-reminders' }, ...item.reminders.map((reminder) => {
      const duration = reminder.label.match(/\d+(?:\.\d+)?\s*(?:个月|年|天)/)?.[0] || reminder.label;
      return el('span', {
        class: `pill elapsed-reminder ${reminder.reached ? 'is-reached' : ''}`,
        title: reminder.reached ? reminder.label : '',
      }, reminder.reached ? `已满 ${duration}` : `${duration}提醒 ${reminder.due_on}`);
    })),
  )));
}

// ---- 渲染 ----
function showClaims(c) {
  const body = document.getElementById('case-claims-body');
  document.getElementById('case-claims-edit').hidden = !canWrite;
  body.replaceChildren(c.claims?.length
    ? el('ol', { class: 'claims-list' }, c.claims.map(item => el('li', {}, item.content)))
    : el('span', { class: 'meta' }, '暂无诉讼请求'));
}

function attributionDate(c) {
  const date = c.attributed_at || (c.accepted_at ? c.accepted_at + '（默认按收案日）'
    : c.created_at ? c.created_at.slice(0, 10) + '（默认按建档日）' : '默认按建档日');
  const field = el('dd', { class: 'attribution-date' }, el('span', {}, date));
  if (canWrite) field.append(el('button', { type: 'button', id: 'adjust-attribution', class: 'btn small',
    onclick: () => datePrompt({
      title: '调整案件归属时间', hint: '清空后默认按收案日或建档日统计。',
      fields: [{ key: 'attributed_at', label: '案件归属时间', value: c.attributed_at || '' }],
      save: async out => {
        if (out.attributed_at === (c.attributed_at || '')) return;
        if (!await patchCase(out, '案件归属时间已调整')) throw new Error('未保存，请核对案件版本后重试。');
      },
    }) }, '调整'));
  return field;
}

function fillEditForm(c) {
  const ef = document.getElementById('edit-form');
  efType.value = c.case_type || '未分类';
  if (canWrite) caseClaims.fill(c);
  syncEditProcedures(c.procedure || '');
  syncEditStages(c.stage || '');
  criminalForm.fill(c);
  for (const f of [...attributionFields, ...Object.keys(metricLabels), 'approval_no', 'risk_level', 'parent_case_id', 'name', 'case_no', 'cause', 'court', 'client', 'client_role', 'opponent', 'attributed_at', 'accepted_at', 'sol_starts_on', 'note', 'reconsideration_precondition']) {
    if (ef.elements[f]) ef.elements[f].value = c[f] || '';
  }
  lockScope(ef, user);
}

function showDispositions(c) {
  const groups = [];
  for (const [kind, label] of Object.entries(dispositionLabels)) {
    const items = c[kind + '_items'];
    if (items?.length) groups.push(el('section', {}, el('h3', {}, label),
      el('ol', { class: 'claims-list' }, items.map(item => el('li', {}, item.content)))));
  }
  document.getElementById('case-dispositions').hidden = !canWrite && !groups.length;
  document.getElementById('case-dispositions-edit').hidden = !canWrite;
  const body = document.getElementById('case-dispositions-body');
  body.replaceChildren(...groups);
  if (!groups.length) body.append(el('span', { class: 'meta' }, '暂无裁判结果'));
}

function editDispositions() {
  const body = document.getElementById('case-dispositions-body');
  document.getElementById('case-dispositions-edit').hidden = true;
  const form = el('form');
  const editors = {};
  for (const [kind, label] of Object.entries(dispositionLabels)) {
    const add = el('button', { type: 'button', class: 'btn small', 'data-add-disposition': '' }, '添加' + label);
    const rows = el('div', { 'data-disposition-rows': '' });
    const key = kind + '_items';
    editors[key] = itemEditor(rows, add, label, bundle.case[key]);
    form.append(el('section', { class: 'claim-block', 'data-disposition-kind': kind },
      el('div', { class: 'claim-heading' }, el('strong', {}, label), add), rows));
  }
  const save = el('button', { type: 'submit', class: 'btn small primary' }, '保存裁判结果');
  const cancel = el('button', { type: 'button', class: 'btn small', onclick: () => showDispositions(bundle.case) }, '取消');
  form.append(el('div', { class: 'claim-editor-foot' }, el('div', { class: 'claim-editor-actions' }, cancel, save)));
  form.addEventListener('submit', async event => {
    event.preventDefault();
    save.disabled = true;
    const fields = Object.fromEntries(Object.entries(editors).map(([key, editor]) => [key, editor.read()]));
    try { await patchCase(fields, '裁判结果已保存'); }
    finally { save.disabled = false; }
  });
  body.replaceChildren(form);
  form.querySelector('textarea').focus();
}

function showIdentity(c) {
  document.getElementById('case-badges').replaceChildren(
    el('span', { class: 'pill case-type ' + typeClass(c) }, caseType(c)),
    el('span', { class: 'pill' }, procedureLabel(c.procedure) + ' · ' + (c.stage || '阶段待补')), riskBadge(c));
  const client = [c.client, c.client_role && '（' + c.client_role + '）'].filter(Boolean).join('');
  const facts = [['案号', c.case_no], ['案由', c.cause], ['法院 / 仲裁机构', c.court],
    ['我方当事人', client], ['对方当事人', c.opponent]].filter(([, value]) => value);
  const subtitle = document.getElementById('subtitle');
  subtitle.replaceChildren(...facts.map(([key, value]) => el('div', {}, el('dt', {}, key), el('dd', {}, value))));
  if (!facts.length) subtitle.textContent = '诉讼识别信息待补';

  const strip = document.getElementById('case-finance-strip');
  const amounts = Object.entries(amountLabels).map(([kind, label]) => [label, amountSummary(c, kind)]);
  strip.hidden = !amounts.some(([, value]) => value);
  strip.replaceChildren(...amounts.map(([label, value]) => el('div', {}, el('span', { class: 'meta' }, label),
    el('span', { class: value ? 'claim-summary' : 'meta' }, value || '暂未产生'))));
}

let stageMode = 'all';
const stageModes = document.querySelectorAll('[data-stage-mode]');
for (const button of stageModes) button.addEventListener('click', () => {
  stageMode = button.dataset.stageMode;
  showStages();
});

function showStages() {
  const c = bundle.case;
  document.getElementById('case-stage-title').textContent = '程序阶段 · ' + procedureLabel(c.procedure);
  for (const button of stageModes) button.setAttribute('aria-pressed', String(button.dataset.stageMode === stageMode));
  const list = el('ol', { class: 'case-stages' });
  for (const node of caseStageTimeline(bundle, todayStr())) {
    if (stageMode === 'dated' && !hasStageDate(node)) continue;
    const s = node.stage;
    const state = node.scheduled ? 'scheduled' : node.current ? 'current' : node.completed ? 'completed' : 'future';
    const attrs = canWrite ? { type: 'button', onclick: async () => {
      if (s === c.stage || !confirm('把阶段从「' + c.stage + '」切换到「' + s + '」？')) return;
      await patchCase({ stage: s }, '阶段已变更 ✓');
    } } : {};
    list.append(el('li', { class: state, 'aria-current': node.current ? 'step' : null },
      el(canWrite ? 'button' : 'div', attrs,
        el('span', { class: 'stage-dot', 'aria-hidden': 'true' }, node.scheduled ? '◷' : node.completed ? '✓' : ''),
        el('strong', {}, s), node.current ? el('span', { class: 'stage-current' }, '当前') : null,
        node.scheduled ? el('span', { class: 'stage-plan' }, '已排期') : null,
        node.entries.map(item => el('time', { datetime: item.on, title: item.on,
          class: item.overdue ? 'overdue' : item.type }, item.text)),
        node.hint ? el('span', { class: 'stage-hint' }, node.hint) : null)));
  }
  document.getElementById('stepper-box').replaceChildren(list);
}

function showProfile(c) {
  const team = document.getElementById('case-team');
  const missing = attributionFields.filter(key => !c[key]);
  const properties = keys => el('dl', {}, keys.flatMap(key => [
    el('dt', {}, attributionLabels[key]), el('dd', {}, c[key] || '待补')]));
  team.replaceChildren();
  if (missing.length === attributionFields.length) team.append(el('p', { class: 'meta' }, '企业与团队信息待补'));
  else {
    team.append(properties(attributionFields.filter(key => c[key])));
    if (missing.length) team.append(el('details', { class: 'prop-more' },
      el('summary', {}, '+ 展开 ' + missing.length + ' 项待补字段（' + missing.map(key => attributionLabels[key]).join('、') + '）'),
      properties(missing)));
  }
  const links = document.getElementById('case-links');
  links.replaceChildren(el('dt', {}, '案件归属时间'), attributionDate(c));
  function property(label, value) {
    if (value) links.append(el('dt', {}, label), el('dd', {}, value));
  }
  property('收案日期', c.accepted_at);
  if (c.currency && c.currency !== DEFAULT_CURRENCY) property('案件币种', currencyOptionLabel(c.currency));
  for (const [key, label] of Object.entries(metricLabels)) property(label, c[key]);
  const related = bundle.related_cases;
  for (const other of [related?.parent, ...(related?.children || [])].filter(Boolean)) {
    property(other === related.parent ? '前序 / 母案' : '后续 / 子案',
      el('a', { href: '/case.html?id=' + other.id }, procedureLabel(other.procedure) + ' · ' + other.name));
  }
}

function render() {
  const c = bundle.case;
  const isAdminCase = String(c.procedure || '').startsWith('行政') || c.case_type === '行政';
  document.title = `${c.name} · 案卷`;
  document.getElementById('title').textContent = c.name;
  showIdentity(c);
  showStages();
  document.getElementById('c-status').value = c.status;
  document.getElementById('case-status').textContent = '状态 · ' + (CASE_STATUS_LABEL[c.status] || c.status);
  document.getElementById('case-status').hidden = canWrite;
  const sd = document.getElementById('c-stagedays');
  sd.replaceChildren(c.stage_days == null ? '阶段起算日待补' : `本阶段已停留 ${c.stage_days} 天`);
  if (c.stage_days > 30) sd.append(el('span', { class: 'chip c-amber' }, '偏久 · 考虑推进或核对状态'));
  const sourceInfo = document.getElementById('case-source-info');
  sourceInfo.hidden = !c.note && !canWrite;
  document.getElementById('case-note-edit').textContent = c.note ? '编辑备注' : '添加备注';
  const sourceText = document.getElementById('case-source-text');
  sourceText.classList.toggle('section-empty', !c.note);
  sourceText.textContent = c.note || '暂无案件备注，可点击右上角添加';

  showClaims(c);
  showDispositions(c);
  showProfile(c);
  if (!document.getElementById('edit-case-dialog').open) fillEditForm(c);
  const warnings = document.getElementById('condition-warnings');
  warnings.hidden = !(bundle.condition_warnings || []).length;
  warnings.textContent = (bundle.condition_warnings || []).length ? `期限待补条件：${bundle.condition_warnings.map(w => w.label).join('、')}。请编辑案件信息；已有期限并不代表期限已齐全。` : '';
  const preconditionWarning = document.getElementById('precondition-warning');
  const preconditionHint = document.getElementById('precondition-hint');
  preconditionWarning.hidden = !(isAdminCase && c.reconsideration_precondition === 'yes');
  preconditionWarning.textContent = preconditionWarning.hidden ? '' : '⚠️ 复议前置：本案须先申请行政复议，对复议决定不服再起诉（行政复议法§23）。未经复议直接起诉的，人民法院裁定不予立案（法释〔2018〕1号§56）；已经立案的，裁定驳回起诉（同解释§69①(五)）。直接起诉期限已停用，起诉期限以复议决定送达/复议期满起算（行政诉讼法§45、行政复议法§34）。';
  const PRECONDITION_YES_EVENT_TYPES = new Set(['admin_duty_applied','admin_penalty_on_spot','admin_natural_resource_decision','admin_gov_info_not_disclosed']);
  const hasPreconditionCue = (bundle.events || []).some((ev) => PRECONDITION_YES_EVENT_TYPES.has(ev.type));
  preconditionHint.hidden = !(isAdminCase && c.reconsideration_precondition === 'unknown' && hasPreconditionCue);
  preconditionHint.textContent = preconditionHint.hidden ? '' : '⚠️ 本案记录了可能属于复议前置的事件（当场处罚／自然资源／履职申请／信息公开不予公开等），请确认「复议前置」是/否。';
  renderElapsed(bundle.elapsed || []);
  // 联系人
  const cbox = document.getElementById('contact-list');
  cbox.replaceChildren(...(bundle.contacts || []).map(contactRow));
  if (!(bundle.contacts || []).length) cbox.append(el('div', { class: 'section-empty' }, '尚未登记——当事人、承办法官、法官助理都记在这里'));
  const contacts = bundle.contacts || [];
  const firstContact = (...roles) => contacts.find((contact) => roles.includes(contact.role))?.name || '';
  const contactSummary = [
    `委托人 ${c.client || firstContact('当事人') || '待补'}`,
    `对方 ${c.opponent || firstContact('对方当事人') || '待补'}`,
    `代理人 ${firstContact('合作律师', '对方律师') || '待补'}`,
  ].join(' · ');
  document.getElementById('contact-summary').textContent = contactSummary;
  const participants = bundle.participants || [];
  document.getElementById('case-participant-summary').textContent = participants.length ? participants.length + ' 人' : '未登记';
  document.getElementById('case-participant-list').replaceChildren(...participants.map(p =>
    el('div', { class: 'row' }, el('b', {}, p.name), p.role, p.org)));
  document.getElementById('attachment-list').replaceChildren(...bundle.attachments.map(a =>
    el('div', { class: 'row' }, caseRecords.fileLinks(a.rel_path))));
  if (!bundle.attachments.length) document.getElementById('attachment-list').textContent = '暂无附件引用';

  // 本案期限跑道（母题）
  const today = todayStr();
  const pend = bundle.deadlines
    .filter((x) => x.status === 'pending' && !x.advisory)
    .map((x) => ({ ...x, days_left: daysTo(x.due_on, today) }))
    .sort((a, b) => a.days_left - b.days_left);
  const advisoryPend = bundle.deadlines
    .filter((x) => x.status === 'pending' && x.advisory)
    .map((x) => ({ ...x, days_left: daysTo(x.due_on, today) }))
    .sort((a, b) => a.days_left - b.days_left);

  const nextDeadline = pend[0];
  const deadlineHead = document.getElementById('case-head-deadline');
  deadlineHead.replaceChildren(nextDeadline
    ? el('div', { class: `case-head-deadline-card${nextDeadline.days_left < 0 ? ' is-overdue' : ''}` },
      el('a', { href: '#case-actions' },
        el('span', {}, '下一 DDL'),
        el('b', {}, nextDeadline.name),
        el('strong', { class: 'num' }, nextDeadline.days_left < 0
          ? `逾期 ${Math.abs(nextDeadline.days_left)} 日`
          : nextDeadline.days_left === 0 ? '今日截止' : `剩 ${nextDeadline.days_left} 日`)
      )
    )
    : el('span', { class: 'is-clear' }, '当前无在追期限'));

  const runwayBlocks = [];
  if (pend.length) runwayBlocks.push(caseRunway(pend));
  if (advisoryPend.length) runwayBlocks.push(advisoryRunway(advisoryPend));
  if (!runwayBlocks.length) runwayBlocks.push(el('div', { class: 'section-empty' }, '无在追期限'));
  document.getElementById('case-runway').replaceChildren(...runwayBlocks);
  document.getElementById('runway-legend').hidden = !pend.length;
  const rwMeta = document.getElementById('runway-meta');
  rwMeta.replaceChildren();
  if (pend.length) {
    const over = pend.filter((x) => x.days_left < 0).length;
    rwMeta.append(
      el('span', {}, '按剩余天数升序'),
      el('span', { class: 'sep' }, '·'),
      el('span', { class: 'm' }, `${pend.length} 项`)
    );
    if (over) rwMeta.append(el('span', { class: 'sep' }, '·'), el('span', { class: 'm hot' }, `${over} 逾期`));
  }

  // 未结待办
  const open = bundle.tasks.filter((t) => t.status === 'open');
  const tbox = document.getElementById('open-tasks');
  tbox.replaceChildren(...open.map(taskRow));
  if (!open.length) tbox.append(el('div', { class: 'section-empty' }, '无未结待办'));
  document.getElementById('tasks-count').textContent = open.length ? `${open.length} 项` : '';
  document.getElementById('case-action-badge').textContent = pend.length + advisoryPend.length + open.length || '';

  const searchable = row => Object.values(row).filter(v => typeof v === 'string').join(' ');
  const items = [
    ...bundle.events.map((e) => ({ kind: 'event', search: evLabel[e.type] + ' ' + searchable(e), date: e.occurred_on, sort2: e.occurred_time || '', build: () => tlItem(e.occurred_on, 'tl-node-event',
      el('span', { class: 'pill acc' }, evLabel[e.type] || e.type),
      [
        ['llm', 'ai'].includes(e.created_by) ? el('span', { class: 'pill acc' }, 'AI 加的') : null,
        (e.occurred_time || e.location) ? el('span', { class: 'pill' },
          [e.occurred_time, e.location].filter(Boolean).join(' · ')) : null,
        e.instrument ? el('span', {}, e.instrument, ' ') : null,
        e.service_method ? el('span', { class: 'pill' }, e.service_method) : null,
        e.note ? el('div', { class: 'tl-note' }, e.note) : null,
        ...attachmentsFor('event', e.id),
      ], actions('events', e),
    ) })),
    ...bundle.deadlines.map((d) => {
      const overdue = d.status === 'pending' && d.due_on < today;
      const nodeCls = d.advisory || d.status !== 'pending' ? 'tl-node-muted'
        : d.severity === 'critical' ? 'tl-node-crit' : d.severity === 'high' ? 'tl-node-warn' : 'tl-node-ok';
      const buildPill = () => d.advisory
        ? el('span', { class: 'pill', title: meta.advisory_notes[d.rule_id] || '' }, '参考 · 非约束')
        : d.status === 'pending'
        ? el('span', { class: `pill ${d.severity === 'critical' ? 'crit' : d.severity === 'high' ? 'warn' : 'ok'}` },
            `DDL · ${SEV_LABEL[d.severity]}${overdue ? ' · 已逾期' : ''}`)
        : el('span', { class: `pill ${d.status === 'done' ? 'ok' : ''}` }, `DDL · ${STATUS_LABEL[d.status]}`);
      return { kind: 'deadline', search: searchable(d) + ' ' + STATUS_LABEL[d.status], date: d.due_on, sort2: '', keepVisible: d.status === 'pending' && !!d.advisory, build: () => tlItem(d.due_on, nodeCls, buildPill(),
        [
          el('b', {}, d.name), ' ',
          basisBtn(d),
          d.calc_note ? el('div', { class: 'tl-note' }, `算法：${d.calc_note}`) : null,
          criminalRollBox(d),
          d.suppressed_reason ? el('div', { class: 'tl-note' }, `已抑制：${d.suppressed_reason}`) : null,
          d.advisory ? el('span', { class: 'pill', title: meta.advisory_notes[d.rule_id] || '' }, '参考 · 非约束') : null,
          d.override_reason ? el('div', { class: 'tl-note' }, d.override_reason) : null,
          d.is_manual_override ? el('span', { class: 'pill' }, '人工设定') : null,
          d.review_status === 'pending_review' ? el('span', { class: 'pill review' }, 'AI 填 · 待核') : null,
          d.calc_note?.includes('节假日数据缺') ? el('span', { class: 'pill warn', title: d.calc_note }, '⚠️') : null,
        ],
        actions('deadlines', d),
        d.advisory ? 'deadline-advisory' : ''
      ) };
    }),
    ...bundle.tasks.map(t => {
      const date = t.due_on || t.plan_date || t.created_at?.slice(0, 10) || '';
      const status = { open: '未完成', done: '已完成', cancelled: '已取消' }[t.status];
      return { kind: 'task', date, sort2: t.due_time || '', search: searchable(t) + ' ' + status,
        build: () => tlItem(date, 'tl-node-task', el('span', { class: 'pill warn' }, '待办 · ' + status),
          [el('b', {}, t.title), t.priority === 'high' ? el('span', { class: 'pill crit' }, '优先') : null,
            el('div', { class: 'tl-note' }, [t.plan_date && '计划 ' + t.plan_date, t.due_on && '截止 ' + t.due_on,
              t.due_time, !t.due_on && !t.plan_date && '未排期', t.note].filter(Boolean).join(' · '))], actions('tasks', t)) };
    }),
    ...bundle.worklog.map((w) => ({ kind: 'log', search: searchable(w), date: w.worked_on, sort2: '', build: () => tlItem(w.worked_on, 'tl-node-log',
      el('span', { class: 'pill' }, '日志'),
      // AI 标签必须放进正文数组（同事件行）：tlItem 第 4 参是要展开的正文，插成独立位置参数会把
      // 正文挤到 actions 位、让 null 被展开，整页时间线崩溃（2026-10-13 真机验收抓到）。
      [w.created_by === 'ai' ? el('span', { class: 'pill acc' }, 'AI 加的') : null, w.content, w.minutes ? el('span', { class: 'tl-note' }, `（${w.minutes} 分钟）`) : null,
        w.artifacts ? el('div', { class: 'tl-note' }, `产物：${w.artifacts}`) : null], actions('worklog', w),
    ) })),
  ];
  items.sort((a, b) => (b.date + b.sort2).localeCompare(a.date + a.sort2));
  drawTimeline(items);
}

// ---- 案件文件浏览器（读写配置的案件夹）----
let curDir = '';
let seenDir = null;
let seenFiles = null;
let fileRequest = 0;
const fmtSize = n => n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';

function setFileStatus(text, live) {
  const s = document.getElementById('file-status');
  if (!s) return;
  s.textContent = text;
  s.classList.toggle('is-live', !!live);
}

// T2 可见回落提示：secure-files 判定 folder_path 失效、回落到同名目录时，API 只在该次
// 响应里带 workspace_notice。文本一律走 textContent 防 XSS；style.css 属本轮冻结区，
// 复用三皮肤 amber 提示类 .money-notice（同 --amber/--amber-line/--amber-bg token）。
function renderWorkspaceNotice(notice) {
  const prev = document.getElementById('file-workspace-notice');
  if (!notice) { prev?.remove(); return; }
  const text = '⚠ ' + notice;
  if (prev) { prev.textContent = text; return; }
  const box = document.getElementById('file-list');
  const node = el('div', { id: 'file-workspace-notice', class: 'money-notice', role: 'status' });
  node.textContent = text;
  box.before(node);
}

async function loadFiles() {
  const box = document.getElementById('file-list');
  const crumbs = document.getElementById('file-crumbs');
  let d;
  const sequence = ++fileRequest;
  try {
    d = await api(`/cases/${id}/files?dir=` + encodeURIComponent(curDir));
  } catch {
    if (sequence !== fileRequest) return;
    renderWorkspaceNotice(null);
    box.replaceChildren(el('div', { class: 'section-empty' }, '无法读取案件文件'));
    setFileStatus('未连通', false);
    return;
  }
  if (sequence !== fileRequest) return;
  if (!d.exists) {
    renderWorkspaceNotice(null);
    box.replaceChildren(el('div', { class: 'section-empty' }, '案件夹不存在'));
    crumbs.textContent = '';
    setFileStatus('无案件夹', false);
    return;
  }
  renderWorkspaceNotice(d.workspace_notice || null);
  // 面包屑
  crumbs.replaceChildren(
    el('a', { href: '#', onclick: (e) => { e.preventDefault(); curDir = ''; loadFiles(); } }, '案件根'),
    ...curDir.split('/').filter(Boolean).map((seg, i, arr) => el('span', {}, ' / ',
      el('a', { href: '#', onclick: (e) => { e.preventDefault(); curDir = arr.slice(0, i + 1).join('/'); loadFiles(); } }, seg)))
  );
  // 上传目录下拉
  const upDir = document.getElementById('up-dir');
  if (canWrite && !upDir.options.length) {
    for (const w of d.write_dirs) upDir.append(el('option', { value: w }, '→ ' + w));
  }
  const rows = [];
  for (const dir of d.dirs) {
    rows.push(el('div', { class: 'row row-dir' },
      fileIconEl(dir, true),
      el('a', { href: '#', class: 'grow', onclick: (e) => { e.preventDefault(); curDir = curDir ? curDir + '/' + dir : dir; loadFiles(); } }, dir),
      el('span', { class: 'meta nowrap' }, '目录')
    ));
  }
  // 首轮（或刚换目录）不标新：没有可比的基线
  const known = seenDir === curDir ? seenFiles : null;
  const now = new Set(d.files.map((f) => f.name));
  for (const f of d.files) {
    const rel = curDir ? curDir + '/' + f.name : f.name;
    const isNew = known && !known.has(f.name);
    rows.push(el('div', { class: 'row file-row' + (isNew ? ' row-new' : '') },
      fileIconEl(f.name),
      caseRecords.fileLinks(rel, { label: f.name, previewClass: 'grow file-name' }),
      ...(isNew ? [el('span', { class: 'chip chip-new' }, '新')] : []),
      el('span', { class: 'meta nowrap file-meta' }, fmtSize(f.size) + ' · ' + f.mtime),
      canWrite ? el('button', { class: 'btn small', type: 'button', onclick: () => caseRecords.attach(rel) }, '登记附件') : null
    ));
  }
  seenDir = curDir;
  seenFiles = now;
  box.replaceChildren(...(rows.length ? rows : [el('div', { class: 'section-empty' }, '（空目录）')]));
  const t = new Date().toTimeString().slice(0, 5);
  setFileStatus('已刷新 ' + t, false);
  return d;
}

let uploading = false;
async function uploadInto(files, dir) {
  if (!canWrite || uploading || !dir) return false;
  uploading = true;
  let complete = 0;
  try {
    for (const file of files) {
      try {
        const query = new URLSearchParams({ dir, name: file.name });
        const res = await fetch('/api/cases/' + id + '/files?' + query, {
          method: 'PUT', body: file, headers: { 'Content-Type': 'application/octet-stream' },
        });
        if (res.status === 401) { location.replace('/login.html'); return false; }
        const result = await res.json();
        if (!res.ok) throw new Error(result.error || '上传失败');
        complete++;
      } catch (error) { toast(file.name + '：' + error.message, 3200); }
    }
    if (complete) {
      toast('已上传 ' + complete + ' 份');
      curDir = dir;
      await loadFiles();
    }
    return complete === files.length;
  } finally { uploading = false; }
}

if (canWrite) document.getElementById('up-btn').addEventListener('click', async () => {
  const input = document.getElementById('up-files');
  const files = [...(input.files || [])];
  if (!files.length) { toast('先选择文件'); return; }
  if (await uploadInto(files, document.getElementById('up-dir').value)) input.value = '';
});

document.getElementById('file-refresh')?.addEventListener('click', () => loadFiles());

// 拖拽入夹：拖到文件面板 = 上传到当前上传目录
const drop = document.getElementById('file-drop');
if (canWrite && drop) {
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  let dragDepth = 0;
  drop.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    stop(e);
    dragDepth += 1;
    drop.classList.add('dropping');
  });
  drop.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    stop(e);
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    drop.classList.add('dropping');
  });
  drop.addEventListener('dragleave', (e) => {
    if (!drop.classList.contains('dropping')) return;
    stop(e);
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) drop.classList.remove('dropping');
  });
  drop.addEventListener('drop', async (e) => {
    if (!hasFiles(e)) return;
    stop(e);
    dragDepth = 0;
    drop.classList.remove('dropping');
    const files = [...(e.dataTransfer?.files || [])];
    if (files.length) await uploadInto(files, document.getElementById('up-dir').value);
  });
}

async function load() {
  try {
    bundle = await api('/cases/' + id);
  } catch (error) {
    if (error.status !== 403) throw error;
    document.title = '无权访问 · 案卷';
    document.querySelector('.case-context-header').replaceChildren(el('h1', { class: 'page-title' }, '无权访问此案件'));
    document.querySelector('.case-page').replaceChildren(el('p', { role: 'alert' }, error.message),
      el('a', { href: '/cases.html' }, '返回案件列表'));
    return false;
  }
  render();
  return true;
}
if (await load()) {
  if (canWrite) document.querySelectorAll('[data-case-write]').forEach(node => { node.hidden = false; });
  if (canAudit) document.querySelectorAll('[data-case-audit]').forEach(node => { node.hidden = false; });
  arrangeCaseLayout();
  initCaseFolds();
  initSectionNav();
  await Promise.all([loadFiles(), caseRecords.load()]);
}
