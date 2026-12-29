// Shared by the server, the live page and the standalone report. Keep this factory self-contained.
export function overviewModel() {
  const status = { active: '在办', shelved: '搁置', closed: '已结' };
  const risk = { major: '重大', important: '重要', normal: '一般' };
  const currencies = [
    { code: 'CNY', name: '人民币', symbol: '¥', shortLabel: 'CNY ¥', optionLabel: 'CNY ¥ · 人民币' },
    { code: 'USD', name: '美元', symbol: '$', shortLabel: 'USD $', optionLabel: 'USD $ · 美元' },
    { code: 'EUR', name: '欧元', symbol: '€', shortLabel: 'EUR €', optionLabel: 'EUR € · 欧元' },
    { code: 'JPY', name: '日元', symbol: 'JP¥', shortLabel: 'JPY JP¥', optionLabel: 'JPY JP¥ · 日元' },
    { code: 'HKD', name: '港元', symbol: 'HK$', shortLabel: 'HKD HK$', optionLabel: 'HKD HK$ · 港元' },
    { code: 'GBP', name: '英镑', symbol: '£', shortLabel: 'GBP £', optionLabel: 'GBP £ · 英镑' },
    { code: 'SGD', name: '新加坡元', symbol: 'S$', shortLabel: 'SGD S$', optionLabel: 'SGD S$ · 新加坡元' },
    { code: 'AUD', name: '澳元', symbol: 'A$', shortLabel: 'AUD A$', optionLabel: 'AUD A$ · 澳元' },
    { code: 'CHF', name: '瑞士法郎', symbol: 'CHF ', shortLabel: 'CHF', optionLabel: 'CHF · 瑞士法郎' },
    { code: 'KRW', name: '韩元', symbol: '₩', shortLabel: 'KRW ₩', optionLabel: 'KRW ₩ · 韩元' },
    { code: 'THB', name: '泰铢', symbol: '฿', shortLabel: 'THB ฿', optionLabel: 'THB ฿ · 泰铢' },
    { code: 'VND', name: '越南盾', symbol: '₫', shortLabel: 'VND ₫', optionLabel: 'VND ₫ · 越南盾' },
  ];
  const currencyMap = new Map(currencies.map(c => [c.code, c]));
  const currencyOrder = new Map(currencies.map((c, idx) => [c.code, idx]));
  const currencyMeta = code => currencyMap.get(code) || currencies[0];
  const currencySymbol = code => currencyMeta(code).symbol;
  const sortCodes = codes => [...codes].sort((a, b) => (currencyOrder.get(a) ?? 999) - (currencyOrder.get(b) ?? 999));

  const dimensions = { subsidiary: '分子公司', department: '部门', status: '状态', risk_level: '风险等级',
    case_type: '案件类型', currency: '币种', inhouse_lead: '负责人', external_counsel: '代理律师', law_firm: '承办律所', year: '归属或结案年' };
  const columns = { name: '案件名称', case_no: '案号', status: '状态', risk_level: '风险', subsidiary: '分子公司',
    department: '部门', case_type: '案件类型', procedure: '程序', stage: '阶段', inhouse_lead: '负责人',
    law_firm: '承办律所', external_counsel: '代理律师', approval_no: '审批或合同编号', attributed_at: '案件归属时间', accepted_at: '收案日',
    next_due: '最近期限', currency: '币种', claim_amount_fen: '标的额', award_amount_fen: '裁判或调解额', settled_amount_fen: '已回款或赔付',
    exposure_amount_fen: '风险敞口', lawyer_fee_payable_fen: '律师费应付', lawyer_fee_paid_fen: '律师费已付',
    lawyer_fee_unpaid_fen: '律师费未付', expense_total_fen: '案件费用', expense_paid_fen: '费用已付',
    expense_unpaid_fen: '费用未付', closed_on: '结案日', close_method: '结案方式', outcome_summary: '结果摘要',
    cause: '案由', court: '法院或仲裁机构', client: '我方', client_role: '我方地位', opponent: '对方',
    sol_starts_on: '时效起算日', parent_case_id: '前序案件编号', note: '备注' };
  function yuan(value) {
    if (value == null) return '';
    const n = BigInt(value);
    const neg = n < 0n;
    const digits = String(neg ? -n : n).padStart(3, '0');
    return (neg ? '-' : '') + digits.slice(0, -2) + '.' + digits.slice(-2);
  }
  function display(key, value) {
    if (key.endsWith('_fen')) return yuan(value);
    if (key === 'status') return status[value];
    if (key === 'risk_level') return risk[value];
    if (key === 'currency') return currencyMeta(value || 'CNY').optionLabel;
    return String(value ?? '');
  }
  const amountKeys = ['claim_amount_fen', 'award_amount_fen', 'settled_amount_fen', 'exposure_amount_fen'];
  function amountBucket(c, key) {
    const bucket = c[key.replace(/_amount_fen$/, '_by_currency')];
    if (bucket && Object.keys(bucket).length) return bucket;
    return c[key] == null || c[key] === '' ? {} : { [c.currency || 'CNY']: String(c[key]) };
  }
  const claimBucket = c => amountBucket(c, 'claim_amount_fen');
  const caseCodes = c => [...new Set([c.currency || 'CNY', ...amountKeys.flatMap(key => Object.keys(amountBucket(c, key)))])];
  const opened = c => c.attributed_at || c.accepted_at || c.created_at.slice(0, 10);
  const closed = c => c.status === 'closed' ? c.closed_on : '';
  const years = c => [opened(c), closed(c)].filter(Boolean).map(s => s.slice(0, 4));
  function matches(c, filters) {
    return Object.entries(filters).every(([key, value]) => {
      if (key === 'year') return years(c).includes(value);
      if (key === 'currency') return caseCodes(c).includes(value);
      if (key === 'q') return ['name', 'case_no', 'client', 'opponent', 'cause', 'court', 'approval_no',
        'law_firm', 'subsidiary', 'department', 'inhouse_lead', 'external_counsel', 'note', 'outcome_summary', 'currency']
        .some(k => c[k]?.toLowerCase().includes(value.toLowerCase()))
        || Boolean(c.claims?.some(item => item.content.toLowerCase().includes(value.toLowerCase())));
      return c[key] === value;
    });
  }
  function serializeBucket(map) {
    const out = {};
    for (const code of sortCodes(map.keys())) {
      const val = map.get(code);
      if (val > 0n) out[code] = String(val);
    }
    return out;
  }
  function addBuckets(...buckets) {
    const map = new Map();
    for (const b of buckets) {
      if (!b) continue;
      for (const [code, raw] of Object.entries(b)) {
        const val = BigInt(raw ?? 0);
        if (val > 0n) map.set(code, (map.get(code) ?? 0n) + val);
      }
    }
    return serializeBucket(map);
  }
  function convertFenToCny(fen, code, fx) {
    if (!fx?.enabled || !fx.rates) return null;
    const ccy = code || 'CNY';
    const amount = BigInt(fen ?? 0);
    if (ccy === 'CNY') return amount;
    const rate = fx.rates[ccy];
    if (!rate) return null;
    const num = BigInt(rate.num);
    const den = BigInt(rate.den);
    if (den <= 0n || num <= 0n) return null;
    const neg = amount < 0n;
    const abs = neg ? -amount : amount;
    const converted = (abs * num + den / 2n) / den;
    return neg ? -converted : converted;
  }
  function convertBucketToCny(bucket, fx) {
    if (!fx?.enabled || !fx.rates) return null;
    let total = 0n;
    let convertedForeign = false;
    let usedPboc = false;
    let usedBoc = false;
    const missing = {};
    for (const code of sortCodes(Object.keys(bucket || {}))) {
      const val = BigInt(bucket[code] ?? 0);
      if (val <= 0n) continue;
      if (code === 'CNY') {
        total += val;
        continue;
      }
      const rate = fx.rates[code];
      const cny = convertFenToCny(val, code, fx);
      if (cny == null) {
        missing[code] = String(val);
      } else {
        total += cny;
        convertedForeign = true;
        if (rate?.source === 'boc') usedBoc = true;
        else usedPboc = true;
      }
    }
    return { cny_fen: String(total), missing, converted_foreign: convertedForeign, used_pboc: usedPboc, used_boc: usedBoc };
  }
  function aggregate(rows, year, fx = null) {
    const sum = (items, field) => String(items.reduce((n, c) => n + BigInt(c[field] ?? 0), 0n));
    const mergeMaps = (items, mapField, fallbackField) => {
      const map = new Map();
      for (const c of items) {
        const src = c[mapField];
        if (src && typeof src === 'object') {
          for (const [code, raw] of Object.entries(src)) {
            const val = BigInt(raw ?? 0);
            if (val > 0n) map.set(code, (map.get(code) ?? 0n) + val);
          }
        } else if (c[fallbackField] != null) {
          const val = BigInt(c[fallbackField]);
          if (val > 0n) {
            const code = c.currency || 'CNY';
            map.set(code, (map.get(code) ?? 0n) + val);
          }
        }
      }
      return serializeBucket(map);
    };
    function amountTotals(items, key, onlyCode) {
      const totals = new Map();
      for (const c of items) {
        for (const [code, fen] of Object.entries(amountBucket(c, key))) {
          if (!onlyCode || code === onlyCode) totals.set(code, (totals.get(code) ?? 0n) + BigInt(fen));
        }
      }
      return Object.fromEntries(sortCodes(totals.keys()).map(code => [code, String(totals.get(code))]));
    }
    // 跨币种没有可直接相加的原币总数。旧标量只在单一币种时提供。
    const singleAmount = bucket => Object.keys(bucket).length > 1 ? null : Object.values(bucket)[0] ?? '0';
    const active = rows.filter(c => c.status === 'active');
    const finished = rows.filter(c => c.status === 'closed');
    const count = field => rows.reduce((n, c) => n + c[field], 0);
    const due = count('deadlines_due_total'), timely = count('deadlines_on_time');
    const caseCurrencies = sortCodes(new Set(rows.flatMap(caseCodes)));
    const claimTotals = (items, code) => amountTotals(items, 'claim_amount_fen', code);
    const allClaims = claimTotals(rows);
    const activeClaims = claimTotals(active);
    const awards = amountTotals(rows, 'award_amount_fen');
    const settled = amountTotals(rows, 'settled_amount_fen');
    const exposures = amountTotals(rows, 'exposure_amount_fen');
    const summary = {
      total_cases: rows.length, active_cases: active.length, closed_cases: finished.length,
      shelved_cases: rows.length - active.length - finished.length,
      major_risk_cases: rows.filter(c => c.risk_level === 'major').length,
      important_risk_cases: rows.filter(c => c.risk_level === 'important').length,
      total_claim_fen: singleAmount(allClaims), active_claim_fen: singleAmount(activeClaims), total_award_fen: singleAmount(awards),
      total_settled_fen: singleAmount(settled), total_exposure_fen: singleAmount(exposures),
      currencies_present: caseCurrencies,
      claim_by_currency: allClaims,
      active_claim_by_currency: activeClaims,
      award_by_currency: awards,
      settled_by_currency: settled,
      exposure_by_currency: exposures,
      deadlines_due_total: due, deadlines_on_time: timely, deadlines_overdue: due - timely,
      deadline_compliance_rate: due ? Math.round(timely * 10000 / due) / 100 : null,
    };
    for (const [field, mapField] of [
      ['lawyer_fee_payable_fen', 'lawyer_fee_payable_by_currency'],
      ['lawyer_fee_paid_fen', 'lawyer_fee_paid_by_currency'],
      ['lawyer_fee_unpaid_fen', 'lawyer_fee_unpaid_by_currency'],
      ['expense_total_fen', 'expense_total_by_currency'],
      ['expense_paid_fen', 'expense_paid_by_currency'],
      ['expense_unpaid_fen', 'expense_unpaid_by_currency'],
    ]) {
      summary[field] = sum(rows, field);
      summary[mapField] = mergeMaps(rows, mapField, field);
    }
    summary.total_cost_by_currency = addBuckets(summary.lawyer_fee_payable_by_currency, summary.expense_total_by_currency);
    summary.total_cost_paid_by_currency = addBuckets(summary.lawyer_fee_paid_by_currency, summary.expense_paid_by_currency);
    summary.total_cost_unpaid_by_currency = addBuckets(summary.lawyer_fee_unpaid_by_currency, summary.expense_unpaid_by_currency);
    if (fx?.enabled && fx.rates) {
      for (const [key, src] of [
        ['claim_cny', summary.claim_by_currency],
        ['active_claim_cny', summary.active_claim_by_currency],
        ['award_cny', summary.award_by_currency],
        ['settled_cny', summary.settled_by_currency],
        ['exposure_cny', summary.exposure_by_currency],
        ['lawyer_fee_payable_cny', summary.lawyer_fee_payable_by_currency],
        ['lawyer_fee_paid_cny', summary.lawyer_fee_paid_by_currency],
        ['lawyer_fee_unpaid_cny', summary.lawyer_fee_unpaid_by_currency],
        ['expense_total_cny', summary.expense_total_by_currency],
        ['expense_paid_cny', summary.expense_paid_by_currency],
        ['expense_unpaid_cny', summary.expense_unpaid_by_currency],
        ['total_cost_cny', summary.total_cost_by_currency],
        ['total_cost_paid_cny', summary.total_cost_paid_by_currency],
        ['total_cost_unpaid_cny', summary.total_cost_unpaid_by_currency],
      ]) {
        summary[key] = convertBucketToCny(src, fx);
      }
      const allBuckets = [
        summary.claim_cny, summary.award_cny, summary.settled_cny, summary.exposure_cny,
        summary.lawyer_fee_payable_cny, summary.expense_total_cny,
      ].filter(Boolean);
      summary.fx_converted_any = allBuckets.some(b => b.converted_foreign);
      summary.fx_used_pboc = allBuckets.some(b => b.used_pboc);
      summary.fx_used_boc = allBuckets.some(b => b.used_boc);
    }

    function groups(key, source = rows) {
      const buckets = new Map();
      for (const c of source) {
        for (const val of key === 'currency' ? caseCodes(c) : [c[key]]) {
          if (!buckets.has(val)) buckets.set(val, []);
          buckets.get(val).push(c);
        }
      }
      return [...buckets].map(([value, cases]) => {
        const claimByCcy = claimTotals(cases, key === 'currency' ? value : undefined);
        const feeByCcy = mergeMaps(cases, 'lawyer_fee_payable_by_currency', 'lawyer_fee_payable_fen');
        const expByCcy = mergeMaps(cases, 'expense_total_by_currency', 'expense_total_fen');
        return {
          label: key === 'currency' ? currencyMeta(value).optionLabel : (value || '未填写'),
          value, total: cases.length, count: cases.length,
          active: cases.filter(c => c.status === 'active').length,
          closed: cases.filter(c => c.status === 'closed').length,
          claim_fen: singleAmount(claimByCcy), fee_fen: sum(cases, 'lawyer_fee_payable_fen'), expense_fen: sum(cases, 'expense_total_fen'),
          claim_by_currency: claimByCcy,
          fee_by_currency: feeByCcy,
          expense_by_currency: expByCcy,
          ...(fx?.enabled && fx.rates ? {
            claim_cny: convertBucketToCny(claimByCcy, fx),
            fee_cny: convertBucketToCny(feeByCcy, fx),
            expense_cny: convertBucketToCny(expByCcy, fx),
          } : {}),
        };
      }).sort((a, b) => b.total - a.total || a.label.localeCompare(b.label, 'zh'));
    }
    const distribution = (field, labels) => Object.entries(labels).map(([key, label]) => {
      const cases = rows.filter(c => c[field] === key);
      const claimByCcy = claimTotals(cases);
      return { key, label, count: cases.length, claim_fen: singleAmount(claimByCcy), claim_by_currency: claimByCcy,
        ...(fx?.enabled && fx.rates ? { claim_cny: convertBucketToCny(claimByCcy, fx) } : {}) };
    });
    const monthly_trend = Array.from({ length: 12 }, (_, i) => {
      const month = year + '-' + String(i + 1).padStart(2, '0');
      const incoming = rows.filter(c => opened(c).startsWith(month));
      const claimByCcy = claimTotals(incoming);
      return { month, opened: incoming.length, closed: finished.filter(c => closed(c).startsWith(month)).length,
        claim_fen: singleAmount(claimByCcy), claim_by_currency: claimByCcy,
        ...(fx?.enabled && fx.rates ? { claim_cny: convertBucketToCny(claimByCcy, fx) } : {}) };
    });
    return { summary, charts: {
      by_subsidiary: groups('subsidiary'), by_department: groups('department'),
      by_status: distribution('status', status), by_risk: distribution('risk_level', risk),
      by_type: groups('case_type'), by_currency: groups('currency'), by_stage: groups('stage', active),
      by_close_method: groups('close_method', finished),
      by_inhouse_lead: groups('inhouse_lead'), by_law_firm: groups('law_firm'), monthly_trend,
    } };
  }
  return { dimensions, columns, amountBucket, claimBucket, caseCodes, currencies, currencyMeta, currencySymbol, sortCodes, convertFenToCny, convertBucketToCny, yuan, display, matches, years, aggregate };
}
