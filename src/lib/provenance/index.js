// SPDX-License-Identifier: AGPL-3.0-only
// Copyright © 2026 缪奇川
// 改编自 MiaoQichuan/new-litigation-visualization v3.1.0
// 2026-12-26 修改，移植为案卷 Node.js ESM 模块。

import { findQuoteInLines, checkRawDateInLines } from './quote.js';
import { reviewOmission, checkLoadedTitle } from './omission.js';
import { dateInterval } from './conflict.js';

export * from './normalize.js';
export * from './quote.js';
export * from './omission.js';
export * from './conflict.js';

// 先核对引语及补充引语，再核对展示文字只能从引语删减而来。
// 默认用标题作展示文字，显式传 shown 时标题仅参与评价性用语检查。
export function verifyFactSource({ factTitle = '', source = {}, material = {} }) {
  const lines = material.lines ?? [];
  const quote = source.quote ?? source.q ?? '';
  const extras = source.extraQuotes ?? source.extra_quotes ?? source.qx ?? [];
  const raw = source.rawDate ?? source.raw_date ?? source.raw ?? '';
  const errors = [];
  const warnings = checkLoadedTitle(factTitle);
  const quoteMatch = findQuoteInLines(lines, quote);
  if (!quoteMatch.found) errors.push('在材料中找不到连续照录的引语');
  for (const [i, extra] of extras.entries()) {
    if (!findQuoteInLines(lines, extra).found) errors.push('补充引语第 ' + (i + 1) + ' 条未在材料中找到');
  }
  try {
    if (dateInterval(source) && !raw.trim()) errors.push('有日期的来源须提供日期原文');
  } catch (error) {
    errors.push(error.message);
  }
  if (raw && !checkRawDateInLines(lines, raw, quote, extras)) errors.push('日期原文未在材料和引语中得到完整覆盖');

  const shown = source.shown ?? (factTitle ? factTitle.replace(/「([^」]*)」/gu, '$1') : quote);
  const omission = reviewOmission({
    id: source.id ?? source.rid, shown, source: quote,
    shownDates: source.shownDates ?? (raw ? [raw] : []),
  });
  if (!omission.aligned) errors.push('展示文字含改写、增字或调序，无法与引语对齐');
  for (const [category, word] of omission.hits) warnings.push('请复核删减的' + category + '「' + word + '」');
  return { level: errors.length ? 'block' : warnings.length ? 'review' : 'pass', errors, warnings, omission, quoteMatch };
}
