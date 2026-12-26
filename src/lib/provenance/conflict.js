// SPDX-License-Identifier: AGPL-3.0-only
// Copyright © 2026 缪奇川
// 改编自 MiaoQichuan/new-litigation-visualization v3.1.0
// 2026-12-26 修改，移植为案卷 Node.js ESM 模块。

const STMT_HINT = /诉称|辩称|答辩|质证|拟证明|陈述|主张|代理意见|申请书/;

function lastDay(month) {
  const [year, number] = month.split('-').map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][number - 1];
}

export function isValidDateString(s) {
  if (typeof s !== 'string' || !/^(?!0000)\d{4}-(?:0[1-9]|1[0-2])(?:-\d{2})?$/.test(s)) return false;
  if (s.length === 7) return true;
  const day = Number(s.slice(8));
  return day >= 1 && day <= lastDay(s);
}

function precision(rec) {
  const start = rec.date_start ?? rec.s;
  return rec.date_precision ?? rec.precision ?? rec.p ?? (start == null ? 'none' : start.length === 7 ? 'month' : 'day');
}

// 同时接受 V8 的 p/s/e 及案卷的 date_precision/date_start/date_end。
// 日期采用 ISO 字符串闭区间，合法日可直接比较，避免时区换算。
export function dateInterval(rec) {
  const p = precision(rec);
  const start = rec.date_start ?? rec.s;
  const end = rec.date_end ?? rec.e;
  if (p === 'none') {
    if (start || end) throw new RangeError('填写日期时请选择对应的日期精度');
    return null;
  }
  if (!isValidDateString(start) || (p !== 'month' && start.length !== 10)) {
    throw new RangeError('无效的起始日期：' + start);
  }
  if (end && (!isValidDateString(end) || end < start)) throw new RangeError('无效或早于起日的止日：' + end);
  if (p === 'day') return [start, start];
  if (p === 'month') {
    const month = start.slice(0, 7);
    return [month + '-01', month + '-' + lastDay(month)];
  }
  if (p === 'approx' && !end) return [start, start];
  if (!['range', 'arange', 'approx'].includes(p)) throw new RangeError('未知的日期精度：' + p);
  if (!isValidDateString(end) || end.length !== 10 || end < start) throw new RangeError('无效或早于起日的止日：' + end);
  return [start, end];
}

function amountFen(value) {
  if (value == null) return null;
  if (typeof value === 'bigint' || Number.isSafeInteger(value) || (typeof value === 'string' && /^-?\d+$/.test(value))) {
    return BigInt(value);
  }
  throw new TypeError('金额必须是整数分，大额请传十进制整数字符串或 BigInt');
}

function statement(rec, material) {
  if (typeof rec.stmt === 'boolean') return rec.stmt;
  return material?.kind === 'statement'
    || STMT_HINT.test((rec.location ?? rec.loc ?? '') + ' ' + (rec.quote ?? rec.q ?? '').slice(0, 8));
}

export function deriveFactState(fact, sources, decision = {}, materialsById = {}) {
  const live = sources.map((rec) => {
    const key = rec.material_id ?? rec.d;
    const material = materialsById instanceof Map ? materialsById.get(key) : materialsById[key];
    return {
      id: rec.id ?? rec.rid, p: precision(rec), iv: dateInterval(rec), fen: amountFen(rec.amount_fen),
      loose: rec.loose, stmt: statement(rec, material),
      primary: ['record', 'edata'].includes(material?.kind) && !rec.inf,
    };
  });
  const dated = live.filter((r) => r.iv);
  const strict = dated.filter((r) => !r.loose);
  const range = fact.kind === 'range';
  let datesDiffer = false;
  let displayDate = null;
  if (strict.length) {
    let [lo, hi] = strict[0].iv;
    for (const { iv: [start, end] } of strict) {
      if (range) {
        if (start !== lo || end !== hi) datesDiffer = true;
      } else {
        if (start > lo) lo = start;
        if (end < hi) hi = end;
      }
    }
    if (lo > hi) datesDiffer = true;
    if (!datesDiffer) {
      let p = 'approx';
      // 区间收敛到同一天也不能把仅有的大致记载升格为精确日期。
      if (strict.every(r => ['approx', 'arange'].includes(r.p))) {
        p = range || strict.every(r => r.p === 'arange') ? 'arange' : 'approx';
      } else if (range) p = 'range';
      else if (lo === hi) p = 'day';
      else if (strict.some((r) => r.p === 'month')) p = 'month';
      displayDate = { lo, hi, p };
    }
  } else if (dated.length) {
    const [lo, hi] = dated[0].iv;
    displayDate = { lo, hi, p: range ? 'arange' : 'approx' };
  }

  const values = [...new Set(live.map((r) => r.fen).filter((v) => v !== null))];
  const adopted = live.find((r) => r.id != null && r.id === decision?.adopted_source_id && (r.iv || r.fen !== null));
  if (adopted) {
    const p = range ? (['approx', 'arange'].includes(adopted.p) ? 'arange' : 'range') : adopted.p;
    displayDate = adopted.iv ? { lo: adopted.iv[0], hi: adopted.iv[1], p } : null;
  }
  // 计划差异或拆分可以解除冲突，但不能替律师从多个值中选一个。
  const resolved = !!adopted || ['planned', 'split'].includes(decision?.conflict_resolution);
  const dateConflict = datesDiffer && !resolved;
  const amountConflict = values.length > 1 && !resolved;
  const used = adopted ? [adopted] : strict.length ? strict : dated;
  return {
    dateConflict, amountConflict, anyConflict: dateConflict || amountConflict,
    wasConflict: datesDiffer || values.length > 1,
    stmtOnly: fact.t !== 'filing' && live.length > 0 && live.every((r) => r.stmt),
    undated: dated.length === 0,
    certain: !dateConflict && ['day', 'range'].includes(displayDate?.p) && used.some((r) => r.primary),
    displayDate, displayAmountFen: adopted?.fen ?? (values.length === 1 ? values[0] : null),
    reviewStatus: decision?.review_status || 'todo',
  };
}
