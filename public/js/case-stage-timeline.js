// 只读投影。程序词表来自详情接口，日期只取已记录的事件、案件字段和规则引擎结果。
const eventStages = {
  __proto__: null,
  signed: ['立案准备', '申请准备', '上诉准备', '接受委托', '接洽'],
  filed: ['已立案', '已受理', '立案受理', '立案'],
  fee_notice: ['已立案', '已受理'], summons: ['庭前准备', '开庭', '审查听证'],
  served: ['送达答辩', '答辩举证'], evidence_notice: ['举证', '举证质证', '答辩举证'],
  hearing: ['开庭', '审查听证'], judgment_announced: ['宣判', '待裁判'],
  judgment_served: ['上诉期', '待裁判'], ruling_served: ['上诉期', '待裁判', '已裁定'],
  mediation_served: ['待裁判', '待裁决'], judgment_effective: ['已生效'],
  execution_filed: ['申请准备'], settlement: ['进行中'], admin_appeal_received: ['上诉准备'],
  hearing_scheduled: ['庭前准备', '开庭'], court_accepted: ['立案受理', '庭前准备'],
  admin_reconsideration_received: ['已申请'], reconsideration_accepted: ['已受理'],
  reconsideration_copy_served: ['答复举证'], reconsideration_hearing_date: ['审理中'],
  reconsideration_decision_served: ['已决定'], indictment_served: ['收到起诉书'],
  second_instance_accepted: ['立案受理'], approval_requested: ['提请批捕应对'],
  returned_investigation: ['退回补充侦查'], transferred_prosecution: ['侦查终结移送', '阅卷'],
  reported: ['接报案'], accepted: ['受案'], case_filed: ['立案'], file_refused: ['不予立案'],
};

function date(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value ? value : '';
}
const days = (from, to) => (Date.parse(to) - Date.parse(from)) / 86400000;

export function caseStageTimeline(bundle, today) {
  const { case: c, events = [], deadlines = [], elapsed = [] } = bundle;
  const todayDate = date(today);
  const stages = [...new Set([...(bundle.stages || []), c.stage].filter(Boolean))];
  const current = stages.indexOf(c.stage);
  const known = bundle.stages?.includes(c.stage);
  const nodes = stages.map((stage, i) => ({
    stage, current: i === current, completed: Boolean(known && i < current),
    scheduled: false, entries: [], hint: '',
  }));
  const byStage = new Map(nodes.map(node => [node.stage, node]));
  const find = (...names) => byStage.get(names.find(name => byStage.has(name)));
  const records = events.filter(e => date(e.occurred_on)).sort((a, b) => a.occurred_on.localeCompare(b.occurred_on));
  const filed = records.find(e => e.type === 'filed')?.occurred_on;
  const accepted = date(c.accepted_at);
  const anchor = filed || accepted || date(c.created_at?.slice(0, 10));
  const origin = filed ? '立案' : accepted ? '收案' : '建档';
  function add(node, on, label, type = 'event', extra = '') {
    if (!node || !date(on)) return;
    const offset = anchor ? days(anchor, on) : null;
    const span = offset == null || !offset ? '' : origin + (offset > 0 ? '后 ' : '前 ') + Math.abs(offset) + ' 天';
    const left = todayDate ? days(todayDate, on) : null;
    let countdown = '';
    if (type === 'deadline' && left != null) {
      countdown = left < 0 ? '逾期 ' + -left + ' 天' : left ? '剩 ' + left + ' 天' : '今日截止';
    }
    if (type === 'scheduled') {
      node.scheduled = true;
      countdown = left ? left + ' 天后' : '今日';
    }
    const display = todayDate && on.startsWith(todayDate.slice(0, 4)) ? on.slice(5) : on;
    const text = [label, display, countdown, extra, span].filter(Boolean).join(' · ');
    if (!node.entries.some(item => item.text === text)) {
      node.entries.push({ on, type, text, offset, overdue: type === 'deadline' && left != null && left < 0 });
    }
  }

  if (!filed && anchor) add(nodes[0], anchor, origin);
  const byEvent = new Map();
  for (const e of records) {
    const node = find(...(eventStages[e.type] || []));
    if (e.id != null) byEvent.set(e.id, node);
    const hearing = e.type === 'hearing';
    const scheduled = hearing && todayDate && e.occurred_on >= todayDate;
    const label = { signed: '签约', filed: '立案受理', served: '应诉通知', evidence_notice: '举证通知',
      fee_notice: '缴费通知', summons: '收到传票', court_accepted: '法院受理', hearing_scheduled: '确定开庭日期',
      admin_appeal_received: '收到上诉状', judgment_announced: '宣判',
      judgment_served: '判决送达', ruling_served: '裁定送达', mediation_served: '调解书送达',
      execution_filed: '申请执行', settlement: '和解' }[e.type];
    add(node, e.occurred_on, label, scheduled ? 'scheduled' : 'event',
      hearing ? [e.occurred_time, e.location].filter(Boolean).join(' · ') : '');
  }
  if (date(c.stage_entered_at) && !nodes[current]?.entries.length) add(nodes[current], c.stage_entered_at, '进入阶段');
  add(find('已完结', '已结案', '终本终结', '已终结', '已裁决') || nodes[current], c.closed_on, '结案');

  const decision = find('待裁判', '待宣判', '待裁决', '审理中');
  for (const d of deadlines) {
    if (d.status && d.status !== 'pending') continue;
    const key = [d.rule_id, d.name].join(' ');
    const trial = /审限|trial\d|_trial_/.test(key);
    const target = trial ? decision
      : /appeal|上诉期|抗诉期/.test(key) ? find('上诉期')
      : /defense|jurisdiction|答辩|管辖权/.test(key) ? find('送达答辩', '答辩举证', '答复举证')
      : /evidence|举证/.test(key) ? find('举证', '举证质证', '答辩举证', '答复举证')
      : /fee_deadline|预交诉讼费/.test(key) ? find('已立案', '已受理')
      : /开庭前/.test(key) ? find('庭前准备', '开庭')
      : /申请执行|申请再审|申请复议/.test(key) ? find('申请准备') : null;
    const node = target || byEvent.get(d.trigger_event_id) || (d.advisory && decision);
    add(node, d.due_on, (d.advisory ? '参考 · ' : '') + (d.name || 'DDL'), d.advisory ? 'reference' : 'deadline');
  }
  for (const item of elapsed) {
    const node = (/审限/.test(item.rule_name) && decision) || byEvent.get(item.event_id)
      || find(...(eventStages[item.event_type] || [])) || nodes[current];
    for (const reminder of item.reminders || []) {
      add(node, reminder.due_on, '参考 · ' + [item.rule_name, reminder.label].filter(Boolean).join(' · '), 'reference');
    }
    if (!item.reminders?.length) add(node, item.occurred_on, item.rule_name || '经过时间', 'reference', item.elapsed_text);
  }
  const appeal = find('上诉期');
  if (appeal && !appeal.completed && !appeal.entries.length) {
    if (['一审', '民事一审', '行政一审'].includes(c.procedure)) appeal.hint = '一般为判决送达后 15 日内';
    if (c.procedure === '刑事一审') appeal.hint = '判决送达后 10 日内';
  }
  return nodes;
}

export function hasStageDate(node) {
  return node.current || node.completed || node.scheduled || node.entries.length > 0;
}
