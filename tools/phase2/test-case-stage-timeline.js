import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { caseStageTimeline, hasStageDate } from '../../public/js/case-stage-timeline.js';

const procedures = Object.assign({}, ...['', '_admin', '_criminal'].map(suffix =>
  JSON.parse(readFileSync(new URL('../../rules/stage_templates' + suffix + '.json', import.meta.url), 'utf8')).procedures));
const today = '2028-03-01';
const event = (type, occurred_on, extra = {}) => ({ type, occurred_on, ...extra });
function timeline(procedure, stage, extra = {}, fields = {}) {
  const bundle = { case: { procedure, stage, ...fields }, stages: procedures[procedure], ...extra };
  const before = structuredClone(bundle);
  const result = caseStageTimeline(bundle, today);
  assert.deepEqual(caseStageTimeline(bundle, today), result);
  assert.deepEqual(bundle, before);
  return result;
}
const first = timeline('一审', '举证', {
  events: [event('hearing', '2028-03-03', { occurred_time: '09:30', location: '第二法庭' }),
    event('filed', '2028-02-27', { id: 1 }), event('served', '2028-02-28'), event('evidence_notice', '2028-02-29')],
  deadlines: [
    { rule_id: 'defense_period', due_on: '2028-02-29', status: 'pending' },
    { name: '举证', due_on: today }, { name: '举证', due_on: '2028-03-05' },
    { name: '举证', due_on: '2028-03-15', status: 'waived' },
    { name: '一审审限', trigger_event_id: 1, advisory: 1, due_on: '2028-08-27' },
  ],
  elapsed: [{ rule_name: '审限', event_id: 1, reminders: [{ label: '三个月', due_on: '2028-05-27' }] }],
}, { accepted_at: '2028-02-01', created_at: '2027-11-01 09:05:00' });
assert.deepEqual(first.map(n => n.stage), procedures.一审);
assert.deepEqual(first.filter(hasStageDate).map(n => n.stage), procedures.一审.slice(0, 6));
assert(first[0].completed && first[3].current && first[4].scheduled);
assert.match(first[2].entries[1].text, /逾期 1 天/);
assert(first[2].entries[1].overdue);
assert.match(first[3].entries[1].text, /今日截止/);
assert.match(first[3].entries[2].text, /剩 4 天/);
assert.equal(first[3].entries.length, 3);
assert.match(first[4].entries[0].text, /03-03 · 2 天后 · 09:30 · 第二法庭 · 立案后 5 天/);
assert.deepEqual(first[5].entries.map(e => e.type), ['reference', 'reference']);
assert.match(first[6].hint, /判决送达后 15 日内/);
const final = timeline('一审', '归档', { events: [event('judgment_served', '2028-02-10'), event('judgment_effective', '2028-02-26')],
  deadlines: [{ rule_id: 'appeal_judgment', due_on: '2028-02-25' }] }, { closed_on: '2028-02-27' });
assert.deepEqual(final.slice(6).map(n => n.entries.length), [2, 1, 1]);
assert.equal(final[6].hint, '');
for (const [procedure, stages] of Object.entries(procedures)) {
  const empty = timeline(procedure, stages[0]);
  assert(empty.every(n => !n.entries.length && !n.scheduled));
  assert.deepEqual(empty.filter(hasStageDate).map(n => n.stage), [stages[0]]);
}
for (const [procedure, type, stage] of [
  ['二审', 'evidence_notice', '举证质证'], ['再审', 'hearing', '审查听证'], ['执行', 'execution_filed', '申请准备'],
  ['仲裁', 'filed', '已受理'], ['非诉', 'signed', '接洽'], ['行政复议', 'reconsideration_accepted', '已受理'],
  ['刑事一审', 'indictment_served', '收到起诉书'],
]) {
  const nodes = timeline(procedure, stage, { events: [event(type, today)] }, { accepted_at: '2028-02-29' });
  assert.equal(nodes.find(n => n.current).entries.at(-1).offset, type === 'filed' ? 0 : 1);
}
for (const [procedure, days] of [['行政一审', 15], ['刑事一审', 10]]) {
  assert(timeline(procedure, '开庭').find(n => n.stage === '上诉期').hint.includes(days + ' 日内'));
}
const hearings = timeline('一审', '开庭', { events: [event('hearing', today), event('hearing', '2028-02-29'),
  event('hearing', '2028-02-30')] }, { created_at: '2028-02-27 10:30:00' })[4];
assert.deepEqual(hearings.entries.map(e => e.type), ['event', 'scheduled']);
assert.match(hearings.entries[1].text, /今日 · 建档后 3 天/);
const summons = timeline('一审', '举证', { events: [event('summons', today)] })[4];
assert(!summons.scheduled && summons.entries[0].text.includes('收到传票'));
const execution = timeline('执行', '已立案', { deadlines: [{ name: '申请执行期', due_on: today }] });
assert.match(execution[0].entries[0].text, /今日截止/);
const custom = timeline('临时程序', '复核中', { stages: ['准备', '审查'] });
assert.deepEqual(custom.filter(hasStageDate).map(n => n.stage), ['复核中']);
assert.deepEqual(caseStageTimeline({ case: {} }, today), []);
console.log('Case stage timeline passed');
