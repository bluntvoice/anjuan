import { overviewModel } from '../../public/js/overview-model.js';
import { caseScopeSql, isGlobalScope } from './case-scope.js';
import { attachClaims } from './case-claims.js';
import { projectAmounts } from './case-metrics.js';
import { todayCN } from './dates.js';
import { identityError } from './identity-error.js';
import { eventLabel } from './vocab.js';

const model = overviewModel();
const timelineSources = [
  ['events', 'event', 'occurred_on'], ['deadlines', 'deadline', 'due_on'],
  ['tasks', 'task', 'due_on'], ['worklog', 'log', 'worked_on'],
];

export function caseOverview(db, user, filters = {}, { fx = { enabled: false } } = {}) {
  const selected = {};
  for (const key of [...Object.keys(model.dimensions), 'q']) {
    if (!Object.hasOwn(filters, key)) continue;
    const value = filters[key];
    if (typeof value !== 'string' || (key === 'year' && !/^\d{4}$/.test(value))) {
      throw identityError(400, 'filter_invalid', '统计筛选条件无效');
    }
    selected[key] = value;
  }
  const today = todayCN();
  const year = selected.year || today.slice(0, 4);
  const { clause, params } = caseScopeSql(user, 'c');
  const query = sql => db.prepare(sql + ' WHERE ' + clause).iterate(...params);
  const cases = new Map();
  for (const row of attachClaims(db, [...query('SELECT c.* FROM cases c')])) {
    if (!model.matches(row, selected)) continue;
    delete row.legalrag_url;
    delete row.folder_path;
    cases.set(row.id, Object.assign(projectAmounts(row), {
      lawyer_fee_payable_fen: '0', lawyer_fee_paid_fen: '0', lawyer_fee_unpaid_fen: '0',
      lawyer_fee_payable_by_currency: {}, lawyer_fee_paid_by_currency: {}, lawyer_fee_unpaid_by_currency: {},
      expense_total_fen: '0', expense_paid_fen: '0', expense_unpaid_fen: '0',
      expense_total_by_currency: {}, expense_paid_by_currency: {}, expense_unpaid_by_currency: {},
      deadlines_due_total: 0, deadlines_on_time: 0, pending_deadlines: 0, open_tasks: 0, next_due: '',
      event_count: 0, deadline_count: 0, task_count: 0, log_count: 0, timeline: [],
    }));
  }
  for (const [source, prefix, total] of [
    ['fee_items f ON f.case_id=c.id JOIN phase2_fee_terms t ON t.fee_id=f.id', 'lawyer_fee_', 'payable'],
    ['case_expenses f ON f.case_id=c.id', 'expense_', 'total'],
  ]) {
    const amount = total === 'total' ? 'f.amount_fen' : 't.payable_fen';
    for (const f of query(`SELECT f.case_id,f.status,f.currency,${amount} AS fen FROM cases c JOIN ${source}`)) {
      const c = cases.get(f.case_id);
      if (!c) continue;
      const code = f.currency || 'CNY';
      const val = BigInt(f.fen);
      for (const k of [prefix + total + '_fen', prefix + f.status + '_fen']) {
        c[k] = String(BigInt(c[k]) + val);
      }
      if (val > 0n) {
        for (const mk of [prefix + total + '_by_currency', prefix + f.status + '_by_currency']) {
          c[mk][code] = String(BigInt(c[mk][code] ?? 0) + val);
        }
      }
    }
  }
  for (const [table, kind, dateKey] of timelineSources) {
    for (const r of query('SELECT r.* FROM cases c JOIN ' + table + ' r ON r.case_id=c.id')) {
      const c = cases.get(r.case_id);
      if (!c) continue;
      if (kind === 'task' && r.status === 'dropped') r.status = 'cancelled';
      if (kind === 'task' && r.status === 'open') c.open_tasks++;
      if (kind === 'deadline' && !r.advisory && r.status !== 'waived') {
        if (r.status === 'pending') {
          c.pending_deadlines++;
          if (!c.next_due || r.due_on < c.next_due) c.next_due = r.due_on;
        }
        if (r.status !== 'pending' || r.due_on < today) {
          c.deadlines_due_total++;
          if (r.status === 'done' && r.done_at && r.done_at.slice(0, 10) <= r.due_on) c.deadlines_on_time++;
        }
      }
      c[kind + '_count']++;
      const date = r[dateKey] || r.plan_date || r.created_at.slice(0, 10);
      const time = r.occurred_time || r.due_time || '';
      const title = kind === 'event' ? eventLabel[r.type] || r.type : r.title || r.name || r.content;
      c.timeline.push({ ...r, kind, date, time, title });
    }
  }
  const rows = [...cases.values()];
  for (const c of rows) {
    if (!cases.has(c.parent_case_id)) c.parent_case_id = null;
    c.timeline.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time) || a.id - b.id);
  }
  const scope_label = isGlobalScope(user) ? '全集团（全部案件）' : '限定范围：' +
    [user.scope_subsidiary && '分子公司 · ' + user.scope_subsidiary, user.scope_department && '部门 · ' + user.scope_department]
      .filter(Boolean).join(' / ');
  return { scope_label, today, year, filters: selected, fx, ...model.aggregate(rows, year, fx), cases: rows };
}

export function overviewCsv(data) {
  const escape = value => {
    const safe = /^[\s\uFEFF]*[=+@\-＝＋＠－]|^[\t\r\n]/u.test(value) ? "'" + value : value;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  const bucketKey = {
    lawyer_fee_payable_fen: 'lawyer_fee_payable_by_currency',
    lawyer_fee_paid_fen: 'lawyer_fee_paid_by_currency',
    lawyer_fee_unpaid_fen: 'lawyer_fee_unpaid_by_currency',
    expense_total_fen: 'expense_total_by_currency',
    expense_paid_fen: 'expense_paid_by_currency',
    expense_unpaid_fen: 'expense_unpaid_by_currency',
  };
  const formatCell = (c, key) => {
    if (key.endsWith('_amount_fen')) {
      const bucket = model.amountBucket(c, key);
      const codes = model.sortCodes(Object.keys(bucket));
      if (codes.length > 1 || (codes.length && codes[0] !== (c.currency || 'CNY'))) {
        return codes.map(code => code + ' ' + model.yuan(bucket[code])).join(' + ');
      }
      return codes.length ? model.yuan(bucket[codes[0]]) : '';
    }
    const bk = bucketKey[key];
    if (bk && c[bk]) {
      const entries = model.sortCodes(Object.keys(c[bk])).filter(code => BigInt(c[bk][code] ?? 0) > 0n);
      if (entries.length > 1 || (entries.length === 1 && entries[0] !== (c.currency || 'CNY'))) {
        return entries.map(code => code + ' ' + model.yuan(c[bk][code])).join(' + ');
      }
    }
    return model.display(key, c[key]);
  };
  const headers = Object.entries(model.columns);
  const rows = [headers.map(([key, label]) => label + (key.endsWith('_fen') ? '（原币）' : '')),
    ...data.cases.map(c => headers.map(([key]) => formatCell(c, key)))];
  return '\uFEFF' + rows.map(row => row.map(escape).join(',')).join('\r\n') + '\r\n';
}
