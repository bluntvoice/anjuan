// 多币种词表与金额格式化（前后端共享，0 外部依赖，纯整数分 / BigInt 计算）。
export const DEFAULT_CURRENCY = 'CNY';

export const CURRENCIES = Object.freeze([
  Object.freeze({ code: 'CNY', name: '人民币', symbol: '¥', shortLabel: 'CNY ¥', optionLabel: 'CNY ¥ · 人民币' }),
  Object.freeze({ code: 'USD', name: '美元', symbol: '$', shortLabel: 'USD $', optionLabel: 'USD $ · 美元' }),
  Object.freeze({ code: 'EUR', name: '欧元', symbol: '€', shortLabel: 'EUR €', optionLabel: 'EUR € · 欧元' }),
  Object.freeze({ code: 'JPY', name: '日元', symbol: 'JP¥', shortLabel: 'JPY JP¥', optionLabel: 'JPY JP¥ · 日元' }),
  Object.freeze({ code: 'HKD', name: '港元', symbol: 'HK$', shortLabel: 'HKD HK$', optionLabel: 'HKD HK$ · 港元' }),
  Object.freeze({ code: 'GBP', name: '英镑', symbol: '£', shortLabel: 'GBP £', optionLabel: 'GBP £ · 英镑' }),
  Object.freeze({ code: 'SGD', name: '新加坡元', symbol: 'S$', shortLabel: 'SGD S$', optionLabel: 'SGD S$ · 新加坡元' }),
  Object.freeze({ code: 'AUD', name: '澳元', symbol: 'A$', shortLabel: 'AUD A$', optionLabel: 'AUD A$ · 澳元' }),
  Object.freeze({ code: 'CHF', name: '瑞士法郎', symbol: 'CHF ', shortLabel: 'CHF', optionLabel: 'CHF · 瑞士法郎' }),
  Object.freeze({ code: 'KRW', name: '韩元', symbol: '₩', shortLabel: 'KRW ₩', optionLabel: 'KRW ₩ · 韩元' }),
  Object.freeze({ code: 'THB', name: '泰铢', symbol: '฿', shortLabel: 'THB ฿', optionLabel: 'THB ฿ · 泰铢' }),
  Object.freeze({ code: 'VND', name: '越南盾', symbol: '₫', shortLabel: 'VND ₫', optionLabel: 'VND ₫ · 越南盾' }),
]);

export const CURRENCY_CODES = Object.freeze(CURRENCIES.map(c => c.code));
const CURRENCY_MAP = new Map(CURRENCIES.map(c => [c.code, c]));
const CURRENCY_ORDER = new Map(CURRENCIES.map((c, idx) => [c.code, idx]));

export function isValidCurrency(code) {
  return typeof code === 'string' && CURRENCY_MAP.has(code);
}

export function normalizeCurrency(code, fallback = DEFAULT_CURRENCY) {
  return isValidCurrency(code) ? code : fallback;
}

export function currencyMeta(code) {
  return CURRENCY_MAP.get(code) || CURRENCY_MAP.get(DEFAULT_CURRENCY);
}

export function currencySymbol(code) {
  return currencyMeta(code).symbol;
}

export function currencyOptionLabel(code) {
  return currencyMeta(code).optionLabel;
}

export function currencyShortLabel(code) {
  return currencyMeta(code).shortLabel;
}

export function sortCurrencyCodes(codes) {
  return [...codes].sort((a, b) => (CURRENCY_ORDER.get(a) ?? 999) - (CURRENCY_ORDER.get(b) ?? 999));
}

export function fenToDecimalString(fen) {
  const n = BigInt(fen ?? 0);
  const neg = n < 0n;
  const abs = neg ? -n : n;
  return (neg ? '-' : '') + (abs / 100n) + '.' + String(abs % 100n).padStart(2, '0');
}

export function formatMoneyFen(fen, code = DEFAULT_CURRENCY) {
  const n = BigInt(fen ?? 0);
  const neg = n < 0n;
  const abs = neg ? -n : n;
  return (neg ? '-' : '') + currencySymbol(code) + (abs / 100n) + '.' + String(abs % 100n).padStart(2, '0');
}

export function formatMoneyString(amountStr, code = DEFAULT_CURRENCY) {
  if (amountStr == null || amountStr === '') return '';
  return currencySymbol(code) + amountStr;
}

/** 按币种顺序格式化分币种合计，绝不跨币种相加。 */
export function formatCurrencyBucketFen(bucket, { fallbackFen = '0', fallbackCurrency = DEFAULT_CURRENCY, separator = ' + ' } = {}) {
  const entries = sortCurrencyCodes(Object.keys(bucket || {}))
    .map(code => [code, BigInt(bucket[code] ?? 0)])
    .filter(([, amount]) => amount !== 0n);
  if (!entries.length) {
    return formatMoneyFen(fallbackFen, fallbackCurrency);
  }
  return entries.map(([code, amount]) => formatMoneyFen(amount, code)).join(separator);
}
