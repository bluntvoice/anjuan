import { CURRENCY_CODES, DEFAULT_CURRENCY, isValidCurrency } from '../../public/js/currency.js';
import { identityError } from './identity-error.js';
import { parseMoneyToFen, fenToYuanString } from './settlement.js';

export const claimFields = ['claims', 'claim_items'];

function invalid(message) {
  throw identityError(400, 'case_claim_invalid', message);
}

function text(value, limit, multiline = false) {
  if (typeof value !== 'string' || !value.isWellFormed()) invalid('诉讼请求或名目格式无效');
  const normalized = multiline ? value.replaceAll('\r\n', '\n') : value;
  if (/\p{Cc}/u.test(multiline ? normalized.replaceAll('\n', '') : normalized)
      || [...normalized.trim()].length > limit) invalid('诉讼请求或名目过长或包含控制字符');
  return normalized.trim();
}

function amountRow(item) {
  if (!isValidCurrency(item?.currency)) invalid('标的额币种无效');
  if (typeof item.amount !== 'string' || item.amount.length > 18) invalid('请填写标的额，最多两位小数');
  let amount_fen;
  try { amount_fen = parseMoneyToFen(item.amount); } catch (error) { invalid(error.message); }
  if (amount_fen < 0) invalid('标的额不能为负数');
  return { currency: item.currency, amount_fen, label: text(item.label === undefined ? '' : item.label, 80) };
}

function totals(items) {
  const sums = new Map();
  for (const { currency, amount_fen } of items) {
    const sum = (sums.get(currency) ?? 0n) + BigInt(amount_fen);
    if (sum > BigInt(Number.MAX_SAFE_INTEGER)) invalid(currency + ' 标的额合计超出安全整数范围');
    sums.set(currency, sum);
  }
  return Object.fromEntries(CURRENCY_CODES.filter(code => sums.has(code)).map(code => [code, String(sums.get(code))]));
}

// 在案件事务内生成明细及兼容字段。未提交的数组保持原状。
export function prepareClaims(db, input, values, current) {
  for (const key of claimFields) {
    if (key in input && (!Array.isArray(input[key]) || input[key].length > 100)) invalid('诉讼请求和标的额须为最多 100 项的数组');
  }
  const claims = input.claims?.map(item => text(typeof item === 'string' ? item : item?.content, 1000, true)).filter(Boolean);
  let items;
  if ('claim_items' in input) {
    items = input.claim_items.map(amountRow);
    const sums = totals(items);
    if (items.length) {
      if (!Object.hasOwn(sums, values.currency)) values.currency = items[0].currency;
      values.claim_amount_fen = Number(sums[values.currency]);
    } else values.claim_amount_fen = null;
  } else if ('claim_amount' in input) {
    items = values.claim_amount_fen == null ? [] : [{
      currency: values.currency || current?.currency || DEFAULT_CURRENCY, amount_fen: values.claim_amount_fen, label: '',
    }];
  } else if (current && values.currency && values.currency !== current.currency) {
    const rows = db.prepare('SELECT currency,amount_fen,label FROM case_claim_amounts WHERE case_id=? ORDER BY sort_order,id').all(current.id);
    const sums = totals(rows);
    if (Object.keys(sums).length === 1) {
      items = rows.map(row => ({ ...row, currency: values.currency }));
    } else if (rows.length) {
      // 多币种仅切换主币种，保留各笔原币，不把旧主币种金额套上新币种。
      values.claim_amount_fen = Object.hasOwn(sums, values.currency) ? Number(sums[values.currency]) : null;
    } else if (current.claim_amount_fen != null) {
      items = [{ currency: values.currency, amount_fen: current.claim_amount_fen, label: '' }];
    }
  }
  return { claims, items };
}

export function replaceClaims(db, id, { claims, items }) {
  if (claims) {
    db.prepare('DELETE FROM case_claims WHERE case_id=?').run(id);
    const insert = db.prepare('INSERT INTO case_claims(case_id,sort_order,content) VALUES(?,?,?)');
    claims.forEach((content, i) => insert.run(id, i + 1, content));
  }
  if (items) {
    db.prepare('DELETE FROM case_claim_amounts WHERE case_id=?').run(id);
    const insert = db.prepare('INSERT INTO case_claim_amounts(case_id,sort_order,currency,amount_fen,label) VALUES(?,?,?,?,?)');
    items.forEach((item, i) => insert.run(id, i + 1, item.currency, item.amount_fen, item.label));
  }
}

// 只批量读取调用方已通过行级权限筛选的案件。
export function attachClaims(db, rows) {
  if (!rows.length) return rows;
  const cases = new Map(rows.map(c => [c.id, c]));
  const ids = JSON.stringify([...cases.keys()]);
  const where = ' WHERE case_id IN (SELECT value FROM json_each(?)) ORDER BY case_id,sort_order,id';
  for (const c of rows) {
    c.claims = [];
    c.claim_items = [];
  }
  for (const { case_id, ...claim } of db.prepare('SELECT case_id,id,sort_order,content FROM case_claims' + where).iterate(ids)) {
    cases.get(case_id).claims.push(claim);
  }
  for (const { case_id, ...item } of db.prepare('SELECT case_id,id,sort_order,currency,amount_fen,label FROM case_claim_amounts' + where).iterate(ids)) {
    cases.get(case_id).claim_items.push({ ...item, amount: fenToYuanString(item.amount_fen) });
  }
  for (const c of rows) {
    c.claim_by_currency = c.claim_items.length ? totals(c.claim_items)
      : c.claim_amount_fen == null ? {} : { [c.currency || DEFAULT_CURRENCY]: String(c.claim_amount_fen) };
  }
  return rows;
}
