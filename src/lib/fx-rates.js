// 可选联网官方汇率查询与本地缓存服务（默认关闭，零主动外联）。
// 主数据源：中国人民银行授权中国外汇交易中心（中国货币网）每日人民币汇率中间价；
// 越南盾补充源：中国银行官网外汇牌价（中行折算价，每 100 越南盾折合人民币）。
// 全程使用 BigInt 有理数（num / den）精确解析与折算，严禁浮点运算。
import { audit } from '../db.js';
import { todayCN } from './dates.js';
import { DEFAULT_CURRENCY } from '../../public/js/currency.js';

export const PBOC_CCPR_URL = 'https://www.chinamoney.com.cn/r/cms/www/chinamoney/data/fx/ccpr.json';
export const BOC_WHPJ_URL = 'https://www.boc.cn/sourcedb/whpj/index.html';

const KEY_ENABLED = 'fx_enabled';
const KEY_SNAPSHOT = 'fx_snapshot';
const FETCH_TIMEOUT_MS = 8000;

let inFlightSync = null;

/** 严格解析正十进制字符串为整数分数 { num: BigInt, den: BigInt }，不使用浮点。 */
export function parseDecimalFraction(raw) {
  const text = String(raw ?? '').trim();
  const m = text.match(/^(\d+)(?:\.(\d+))?$/);
  if (!m) return null;
  const whole = m[1];
  const frac = m[2] || '';
  const num = BigInt(whole + frac);
  if (num <= 0n) return null;
  const den = 10n ** BigInt(frac.length);
  return { num, den };
}

function formatFraction(num, den) {
  return { num: String(num), den: String(den) };
}

/** 解析中国外汇交易中心 ccpr.json，输出 1 单位外币折合人民币的精确有理数。 */
export function parsePbocCcpr(payload) {
  if (!payload || !Array.isArray(payload.records)) {
    throw new Error('人行中间价返回格式异常');
  }
  const pbocDate = String(payload.data?.lastDate || '').trim();
  const rates = {};
  for (const row of payload.records) {
    const pair = String(row?.vrtEName || '').trim();
    const priceStr = String(row?.price || '').trim();
    const frac = parseDecimalFraction(priceStr);
    if (!pair || !frac) continue;

    // 100JPY/CNY = 4.1342 -> 1 JPY = price / 100 CNY
    let m = pair.match(/^100([A-Z]{3})\/CNY$/);
    if (m) {
      rates[m[1]] = { ...formatFraction(frac.num, frac.den * 100n), quote: `100${m[1]}=${priceStr}CNY`, source: 'pboc' };
      continue;
    }
    // USD/CNY = 6.7004 -> 1 USD = price CNY
    m = pair.match(/^([A-Z]{3})\/CNY$/);
    if (m) {
      rates[m[1]] = { ...formatFraction(frac.num, frac.den), quote: `1${m[1]}=${priceStr}CNY`, source: 'pboc' };
      continue;
    }
    // CNY/THB = 5.0698 -> 1 THB = 1 / price CNY
    m = pair.match(/^CNY\/([A-Z]{3})$/);
    if (m) {
      rates[m[1]] = { ...formatFraction(frac.den, frac.num), quote: `1CNY=${priceStr}${m[1]}`, source: 'pboc' };
    }
  }
  if (!rates.USD || !rates.EUR) {
    throw new Error('人行中间价缺少核心币种');
  }
  return { pbocDate, rates };
}

/** 解析中国银行外汇牌价首页，提取越南盾（每 100 VND 折合人民币的中行折算价）。 */
export function parseBocVndHtml(html) {
  const text = String(html || '');
  const rowMatch = text.match(/<tr[^>]*data-currency=['"]越南盾['"][^>]*>([\s\S]*?)<\/tr>/i)
    || text.match(/<tr[^>]*>\s*<td[^>]*>\s*越南盾\s*<\/td>([\s\S]*?)<\/tr>/i);
  if (!rowMatch) throw new Error('中行外汇牌价中未找到越南盾行');
  const cells = [...rowMatch[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)]
    .map(m => m[1].replace(/<[^>]+>/g, '').trim());
  // 列序：币名(若已含), 现汇买入, 现钞买入, 现汇卖出, 现钞卖出, 中行折算价, 发布时间
  const offset = cells[0] === '越南盾' ? 1 : 0;
  const conversionStr = cells[offset + 4] || '';
  const pubDate = (cells[offset + 5] || '').replaceAll('/', '-').slice(0, 16);
  const frac = parseDecimalFraction(conversionStr);
  if (!frac) throw new Error('中行越南盾折算价解析失败');
  // 中行牌价基准为 100 越南盾折合人民币
  return {
    bocDate: pubDate,
    rate: {
      ...formatFraction(frac.num, frac.den * 100n),
      quote: `100VND=${conversionStr}CNY`,
      source: 'boc',
    },
  };
}

export function readFxState(database) {
  const rows = database.prepare('SELECT key, value FROM settings WHERE key IN (?, ?)').all(KEY_ENABLED, KEY_SNAPSHOT);
  const map = Object.fromEntries(rows.map(r => [r.key, r.value]));
  const enabled = map[KEY_ENABLED] === 'true';
  let snapshot = null;
  if (map[KEY_SNAPSHOT]) {
    try {
      const parsed = JSON.parse(map[KEY_SNAPSHOT]);
      if (parsed && typeof parsed === 'object' && parsed.rates && typeof parsed.rates === 'object') {
        snapshot = parsed;
      }
    } catch { /* ignore corrupted snapshot */ }
  }
  return { enabled, snapshot };
}

export function setFxEnabled(database, enabled, actor) {
  const value = enabled ? 'true' : 'false';
  database.prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(KEY_ENABLED, value);
  if (actor) audit(actor, 'update', 'fx-settings', null, `fx_enabled=${value}`);
  return readFxState(database);
}

function saveSnapshot(database, snapshot) {
  database.prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(KEY_SNAPSHOT, JSON.stringify(snapshot));
}

async function fetchWithTimeout(fetcher, url, headers) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetcher(url, { headers, signal: controller.signal, redirect: 'error' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res;
  } finally {
    clearTimeout(timer);
  }
}

export async function syncOfficialFxRates(database, { fetcher = globalThis.fetch, today = todayCN(), force = false } = {}) {
  const current = readFxState(database);
  if (!force && current.snapshot?.synced_day === today && current.snapshot.rates?.USD && current.snapshot.rates?.VND) {
    return { ...current, fresh: false, sync_error: '' };
  }
  if (inFlightSync && !force) return inFlightSync;

  const work = (async () => {
    const prevRates = current.snapshot?.rates || {};
    const nextRates = {
      ...prevRates,
      [DEFAULT_CURRENCY]: { num: '1', den: '1', quote: '1', source: 'base' },
    };
    let pbocDate = current.snapshot?.pboc_date || '';
    let bocDate = current.snapshot?.boc_date || '';
    const errors = [];
    let anySuccess = false;

    try {
      const res = await fetchWithTimeout(fetcher, PBOC_CCPR_URL + '?t=' + Date.now(), {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AnJuan/2.12',
        Referer: 'https://www.chinamoney.com.cn/chinese/bkccpr/',
      });
      const parsed = parsePbocCcpr(await res.json());
      Object.assign(nextRates, parsed.rates);
      if (parsed.pbocDate) pbocDate = parsed.pbocDate;
      anySuccess = true;
    } catch (error) {
      errors.push('人行中间价同步失败：' + (error?.message || '网络异常'));
    }

    try {
      const res = await fetchWithTimeout(fetcher, BOC_WHPJ_URL, {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AnJuan/2.12',
      });
      const parsed = parseBocVndHtml(await res.text());
      nextRates.VND = parsed.rate;
      if (parsed.bocDate) bocDate = parsed.bocDate;
      anySuccess = true;
    } catch (error) {
      errors.push('中行越南盾牌价同步失败：' + (error?.message || '网络异常'));
    }

    if (anySuccess) {
      const snapshot = {
        synced_day: today,
        synced_at: new Date().toISOString(),
        pboc_date: pbocDate,
        boc_date: bocDate,
        rates: nextRates,
      };
      saveSnapshot(database, snapshot);
      return { enabled: current.enabled, snapshot, fresh: true, sync_error: errors.join('；') };
    }
    return {
      enabled: current.enabled,
      snapshot: current.snapshot,
      fresh: false,
      sync_error: errors.join('；') || '汇率联网同步失败，已沿用本地缓存',
    };
  })();

  if (!force) {
    inFlightSync = work;
    work.finally(() => { if (inFlightSync === work) inFlightSync = null; });
  }
  return work;
}

/** 面向统计总览和前端的安全投影（不含任何外部 URL，保证离线 HTML 零 URL 约束）。 */
export function buildOverviewFxPayload(state, { syncError = '', today = todayCN() } = {}) {
  if (!state.enabled) return { enabled: false };
  const snap = state.snapshot;
  if (!snap || !snap.rates) {
    return {
      enabled: true,
      ready: false,
      synced_day: '',
      pboc_date: '',
      boc_date: '',
      stale: true,
      sync_error: syncError || '尚未获取到汇率数据，请检查网络后点击刷新汇率',
      rates: null,
    };
  }
  return {
    enabled: true,
    ready: true,
    synced_day: snap.synced_day || '',
    pboc_date: snap.pboc_date || '',
    boc_date: snap.boc_date || '',
    stale: Boolean(syncError) || (snap.synced_day !== today),
    sync_error: syncError || '',
    rates: snap.rates,
  };
}
