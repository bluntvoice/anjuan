import { el } from './api.js';

export const attributionLabels = {
  subsidiary: '分子公司归属', department: '所属部门', inhouse_lead: '企业法务负责人', external_counsel: '代理律师',
};
export const attributionFields = Object.keys(attributionLabels);

export function fillOptions(options = {}, saved = {}) {
  for (const key of attributionFields) {
    const list = document.getElementById('opt-' + key);
    if (!list) continue;
    const values = new Set(options[key] || []);
    if (saved[key]) values.add(saved[key]);
    list.replaceChildren(...[...values].sort().map(value => el('option', { value })));
  }
}

export function lockScope(form, user) {
  if (user.role_key !== 'editor' || user.data_scope !== 'scoped') return;
  for (const key of ['subsidiary', 'department']) {
    const fixed = user['scope_' + key];
    if (!fixed) continue;
    form.elements[key].value = fixed;
    form.elements[key].readOnly = true;
    form.elements[key].title = '由账号数据范围限定';
  }
}
