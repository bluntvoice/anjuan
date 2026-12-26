// SPDX-License-Identifier: AGPL-3.0-only
// Copyright © 2026 缪奇川
// 改编自 MiaoQichuan/new-litigation-visualization v3.1.0 案件看板，2026-12-26 修改。

import { api, el, toast } from './api.js';
import { mountNav, mayWriteCases } from './nav.js';
import { renderBoard } from './case-board-render.js';

const user = await mountNav();
const id = new URLSearchParams(location.search).get('id');
if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) {
  location.replace('/cases.html');
  throw new Error('案件编号不正确');
}
const base = '/cases/' + id;
const ui = {};
let data;
const actions = { back: '/case.html?id=' + id, exportUrl: '/api' + base + '/chronology/export.html?include_source=' };
if (mayWriteCases(user)) Object.assign(actions, { material, fact, source, decide });

async function refresh() {
  data = await api(base + '/chronology');
  renderBoard(data, actions, ui);
}

function editor(title, fields, save, remove) {
  const dialog = el('dialog', { class: 'cb-editor', 'aria-label': title });
  const form = el('form', {}, el('h2', {}, title));
  for (const [name, label, value, type = 'text', required = false] of fields) {
    let field;
    if (Array.isArray(type)) {
      field = el('select', { name }, type.map(([key, text]) => el('option', { value: key }, text)));
    } else if (type === 'textarea') {
      field = el('textarea', { name, rows: name === 'raw_text' ? 7 : 3 });
    } else field = el('input', { name, type });
    field.value = value ?? '';
    field.required = required;
    form.append(el('label', {}, label, field));
  }
  const message = el('div', { class: 'cb-warning', role: 'alert' });
  const submit = el('button', { type: 'submit', class: 'btn primary' }, '保存');
  const buttons = el('div', { class: 'cb-row' }, submit,
    el('button', { type: 'button', class: 'btn', onclick: () => dialog.close() }, '取消'));
  async function commit(work) {
    if (submit.disabled) return;
    submit.disabled = true;
    try {
      await work();
      dialog.close();
      await refresh();
    } catch (error) {
      message.textContent = error.data?.errors?.join('；') || error.message;
    } finally { submit.disabled = false; }
  }
  if (remove) buttons.append(el('button', { type: 'button', class: 'btn', onclick: () => {
    if (confirm('确认删除这条记录及关联来源？原文件会保留。')) commit(remove);
  } }, '删除'));
  form.addEventListener('submit', event => {
    event.preventDefault();
    commit(() => save(Object.fromEntries(new FormData(form))));
  });
  form.append(message, buttons);
  dialog.append(form);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  document.body.append(dialog);
  dialog.showModal();
  return form;
}

function material(m = {}) {
  const url = base + '/materials' + (m.id ? '/' + m.id : '');
  editor(m.id ? '编辑材料' : '新增材料', [
    ['name', '材料名称', m.name, 'text', true],
    ['code', '出处编号（留空自动生成）', m.code],
    ['kind', '材料类型', m.kind || 'record', [['record', '书证'], ['edata', '电子数据'], ['statement', '当事人陈述'], ['testimony', '证人证言']]],
    ['rel_path', '案件夹相对路径（TXT、MD、PDF）'],
    ['raw_text', '或粘贴材料原文，保留原始分行', '', 'textarea'],
  ], input => {
    if (!input.raw_text) delete input.raw_text;
    if (m.id) {
      input.version = m.version;
      if (!input.rel_path) delete input.rel_path;
    }
    return api(url, { method: m.id ? 'PATCH' : 'POST', body: input });
  }, m.id ? () => api(url, { method: 'DELETE', body: { version: m.version } }) : null);
}

function fact() {
  editor('新增事实', [
    ['content', '事实标题（请从引语中照录或删减）', '', 'textarea', true],
    ['occurred_on', '登记日期', '', 'date'],
    ['fact_type', '事实类型（如签约、付款）'],
    ['fact_state', '状态', 'occ', [['occ', '已发生'], ['agr', '约定'], ['est', '推定']]],
    ['fact_kind', '时间类型', 'point', [['point', '单点'], ['range', '区间']]],
    ['thread_title', '所属线索'],
  ], async input => {
    const created = await api(base + '/facts', { body: input });
    Object.assign(ui, { selected: created.id, view: 2, query: '', pending: false, conflicts: false, key: false, narrative: false });
  });
}

function source(f, s = {}) {
  if (!data.materials.length) { toast('请先新增材料'); material(); return; }
  const url = base + '/facts/' + f.id + '/sources' + (s.id ? '/' + s.id : '');
  const form = editor(s.id ? '编辑来源' : '新增来源', [
    ['material_id', '出处材料', s.material_id || data.materials[0].id, data.materials.map(m => [m.id, m.code + ' ' + m.name])],
    ['quote', '连续引语 · ' + f.content, s.quote, 'textarea', true],
    ['extra_quotes', '补充引语（每行一条）', s.extra_quotes?.join('\n'), 'textarea'],
    ['location', '出处位置（页码、段落）', s.location],
    ['date_precision', '日期精度', s.date_precision || 'none', [['none', '无日期'], ['day', '日'], ['month', '月'], ['range', '区间'], ['approx', '大致日期'], ['arange', '大致区间']]],
    ['raw_date', '日期原文', s.raw_date],
    ['date_start', '起日（YYYY-MM-DD 或 YYYY-MM）', s.date_start],
    ['date_end', '止日（区间必填）', s.date_end, 'date'],
    ['amount', '金额（元，最多两位小数）', s.amount_fen == null ? '' : String(BigInt(s.amount_fen) / 100n) + '.' + String(BigInt(s.amount_fen) % 100n).padStart(2, '0')],
    ['is_statement', '陈述属性', s.is_statement ?? '', [['', '自动判断'], [1, '当事人陈述'], [0, '非陈述']]],
  ], input => {
    input.material_id = Number(input.material_id);
    input.extra_quotes = input.extra_quotes.split('\n').filter(q => q.trim());
    input.is_statement = input.is_statement === '' ? null : Number(input.is_statement);
    if (s.id) input.version = s.version;
    return api(url, { method: s.id ? 'PATCH' : 'POST', body: input });
  }, s.id ? () => api(url, { method: 'DELETE', body: { version: s.version } }) : null);
  const preview = el('pre', { class: 'cb-preview' });
  const picker = form.elements.material_id;
  picker.parentElement.after(preview);
  const show = () => {
    preview.textContent = data.materials.find(m => m.id === Number(picker.value)).lines.join('\n');
  };
  picker.addEventListener('change', show);
  show();
}

async function decide(f, input) {
  try {
    await api(base + '/facts/' + f.id + '/decision', { method: 'PUT', body: { ...input, version: f.decision.version } });
    await refresh();
  } catch (error) { toast(error.message); }
}

try { await refresh(); }
catch (error) { document.getElementById('case-board').textContent = error.message; }
