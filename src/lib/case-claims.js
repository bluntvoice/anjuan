import { CURRENCY_CODES, DEFAULT_CURRENCY, isValidCurrency } from '../../public/js/currency.js';
import { identityError } from './identity-error.js';
import { parseMoneyToFen, fenToYuanString } from './settlement.js';

const financeKinds = ['award', 'settled', 'exposure'];
const dispositionKinds = ['judgment', 'mediation', 'ruling'];
const itemKinds = ['claim', ...financeKinds, ...dispositionKinds];
export const claimFields = ['claims', ...itemKinds.map(kind => kind + '_items')];

function invalid(message) {
  throw identityError(400, 'case_claim_invalid', message);
}

function text(value, limit, multiline = false) {
  if (typeof value !== 'string' || !value.isWellFormed()) invalid('诉讼请求、裁判结果或名目格式无效');
  const normalized = multiline ? value.replaceAll('\r\n', '\n') : value;
  if (/\p{Cc}/u.test(multiline ? normalized.replaceAll('\n', '') : normalized)
      || [...normalized.trim()].length > limit) invalid('诉讼请求、裁判结果或名目过长或包含控制字符');
  return normalized.trim();
}

function amountRow(item) {
  if (!isValidCurrency(item?.currency)) invalid('金额币种无效');
  if (typeof item.amount !== 'string' || item.amount.length > 18) invalid('请填写金额，最多两位小数。');
  let amount_fen;
  try { amount_fen = parseMoneyToFen(item.amount); } catch (error) { invalid(error.message); }
  if (amount_fen < 0) invalid('金额不能为负数');
  return { currency: item.currency, amount_fen, label: text(item.label === undefined ? '' : item.label, 80) };
}

function totals(items) {
  const sums = new Map();
  for (const { currency, amount_fen } of items) {
    const sum = (sums.get(currency) ?? 0n) + BigInt(amount_fen);
    if (sum > BigInt(Number.MAX_SAFE_INTEGER)) invalid(currency + ' 金额合计超出安全整数范围');
    sums.set(currency, sum);
  }
  return Object.fromEntries(CURRENCY_CODES.filter(code => sums.has(code)).map(code => [code, String(sums.get(code))]));
}

// 在案件事务内生成明细及兼容字段。未提交的数组保持原状。
export function prepareClaims(db, input, values, current) {
  for (const key of claimFields) {
    if (key in input && (!Array.isArray(input[key]) || input[key].length > 100)) invalid('诉讼请求、裁判结果和金额须为最多 100 项的数组');
  }
  const contents = rows => rows.map(item => text(typeof item === 'string' ? item : item?.content, 1000, true)).filter(Boolean);
  const claims = input.claims && contents(input.claims);
  const dispositions = {};
  for (const kind of dispositionKinds) {
    const key = kind + '_items';
    if (key in input) dispositions[kind] = contents(input[key]);
  }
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
  // 标的额可能确定新的主币种，其他金额只能跟随最终主币种计算兼容列。
  const currency = values.currency || current?.currency || DEFAULT_CURRENCY;
  const finance = {};
  for (const kind of financeKinds) {
    const key = kind + '_items', scalar = kind + '_amount', fen = scalar + '_fen';
    if (key in input) {
      finance[kind] = input[key].map(amountRow);
    } else if (scalar in input) {
      finance[kind] = values[fen] == null ? [] : [{ currency, amount_fen: values[fen], label: '' }];
    } else if (current && currency !== current.currency) {
      const rows = db.prepare('SELECT currency,amount_fen,label FROM case_amount_items WHERE case_id=? AND kind=? ORDER BY sort_order,id')
        .all(current.id, kind);
      if (rows.length && rows.every(row => row.currency === current.currency)) {
        finance[kind] = rows.map(row => ({ ...row, currency }));
      } else if (!rows.length && current[fen] != null) {
        finance[kind] = [{ currency, amount_fen: current[fen], label: '' }];
      } else {
        // 保留独立外币和混合明细的原币、编号及录入时间。
        values[fen] = totals(rows)[currency] ?? null;
        continue;
      }
    } else continue;
    values[fen] = totals(finance[kind])[currency] ?? null;
  }
  return { claims, dispositions, items, finance };
}

export function replaceClaims(db, id, { claims, dispositions, items, finance }) {
  if (claims) {
    db.prepare('DELETE FROM case_claims WHERE case_id=?').run(id);
    const insert = db.prepare('INSERT INTO case_claims(case_id,sort_order,content) VALUES(?,?,?)');
    claims.forEach((content, i) => insert.run(id, i + 1, content));
  }
  for (const [kind, rows] of Object.entries(dispositions)) {
    db.prepare('DELETE FROM case_disposition_items WHERE case_id=? AND kind=?').run(id, kind);
    const insert = db.prepare('INSERT INTO case_disposition_items(case_id,kind,sort_order,content) VALUES(?,?,?,?)');
    rows.forEach((content, i) => insert.run(id, kind, i + 1, content));
  }
  if (items) {
    db.prepare('DELETE FROM case_claim_amounts WHERE case_id=?').run(id);
    const insert = db.prepare('INSERT INTO case_claim_amounts(case_id,sort_order,currency,amount_fen,label) VALUES(?,?,?,?,?)');
    items.forEach((item, i) => insert.run(id, i + 1, item.currency, item.amount_fen, item.label));
  }
  for (const [kind, rows] of Object.entries(finance)) {
    db.prepare('DELETE FROM case_amount_items WHERE case_id=? AND kind=?').run(id, kind);
    const insert = db.prepare('INSERT INTO case_amount_items(case_id,kind,sort_order,currency,amount_fen,label) VALUES(?,?,?,?,?,?)');
    rows.forEach((item, i) => insert.run(id, kind, i + 1, item.currency, item.amount_fen, item.label));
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
    for (const kind of itemKinds) c[kind + '_items'] = [];
  }
  for (const { case_id, kind, ...item } of db.prepare('SELECT case_id,kind,id,sort_order,content FROM case_disposition_items' + where).iterate(ids)) {
    cases.get(case_id)[kind + '_items'].push(item);
  }
  for (const { case_id, ...claim } of db.prepare('SELECT case_id,id,sort_order,content FROM case_claims' + where).iterate(ids)) {
    cases.get(case_id).claims.push(claim);
  }
  for (const { case_id, ...item } of db.prepare('SELECT case_id,id,sort_order,currency,amount_fen,label FROM case_claim_amounts' + where).iterate(ids)) {
    cases.get(case_id).claim_items.push({ ...item, amount: fenToYuanString(item.amount_fen) });
  }
  for (const { case_id, kind, ...item } of db.prepare('SELECT case_id,kind,id,sort_order,currency,amount_fen,label FROM case_amount_items' + where).iterate(ids)) {
    cases.get(case_id)[kind + '_items'].push({ ...item, amount: fenToYuanString(item.amount_fen) });
  }
  for (const c of rows) {
    for (const kind of ['claim', ...financeKinds]) {
      const items = c[kind + '_items'], fen = c[kind + '_amount_fen'];
      c[kind + '_by_currency'] = items.length ? totals(items)
        : fen == null ? {} : { [c.currency || DEFAULT_CURRENCY]: String(fen) };
    }
  }
  return rows;
}
