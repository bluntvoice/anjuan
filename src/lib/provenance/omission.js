// SPDX-License-Identifier: AGPL-3.0-only
// Copyright © 2026 缪奇川
// 改编自 MiaoQichuan/new-litigation-visualization v3.1.0
// 2026-12-26 修改，移植为案卷 Node.js ESM 模块。

import { stripPunctuation, stripWhitespace } from './normalize.js';

const KEY_TERMS = [
  ['金额', ['货款', '价款', '款项', '余款', '尾款', '首付款', '预付款', '定金', '订金',
           '保证金', '押金', '租金', '利息', '本金', '费用', '报酬', '工程款', '价格']],
  ['付款条件', ['付款', '支付', '给付', '结算', '清偿', '偿还', '分期', '汇款', '转账']],
  ['期限', ['期限', '期间', '期满', '届满', '之日起', '日内', '以内', '之前', '之后',
           '截止', '到期', '保证期', '保修期', '质保期', '诉讼时效', '宽限期']],
  ['条件', ['条件', '前提', '如果', '如未', '如不', '若未', '若不', '否则', '除外', '除非',
           '方可', '视为', '为准', '，但', '但是', '但书', '不得', '应当', '必须']],
  ['质量与验收', ['质量', '异议', '验收', '瑕疵', '合格', '不合格', '检验', '质保', '保修',
                '退货', '换货', '返工']],
  ['违约责任', ['违约', '违约金', '赔偿', '损失', '逾期', '滞纳金', '罚息', '解除',
              '终止', '撤销', '催告', '免责']],
  ['担保', ['担保', '保证人', '连带', '抵押', '质押', '留置', '反担保']],
];
const AMOUNT = /(?![.,，．])(?:[0-9０-９一二三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟〇零.,，．]+(?:美元|港元|欧元|元)|[0-9０-９.．]+[%％‰])/gu;
const DATE = /[0-9０-９〇零一二三四五六七八九十]{2,4}年(?:[0-9０-９一二三四五六七八九十]{1,2}月)?(?:[0-9０-９一二三四五六七八九十]{1,3}日)?|[0-9０-９一二三四五六七八九十]{1,2}月(?:[0-9０-９一二三四五六七八九十]{1,3}日)?|\d{4}[-./]\d{1,2}(?:[-./]\d{1,2})?/gu;
const SHORT_TERMS = [
  ['否定与范围', ['不予', '尚未', '并未', '没有', '部分', '全部', '未', '不', '无', '非', '否', '没', '仅', '只', '均', '尚']],
  ['归属', ['诉称', '辩称', '主张', '认为', '陈述', '声称', '自认', '称']],
  ['并列', ['及', '和', '与', '或', '以及', '并且']],
];
const LOADED = ['违约', '恶意', '拒不', '故意', '显然', '明显', '非法', '欺诈', '虚假', '抵赖', '狡辩', '无理', '理应', '应当', '必须'];

// V2 align：A 强制末字匹配，B 允许跳过。代价只需上一行，pa、pb 保留完整回溯路径。
// 区间为去空白后 Unicode 码点的 [start, end)，与 Python 字符串下标一致。
export function alignOmitted(shown, source) {
  const a = [...stripWhitespace(source)];
  const b = [...stripWhitespace(shown)];
  const n = a.length, m = b.length;
  if (m > n) return null;
  if (!m) return n ? [{ start: 0, end: n, text: a.join('') }] : [];
  if (m === n) return a.every((c, i) => c === b[i]) ? [] : null;

  const A = new Float64Array(m + 1).fill(Infinity);
  const B = new Float64Array(m + 1).fill(Infinity);
  B[0] = 0;
  const pa = new Uint8Array((n + 1) * (m + 1));
  const pb = new Uint8Array(pa.length);
  for (let i = 1; i <= n; i += 1) {
    // 倒序更新，读取 j-1 时仍是上一行。平局优先接块、跳过，保留上游的取舍。
    for (let j = Math.min(i, m); j > 0; j -= 1) {
      const k = i * (m + 1) + j;
      if (a[i - 1] === b[j - 1]) {
        const cont = A[j - 1], start = B[j - 1] + 1;
        pa[k] = cont <= start;
        A[j] = Math.min(cont, start);
      } else {
        A[j] = Infinity;
      }
      pb[k] = B[j] <= A[j];
      B[j] = Math.min(B[j], A[j]);
    }
  }
  if (!Number.isFinite(B[m])) return null;

  const used = new Uint8Array(n);
  let j = m, continuing = false;
  for (let i = n; j > 0; i -= 1) {
    const k = i * (m + 1) + j;
    if (!continuing && pb[k]) continue;
    used[i - 1] = 1;
    continuing = pa[k];
    j -= 1;
  }
  const omitted = [];
  for (let i = 0; i < n;) {
    if (used[i]) { i += 1; continue; }
    const start = i;
    while (i < n && !used[i]) i += 1;
    omitted.push({ start, end: i, text: a.slice(start, i).join('') });
  }
  return omitted;
}

export function shortHits(segment) {
  const t = stripPunctuation(segment);
  if (!t || [...t].length > 6) return [];
  if (/^\p{Nd}+$/u.test(t)) return [['数字被删', t]];
  const rest = t.replace(/不动产|[名简统尊号]称|无锡/gu, '');
  const hits = [];
  for (const [category, terms] of SHORT_TERMS) {
    const term = terms.find((word) => rest.includes(word));
    if (term) hits.push([category, term]);
  }
  return hits;
}

export function keyHits(text) {
  const t = stripWhitespace(text);
  const hits = new Map();
  for (const [category, words] of KEY_TERMS) {
    for (const word of words) {
      const index = t.indexOf(word);
      if (index >= 0) hits.set(word, { category, index });
    }
  }
  for (const match of t.matchAll(AMOUNT)) {
    const token = match[0];
    if (!hits.has(token)) hits.set(token, { category: '金额', index: match.index });
  }
  return [...hits].sort((a, b) => a[1].index - b[1].index).map(([word, hit]) => [hit.category, word]);
}

export function checkLoadedTitle(title) {
  const bare = (title ?? '').replace(/「[^」]*」/gu, '');
  const warnings = LOADED.filter((word) => bare.includes(word)).map((word) => '标题含评价性字眼「' + word + '」');
  if ([...bare].length > 22) warnings.push('标题超过 22 字，建议拆分事实或将细节移入引语');
  return warnings;
}

export function reviewOmission({ id, shown, source, shownDates = [] }) {
  const omitted = alignOmitted(shown, source);
  if (omitted === null) return { id, aligned: false, omitted: [], hits: [], level: 'block' };
  const dates = new Set(shownDates.flatMap((date) => {
    const raw = stripWhitespace(date);
    return raw.match(DATE) ?? [raw];
  }));
  const hits = new Map();
  for (const { text } of omitted) {
    const rest = text.replace(DATE, (date) => dates.has(date) ? '' : date);
    for (const [category, word] of [...keyHits(rest), ...shortHits(rest)]) {
      if (!hits.has(word)) hits.set(word, category);
    }
    for (const [date] of rest.matchAll(DATE)) hits.set(date, '期限');
  }
  return {
    id, aligned: true, omitted, hits: [...hits].map(([word, category]) => [category, word]),
    level: hits.size ? 'review' : 'pass',
  };
}
