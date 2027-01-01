import { assertCaseScope, canAccessCase } from './case-scope.js';
import { identityError } from './identity-error.js';
import { isDate } from './dates.js';
import { parseMoneyToFen, fenToYuanString } from './settlement.js';
import { DEFAULT_CURRENCY, isValidCurrency } from '../../public/js/currency.js';

export const riskLevels = ['major', 'important', 'normal'];
export const closeMethods = ['', '判决', '调解', '裁定', '撤诉', '驳回', '执行终结', '其他'];
const money = ['claim_amount', 'award_amount', 'settled_amount', 'exposure_amount'];
export const nullableMetrics = [...money, 'parent_case_id'];
export const metrics = [...nullableMetrics, 'currency', 'attributed_at', 'risk_level', 'closed_on', 'close_method', 'approval_no', 'outcome_summary'];

function invalid(message) {
  throw identityError(400, 'case_metrics_invalid', message);
}

function parentId(db, user, value, self) {
  if (value === '' || value === null) return null;
  if (!['number', 'string'].includes(typeof value) || !/^[1-9]\d*$/.test(value) ||
      !Number.isSafeInteger(Number(value))) invalid('前序案件编号无效');
  const id = Number(value);
  const seen = new Set([self]);
  const lookup = db.prepare('SELECT id,parent_case_id,subsidiary,department FROM cases WHERE id=?');
  for (let next = id; next; ) {
    if (seen.has(next)) invalid('前序案件不能指向自身或形成循环');
    seen.add(next);
    const row = lookup.get(next);
    if (!row) invalid('前序案件不存在');
    if (next === id) assertCaseScope(user, row);
    next = row.parent_case_id;
  }
  return id;
}

export function caseMetrics(db, user, input, self) {
  const values = {};
  for (const key of metrics) {
    if (!Object.hasOwn(input, key)) continue;
    const v = input[key];
    if (money.includes(key)) {
      if (Object.hasOwn(input, key.replace(/_amount$/, '_items'))) continue;
      let fen = null;
      if (v !== null && v !== '') {
        if (typeof v !== 'string' || v.length > 18) invalid('请填写非负金额，最多两位小数');
        try { fen = parseMoneyToFen(v); } catch (e) { invalid(e.message); }
        if (fen < 0) invalid('金额不能为负数');
      }
      values[key + '_fen'] = fen;
    } else if (key === 'parent_case_id') {
      values[key] = parentId(db, user, v, self);
    } else if (key === 'currency') {
      if (!isValidCurrency(v)) invalid('币种无效');
      values[key] = v;
    } else {
      if (key === 'risk_level' && !riskLevels.includes(v)) invalid('风险等级无效');
      if (key === 'attributed_at' && v !== '' && !isDate(v)) invalid('案件归属时间须为有效的 YYYY-MM-DD');
      if (key === 'closed_on' && v && !isDate(v)) invalid('结案日期无效');
      if (key === 'close_method' && !closeMethods.includes(v)) invalid('结案方式无效');
      const summary = key === 'outcome_summary';
      if (!v.isWellFormed() || /\p{Cc}/u.test(summary ? v.replaceAll('\n', '') : v)
          || [...v.trim()].length > (summary ? 1000 : 80)) invalid('文本过长或包含控制字符');
      values[key] = v.trim();
    }
  }
  return values;
}

export function projectAmounts(row) {
  row.currency = row.currency || DEFAULT_CURRENCY;
  for (const key of money) {
    const fen = row[key + '_fen'];
    row[key] = fen == null ? '' : fenToYuanString(fen);
  }
  return row;
}

export function relatedCases(db, user, row) {
  const rows = db.prepare('SELECT id,name,case_no,procedure,status,subsidiary,department FROM cases WHERE id=? OR parent_case_id=? ORDER BY id')
    .all(row.parent_case_id, row.id).filter(other => canAccessCase(user, other));
  return { parent: rows.find(other => other.id === row.parent_case_id) ?? null,
    children: rows.filter(other => other.id !== row.parent_case_id) };
}
