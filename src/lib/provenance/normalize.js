// SPDX-License-Identifier: AGPL-3.0-only
// Copyright © 2026 缪奇川
// 改编自 MiaoQichuan/new-litigation-visualization v3.1.0
// 2026-12-26 修改，移植为案卷 Node.js ESM 模块。

export function normalizeNfkc(text) {
  return (text ?? '').normalize('NFKC').replace(/\s+/gu, ' ').trim();
}

export function stripWhitespace(text) {
  return (text ?? '').replace(/\s+/gu, '');
}

// indexMap 与 String.indexOf、slice 一样使用 UTF-16 偏移。
export function stripWithMap(text) {
  const indexMap = [];
  for (let i = 0; i < text.length; i += 1) {
    if (!/\s/.test(text[i])) indexMap.push(i);
  }
  return { compact: stripWhitespace(text), indexMap };
}

export function stripPunctuation(text) {
  return (text ?? '').replace(/[\s，,。．.、；;：:！!？?（）()《》〈〉“”‘’「」『』"'—\-…·]+/gu, '');
}
