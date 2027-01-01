import { procedureLabel } from './case-types.js';
import { api, el } from './api.js';

export const attributionLabels = {
  subsidiary: '分子公司归属', department: '所属部门', inhouse_lead: '负责人', law_firm: '承办律所', external_counsel: '代理律师',
};
export const attributionFields = Object.keys(attributionLabels);

export function bindIntakeTabs(form) {
  const dialog = form.parentElement;
  const content = form.querySelector('.intake-content');
  const tabs = [...form.querySelectorAll('[data-intake-tab]')].map(button => ({
    button, key: button.dataset.intakeTab, panel: document.getElementById(button.getAttribute('aria-controls')),
    count: button.querySelector('.intake-count'),
  }));
  const summary = form.querySelector('.intake-modal-foot .meta');
  const error = form.querySelector('[role="alert"]');
  function refresh() {
    const { case_type, procedure, stage } = form.elements;
    summary.textContent = '当前设置：' + [case_type.value, procedureLabel(procedure.value), stage.value].filter(Boolean).join(' · ');
    for (const { panel, count } of tabs) {
      const fields = [...panel.querySelectorAll('[name], .claim-row textarea, .claim-money')].filter(input => {
        for (let p = input; p !== panel; p = p.parentElement) if (p.hidden) return false;
        return true;
      });
      const filled = fields.filter(input => input.value.trim()).length;
      count.textContent = filled + '/' + fields.length;
      count.title = '已填 ' + filled + ' 项，共 ' + fields.length + ' 项';
    }
  }
  function select(key) {
    for (const tab of tabs) {
      tab.panel.hidden = tab.key !== key;
      tab.button.setAttribute('aria-pressed', String(tab.key === key));
    }
    content.scrollTop = 0;
    refresh();
  }
  for (const { button, key } of tabs) button.addEventListener('click', () => select(key));
  form.addEventListener('input', () => { error.hidden = true; refresh(); });
  form.addEventListener('change', refresh);
  form.addEventListener('click', event => {
    if (event.composedPath().some(node => node.classList?.contains('claim-block'))) refresh();
  });
  // 一次提交可能触发多个 invalid，始终定位首个错误，避免后续错误把它藏回去。
  let locating = false;
  form.addEventListener('invalid', event => {
    const tab = tabs.find(t => t.panel.contains(event.target));
    if (!tab) return;
    if (locating) { event.preventDefault(); return; }
    locating = true;
    select(tab.key);
    event.target.focus();
    setTimeout(() => { locating = false; }, 0);
  }, true);
  function close() {
    if (dialog.close) dialog.close();
    else dialog.open = false;
  }
  for (const button of form.querySelectorAll('[data-intake-close]')) button.addEventListener('click', close);
  dialog.addEventListener('click', event => { if (event.target === dialog) close(); });
  function open(key = 'basic') {
    error.hidden = true;
    select(key);
    if (dialog.showModal) dialog.showModal();
    else dialog.open = true;
    const tab = tabs.find(t => t.key === key);
    (key === 'basic' ? form.elements.name : tab.button).focus();
  }
  return { open, close, refresh };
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
