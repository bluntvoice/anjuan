// Shared by the server, the live page and the standalone report. Keep this factory self-contained.
export function overviewModel() {
  const status = { active: '在办', shelved: '搁置', closed: '已结' };
  const risk = { major: '重大', important: '重要', normal: '一般' };
  const dimensions = { subsidiary: '分子公司', department: '部门', status: '状态', risk_level: '风险等级',
    case_type: '案件类型', inhouse_lead: '企业法务', external_counsel: '代理律师', law_firm: '代理律所', year: '收案或结案年' };
  const columns = { name: '案件名称', case_no: '案号', status: '状态', risk_level: '风险', subsidiary: '分子公司',
    department: '部门', case_type: '案件类型', procedure: '程序', stage: '阶段', inhouse_lead: '企业法务',
    law_firm: '代理律所', external_counsel: '代理律师', approval_no: '审批或合同编号', accepted_at: '收案日',
    next_due: '最近期限', claim_amount_fen: '标的额', award_amount_fen: '裁判或调解额', settled_amount_fen: '已回款或赔付',
    exposure_amount_fen: '风险敞口', lawyer_fee_payable_fen: '律师费应付', lawyer_fee_paid_fen: '律师费已付',
    lawyer_fee_unpaid_fen: '律师费未付', expense_total_fen: '案件费用', expense_paid_fen: '费用已付',
    expense_unpaid_fen: '费用未付', closed_on: '结案日', close_method: '结案方式', outcome_summary: '结果摘要',
    cause: '案由', court: '法院或仲裁机构', client: '我方', client_role: '我方地位', opponent: '对方',
    sol_starts_on: '时效起算日', parent_case_id: '前序案件编号', note: '备注' };
  function yuan(value) {
    if (value == null) return '';
    const digits = String(value).padStart(3, '0');
    return digits.slice(0, -2) + '.' + digits.slice(-2);
  }
  function display(key, value) {
    if (key.endsWith('_fen')) return yuan(value);
    if (key === 'status') return status[value];
    if (key === 'risk_level') return risk[value];
    return String(value ?? '');
  }
  const opened = c => c.accepted_at || c.created_at.slice(0, 10);
  const closed = c => c.status === 'closed' ? c.closed_on : '';
  const years = c => [opened(c), closed(c)].filter(Boolean).map(s => s.slice(0, 4));
  function matches(c, filters) {
    return Object.entries(filters).every(([key, value]) => {
      if (key === 'year') return years(c).includes(value);
      if (key === 'q') return ['name', 'case_no', 'client', 'opponent', 'cause', 'court', 'approval_no',
        'law_firm', 'subsidiary', 'department', 'inhouse_lead', 'external_counsel', 'note', 'outcome_summary']
        .some(k => c[k]?.toLowerCase().includes(value.toLowerCase()));
      return c[key] === value;
    });
  }
  function aggregate(rows, year) {
    const sum = (items, field) => String(items.reduce((n, c) => n + BigInt(c[field] ?? 0), 0n));
    const claim = items => sum(items, 'claim_amount_fen');
    const active = rows.filter(c => c.status === 'active');
    const finished = rows.filter(c => c.status === 'closed');
    const count = field => rows.reduce((n, c) => n + c[field], 0);
    const due = count('deadlines_due_total'), timely = count('deadlines_on_time');
    const summary = {
      total_cases: rows.length, active_cases: active.length, closed_cases: finished.length,
      shelved_cases: rows.length - active.length - finished.length,
      major_risk_cases: rows.filter(c => c.risk_level === 'major').length,
      important_risk_cases: rows.filter(c => c.risk_level === 'important').length,
      total_claim_fen: claim(rows), active_claim_fen: claim(active), total_award_fen: sum(rows, 'award_amount_fen'),
      total_settled_fen: sum(rows, 'settled_amount_fen'), total_exposure_fen: sum(rows, 'exposure_amount_fen'),
      deadlines_due_total: due, deadlines_on_time: timely, deadlines_overdue: due - timely,
      deadline_compliance_rate: due ? Math.round(timely * 10000 / due) / 100 : null,
    };
    for (const field of ['lawyer_fee_payable_fen', 'lawyer_fee_paid_fen', 'lawyer_fee_unpaid_fen',
      'expense_total_fen', 'expense_paid_fen', 'expense_unpaid_fen']) summary[field] = sum(rows, field);

    function groups(key, source = rows) {
      const buckets = new Map();
      for (const c of source) {
        if (!buckets.has(c[key])) buckets.set(c[key], []);
        buckets.get(c[key]).push(c);
      }
      return [...buckets].map(([value, cases]) => ({
        label: value || '未填写', value, total: cases.length, count: cases.length,
        active: cases.filter(c => c.status === 'active').length,
        closed: cases.filter(c => c.status === 'closed').length,
        claim_fen: claim(cases), fee_fen: sum(cases, 'lawyer_fee_payable_fen'), expense_fen: sum(cases, 'expense_total_fen'),
      })).sort((a, b) => b.total - a.total || a.label.localeCompare(b.label, 'zh'));
    }
    const distribution = (field, labels) => Object.entries(labels).map(([key, label]) => {
      const cases = rows.filter(c => c[field] === key);
      return { key, label, count: cases.length, claim_fen: claim(cases) };
    });
    const monthly_trend = Array.from({ length: 12 }, (_, i) => {
      const month = year + '-' + String(i + 1).padStart(2, '0');
      const incoming = rows.filter(c => opened(c).startsWith(month));
      return { month, opened: incoming.length, closed: finished.filter(c => closed(c).startsWith(month)).length,
        claim_fen: claim(incoming) };
    });
    return { summary, charts: {
      by_subsidiary: groups('subsidiary'), by_department: groups('department'),
      by_status: distribution('status', status), by_risk: distribution('risk_level', risk),
      by_type: groups('case_type'), by_stage: groups('stage', active), by_close_method: groups('close_method', finished),
      by_inhouse_lead: groups('inhouse_lead'), by_law_firm: groups('law_firm'), monthly_trend,
    } };
  }
  return { dimensions, columns, yuan, display, matches, years, aggregate };
}
