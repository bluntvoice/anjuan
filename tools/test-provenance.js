// SPDX-License-Identifier: AGPL-3.0-only
// Copyright © 2026 缪奇川
// 改编自 MiaoQichuan/new-litigation-visualization v3.1.0
// 2026-12-26 修改，移植为案卷 Node.js ESM 模块。

import assert from 'node:assert/strict';
import {
  normalizeNfkc, stripWhitespace, stripWithMap, stripPunctuation, findQuoteInLines, isSubsequence,
  checkRawDateInLines, alignOmitted, shortHits, keyHits, reviewOmission, checkLoadedTitle,
  isValidDateString, dateInterval, deriveFactState, verifyFactSource,
} from '../src/lib/provenance/index.js';

assert.equal(normalizeNfkc('  ＡＢ　１２\n  元'), 'AB 12 元');
assert.equal(stripWhitespace('甲\t 乙\n丙'), '甲乙丙');
assert.deepEqual(stripWithMap('甲 \n乙'), { compact: '甲乙', indexMap: [0, 3] });
assert.equal(stripPunctuation('甲，“乙” — 「丙」！'), '甲乙丙');

const lines = ['前言Ａ　公司', '甲方Ａ公司支付', '１００ 元。', '尾注A公司'];
assert.deepEqual(findQuoteInLines(lines, 'A公司'), {
  found: true, exact: true, lineNo: 4, endLineNo: 4, matchedText: 'A公司',
});
assert.deepEqual(findQuoteInLines(lines, '100元'), {
  found: true, exact: false, lineNo: 3, endLineNo: 3, matchedText: '１００ 元',
});
assert.deepEqual(findQuoteInLines(lines, 'A 公司支付100元'), {
  found: true, exact: false, lineNo: 2, endLineNo: 3, matchedText: 'Ａ公司支付\n１００ 元',
});
assert.equal(findQuoteInLines(['前㍿后'], '株式会社').matchedText, '㍿');
assert.deepEqual(findQuoteInLines(['前㍿后'], '株式'), { found: false });
assert.deepEqual(findQuoteInLines(['甲', '乙', '丙'], '甲乙丙'), { found: false });
assert.deepEqual(findQuoteInLines(lines, ' '), { found: false });
assert.deepEqual(findQuoteInLines(lines, '甲方支付100元'), { found: false });
assert.ok(isSubsequence('𠮷 收款', '𠮷公司已收 款'));
for (const changed of ['甲付款', '甲已收款了', '款甲收']) {
  assert.equal(isSubsequence(changed, '甲已收款'), false);
  assert.equal(alignOmitted(changed, '甲已收款'), null);
}
assert.deepEqual(alignOmitted('公司付款', '甲公司致函乙 公司付款'), [
  { start: 0, end: 6, text: '甲公司致函乙' },
]);
assert.deepEqual(alignOmitted('甲乙', '𠮷甲 未乙。'), [
  { start: 0, end: 1, text: '𠮷' }, { start: 2, end: 3, text: '未' }, { start: 4, end: 5, text: '。' },
]);
assert.deepEqual(alignOmitted('', '甲'), [{ start: 0, end: 1, text: '甲' }]);
assert.equal(reviewOmission({ shown: '已付', source: '未付' }).level, 'block');
const dropped = (text) => reviewOmission({ shown: '甲认可', source: '甲' + text + '认可' });
for (const text of ['未', '不予', '部分', '原告主张', '及', '0', '并未', '仅', '与', '称']) {
  assert.equal(dropped(text).level, 'review', text);
}
for (const text of ['不动产', '名称', '简称', '无锡']) assert.equal(dropped(text).level, 'pass', text);
assert.deepEqual(shortHits('，０。'), [['数字被删', '０']]);
for (const text of ['工程款', '付款条件', '担保', '质保期', '除非', '验收', '违约金',
  '壹拾万元', '3.5%', '５％', '2‰', '30美元', '1,000港元', '4欧元']) {
  assert.equal(dropped(text).level, 'review', text);
}
assert.deepEqual(keyHits('担保，付款付款'), [['担保', '担保'], ['付款条件', '付款']]);
const dates = { shown: '签约', source: '3月1日签约，3月8日', shownDates: ['3月1日'] };
assert.deepEqual(reviewOmission(dates).hits, [['期限', '3月8日']]);
assert.equal(reviewOmission({ ...dates, shownDates: ['3月1日', '3月8日'] }).level, 'pass');
assert.equal(reviewOmission({ ...dates, shownDates: ['3月1日至3月8日'] }).level, 'pass');
assert.equal(checkLoadedTitle('被告恶意违约').length, 2);
assert.deepEqual(checkLoadedTitle('原告称「恶意违约」'), []);
assert.equal(checkLoadedTitle('𠮷'.repeat(22)).length, 0);
assert.equal(checkLoadedTitle('𠮷'.repeat(23)).length, 1);

const datedLines = ['3月1日签约', '3月8日交货'];
const rawDate = '3月1日至3月8日（共七天）';
assert.ok(checkRawDateInLines(datedLines, rawDate, datedLines[0], [datedLines[1]]));
assert.equal(checkRawDateInLines(datedLines, rawDate, datedLines[0]), false);
assert.equal(checkRawDateInLines(datedLines, rawDate, datedLines[0], ['3月8日付款']), false);
assert.equal(checkRawDateInLines(datedLines, '3月8日', datedLines[0]), false);
const verify = (quote, source = {}, factTitle = '') => verifyFactSource({ factTitle, source: { quote, ...source }, material: { lines: datedLines } });
assert.equal(verify(datedLines[0], { rawDate, extraQuotes: [datedLines[1]] }).level, 'pass');
assert.equal(verify(datedLines[0], { rawDate }).level, 'block');
assert.equal(verify(datedLines[0], { extraQuotes: ['伪造'] }).level, 'block');
assert.equal(verify(datedLines[0], { shown: '订约' }).level, 'block');
assert.equal(verify(datedLines[0], { shown: '签约', rawDate: '3月1日' }, '恶意签约').level, 'review');
assert.equal(verify(datedLines[0], { p: 'day', s: '2026-02-29', raw: '3月1日' }).level, 'block');

assert.ok(isValidDateString('2024-02-29'));
assert.ok(isValidDateString('2024-03'));
for (const s of ['2026-02-29', '2026-13-01', '2026-04-31', '2026-00', '2026-01-00', '2026-1-2']) {
  assert.equal(isValidDateString(s), false, s);
  assert.throws(() => dateInterval({ p: 'day', s }), /日期/);
}
assert.deepEqual(dateInterval({ p: 'month', s: '2024-02' }), ['2024-02-01', '2024-02-29']);
assert.equal(dateInterval({ p: 'none' }), null);
assert.throws(() => dateInterval({ p: 'range', s: '2024-03-15', e: '2024-03-01' }), /止日/);
const month = { id: 'm', date_precision: 'month', date_start: '2024-03' };
const early = { id: 'a', d: 'doc', p: 'day', s: '2024-03-15' };
const late = { id: 'b', p: 'day', s: '2024-03-18' };
const state = (sources, decision) => deriveFactState({}, sources, decision, { doc: { kind: 'record' } });
assert.equal(state([early, month]).certain, true);
assert.equal(state([early, { ...late, loose: true }]).anyConflict, false);
assert.equal(state([{ ...early, inf: 'i1' }]).certain, false);
assert.equal(state([{ p: 'none', loc: '答辩意见' }, { q: '原告主张' }]).stmtOnly, true);
assert.equal(state([{ p: 'none', loc: '答辩意见', stmt: false }]).stmtOnly, false);
assert.equal(state([{ p: 'none' }]).undated, true);
const period = { p: 'range', s: early.s, e: late.s };
const shorter = { ...period, e: '2024-03-17' };
assert.equal(deriveFactState({ kind: 'range' }, [period, shorter]).dateConflict, true);
assert.equal(state([period, shorter]).dateConflict, false);
for (const p of ['approx', 'arange']) assert.deepEqual(dateInterval({ ...period, p }), [early.s, late.s]);
const approximate = { ...early, p: 'approx' };
assert.equal(state([approximate]).displayDate.p, 'approx');
assert.equal(state([approximate]).certain, false);
const approximateRange = { ...period, p: 'arange', id: 'r' };
for (const decision of [{}, { adopted_source_id: 'r' }]) {
  assert.equal(deriveFactState({ kind: 'range' }, [approximateRange], decision).displayDate.p, 'arange');
}
const amounts = [{ ...early, amount_fen: '9007199254740992' }, { ...late, amount_fen: 9007199254740993n }];
assert.equal(state(amounts).amountConflict, true);
assert.equal(state(amounts).displayAmountFen, null);
assert.equal(state([{ amount_fen: '00' }, { amount_fen: 0n }]).displayAmountFen, 0n);
for (const value of [1.1, 2 ** 53, '1.00', '10+1']) assert.throws(() => state([{ amount_fen: value }]), /整数分/);
const adopted = state(amounts, { adopted_source_id: 'b', review_status: 'done' });
assert.equal(adopted.displayAmountFen, 9007199254740993n);
assert.deepEqual(adopted.displayDate, { lo: late.s, hi: late.s, p: 'day' });
assert.equal(adopted.reviewStatus, 'done');
assert.ok(adopted.wasConflict && !adopted.anyConflict);
assert.equal(state(amounts, { adopted_source_id: 'missing' }).anyConflict, true);
for (const conflict_resolution of ['planned', 'split']) {
  const resolved = state(amounts, { conflict_resolution });
  assert.ok(resolved.wasConflict && !resolved.anyConflict);
  assert.equal(resolved.displayDate, null);
  assert.equal(resolved.displayAmountFen, null);
}

// 变异守卫：逐一对照无风险输入。每组只改变一项，删除对应检查会使两侧同值。
assert.deepEqual([dropped('曾').level, dropped('未').level], ['pass', 'review'], '否定词守卫');
assert.deepEqual([dropped('原告').level, dropped('原告主张').level], ['pass', 'review'], '归属词守卫');
assert.deepEqual([verify('签约').level, verify('签订').level], ['pass', 'block'], '连续照录守卫');
assert.deepEqual([state([month, early]).dateConflict, state([early, late]).dateConflict], [false, true], '区间求交守卫');
assert.deepEqual(state([month, early]).displayDate, { lo: early.s, hi: early.s, p: 'day' });
console.log('原文照录、删减风险、日期与金额冲突及四组变异守卫全部通过');
