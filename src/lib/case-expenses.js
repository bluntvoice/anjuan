import { db, audit } from '../db.js';
import { identityError } from './identity-service.js';
import { assertCaseWriteActor, requireVersion } from './phase2-access.js';
import { fenToYuanString, parseMoneyToFen } from './settlement.js';
import { DEFAULT_CURRENCY, isValidCurrency, sortCurrencyCodes } from '../../public/js/currency.js';

const KINDS = new Set(['litigation', 'preservation', 'preservation_bond', 'other']);
const STATUSES = new Set(['unpaid', 'paid']);

function view({ amount_fen, currency, ...row }) {
  return { ...row, currency: currency || DEFAULT_CURRENCY, amount: fenToYuanString(amount_fen) };
}

function serializeBucket(map) {
  const out = {};
  for (const code of sortCurrencyCodes(map.keys())) {
    const val = map.get(code);
    if (val > 0n) out[code] = String(val);
  }
  return out;
}

export function listCaseExpenses(caseId) {
  const rows = db.prepare('SELECT * FROM case_expenses WHERE case_id=? ORDER BY id DESC').all(caseId);
  const totals = { unpaid: 0n, paid: 0n };
  const byCurrency = { unpaid: new Map(), paid: new Map() };
  for (const row of rows) {
    const fen = BigInt(row.amount_fen);
    const code = row.currency || DEFAULT_CURRENCY;
    totals[row.status] += fen;
    byCurrency[row.status].set(code, (byCurrency[row.status].get(code) ?? 0n) + fen);
  }
  return {
    items: rows.map(view),
    totals: { unpaid_fen: String(totals.unpaid), paid_fen: String(totals.paid) },
    totals_by_currency: {
      unpaid: serializeBucket(byCurrency.unpaid),
      paid: serializeBucket(byCurrency.paid),
    },
  };
}

export function saveCaseExpense(caseId, expenseId, input, actor) {
  assertCaseWriteActor(actor, true);
  const existing = expenseId === null ? null :
    db.prepare('SELECT * FROM case_expenses WHERE case_id=? AND id=?').get(caseId, expenseId);
  if (expenseId !== null && !existing) throw identityError(404, 'expense_not_found', '案件费用不存在');
  if (existing) requireVersion(input.version, existing);
  if (!KINDS.has(input.kind)) throw identityError(400, 'expense_kind_invalid', '费用类型不正确');
  if (!STATUSES.has(input.status)) throw identityError(400, 'expense_status_invalid', '付款状态不正确');
  let currency;
  if (input.currency !== undefined && input.currency !== '') {
    if (!isValidCurrency(input.currency)) throw identityError(400, 'expense_currency_invalid', '币种不正确');
    currency = input.currency;
  } else if (existing) {
    currency = existing.currency || DEFAULT_CURRENCY;
  } else {
    const parentCase = db.prepare('SELECT currency FROM cases WHERE id=?').get(caseId);
    currency = parentCase?.currency || DEFAULT_CURRENCY;
  }
  const title = input.name ?? '';
  const note = input.note ?? '';
  if (typeof title !== 'string' || typeof note !== 'string') {
    throw identityError(400, 'expense_text_invalid', '费用名称或备注不符合要求');
  }
  const name = title.trim();
  if (name.length > 120 || note.length > 4000 || (input.kind !== 'other' && name) ||
      name.includes('\0') || note.includes('\0')) {
    throw identityError(400, 'expense_text_invalid', '费用名称或备注不符合要求');
  }
  let amountFen;
  try {
    if (typeof input.amount !== 'string') throw new TypeError('费用金额须为十进制字符串');
    amountFen = parseMoneyToFen(input.amount);
    if (amountFen < 0) throw new RangeError('费用金额须为非负数');
  } catch (error) {
    throw identityError(400, 'expense_amount_invalid', error.message);
  }

  const values = [input.kind, name, amountFen, currency, input.status, note];
  const row = existing
    ? db.prepare(`UPDATE case_expenses SET kind=?,name=?,amount_fen=?,currency=?,status=?,note=?,
        updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),version=version+1
        WHERE case_id=? AND id=? RETURNING *`).get(...values, caseId, expenseId)
    : db.prepare(`INSERT INTO case_expenses(kind,name,amount_fen,currency,status,note,case_id)
        VALUES(?,?,?,?,?,?,?) RETURNING *`).get(...values, caseId);
  audit(actor, existing ? 'update' : 'create', 'case-expense', row.id, '');
  return view(row);
}
