// SPDX-License-Identifier: AGPL-3.0-only
// Copyright © 2026 缪奇川
// 改编自 MiaoQichuan/new-litigation-visualization v3.1.0
// 2026-12-26 修改，移植为案卷 Node.js ESM 模块。

import { normalizeNfkc, stripWhitespace, stripWithMap } from './normalize.js';

const compact = (text) => stripWhitespace(normalizeNfkc(text));
const graphemes = new Intl.Segmenter('zh', { granularity: 'grapheme' });

// 只在候选行上建映射。兼容字符可能展开成多个字，不能截取半个展开结果充当原文。
function locate(text, needle) {
  const normalized = compact(text);
  if (!normalized.includes(needle)) return null;
  if (text.normalize('NFKC') === text) {
    const { indexMap } = stripWithMap(text);
    const first = normalized.indexOf(needle);
    return text.slice(indexMap[first], indexMap[first + needle.length - 1] + 1);
  }
  const starts = new Map();
  const ends = new Map();
  let offset = 0;
  for (const { segment, index } of graphemes.segment(text)) {
    const part = compact(segment);
    if (!part) continue;
    starts.set(offset, index);
    offset += part.length;
    ends.set(offset, index + segment.length);
  }
  for (let i = normalized.indexOf(needle); i >= 0; i = normalized.indexOf(needle, i + 1)) {
    const start = starts.get(i);
    const end = ends.get(i + needle.length);
    if (start !== undefined && end !== undefined && compact(text.slice(start, end)) === needle) {
      return text.slice(start, end);
    }
  }
  return null;
}

export function findQuoteInLines(lines, quote) {
  if (typeof quote !== 'string' || !quote.trim()) return { found: false };
  const exact = lines.findIndex((line) => line.includes(quote));
  if (exact >= 0) {
    return { found: true, exact: true, lineNo: exact + 1, endLineNo: exact + 1, matchedText: quote };
  }
  const needle = compact(quote);
  if (!needle) return { found: false };
  for (let i = 0; i < lines.length; i += 1) {
    const single = locate(lines[i], needle);
    if (single) return { found: true, exact: false, lineNo: i + 1, endLineNo: i + 1, matchedText: single };
    if (i + 1 === lines.length) break;
    const pair = locate(lines[i] + '\n' + lines[i + 1], needle);
    if (pair?.includes('\n')) {
      return { found: true, exact: false, lineNo: i + 1, endLineNo: i + 2, matchedText: pair };
    }
  }
  return { found: false };
}

export function isSubsequence(shown, source) {
  const chars = [...stripWhitespace(shown)];
  let i = 0;
  for (const char of stripWhitespace(source)) {
    if (chars[i] === char) i += 1;
    if (i === chars.length) return true;
  }
  return i === chars.length;
}

export function checkRawDateInLines(lines, rawDate, quote, extraQuotes = []) {
  if (!rawDate?.trim()) return false;
  const quotes = [quote, ...extraQuotes].filter((q) => findQuoteInLines(lines, q).found);
  const covered = (part) => findQuoteInLines(lines, part).found && quotes.some((q) => findQuoteInLines([q], part).found);
  if (covered(rawDate)) return true;

  // V8 raw_parts_ok 允许两处记载拼成区间，括号中的天数等注记不参与照录。
  const core = rawDate.replace(/（[^）]*）|\([^)]*\)/gu, '');
  const parts = core.split(/至|起，|起|，|、|—|–|~|～|\/|／/u)
    .map((part) => part.trim()).filter((part) => /[0-9０-９一二三四五六七八九十〇零]/u.test(part));
  return parts.length > 0 && parts.every(covered);
}
