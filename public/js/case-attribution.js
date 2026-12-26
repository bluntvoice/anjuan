import { api, el } from './api.js';

export const attributionLabels = {
  subsidiary: '分子公司归属', department: '所属部门', inhouse_lead: '负责人', external_counsel: '代理律师', law_firm: '承办律所',
};
export const attributionFields = Object.keys(attributionLabels);

export function bindIntakeFolds(form) {
  for (const chip of form.querySelectorAll('.intake-fold-chip')) {
    const panel = document.getElementById(chip.getAttribute('aria-controls'));
    const title = chip.textContent.slice(2);
    function expand(open) {
      panel.hidden = !open;
      chip.setAttribute('aria-expanded', String(open));
      chip.textContent = (open ? '▾ ' : '+ ') + title;
    }
    chip.addEventListener('click', () => expand(panel.hidden));
    // 收起后仍参与原生校验，先展开才能聚焦错误字段。
    panel.addEventListener('invalid', () => expand(true), true);
  }
}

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

export function bindParentPicker(form, id) {
  const picker = form.elements.parent_case_id;
  picker.addEventListener('focus', async () => {
    const rows = await api('/cases');
    document.getElementById('parent-options').replaceChildren(...rows.filter(c => c.id !== Number(id))
      .map(c => el('option', { value: String(c.id), label: c.name + ' · ' + c.case_no })));
  });
}

export function riskBadge(c) {
  const major = c.risk_level === 'major';
  return el('span', { class: 'pill ' + (major ? 'crit' : c.risk_level === 'important' ? 'warn' : '') },
    major ? '重大风险' : c.risk_level === 'important' ? '重要风险' : '一般风险');
}
