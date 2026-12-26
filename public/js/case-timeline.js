import { api, el, SEV_LABEL, todayStr, toast } from './api.js';

const button = (label, onclick, cls = '') => el('button', { type: 'button', class: 'btn small ' + cls, onclick }, label);
const labels = { events: '程序事件', tasks: '待办', deadlines: '期限', worklog: '工作日志' };
function modal(title, ...nodes) {
  const dialog = el('dialog', { class: 'trace-dialog', 'aria-label': title },
    el('h2', { class: 'p-title' }, title), ...nodes);
  document.body.append(dialog);
  dialog.addEventListener('close', () => dialog.remove());
  dialog.showModal();
  return dialog;
}

function confirmRecalc({ recalc, excluded }) {
  return new Promise(resolve => {
    const dialog = modal('核对期限重算',
      el('h3', {}, '将重算 · ' + recalc.length),
      ...recalc.map(d => el('p', {}, d.name, el('strong', {}, d.old_due + ' → ' + d.new_due))),
      el('h3', {}, '保持原日期 · ' + excluded.length),
      ...excluded.map(d => el('p', {}, d.name + ' · ' + d.due_on, el('small', {}, d.reason))),
      el('div', { class: 'trace-actions' }, button('返回编辑', () => dialog.close()),
        button('确认变更并重算', () => dialog.close('apply'), 'primary')));
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'apply'));
  });
}

function eventTypeField(meta, { case_type, procedure = '' }, existing) {
  const criminal = case_type === '刑事' || String(procedure).startsWith('刑事');
  const admin = case_type === '行政' || String(procedure).startsWith('行政');
  const civil = case_type === '民事' || case_type === '非诉' ||
    ['一审', '二审', '再审', '执行', '仲裁', '非诉'].includes(procedure);
  const groups = meta.event_type_groups || [];
  const byKey = keys => keys.map(key => groups.find(g => g.key === key)).filter(Boolean);
  const all = byKey(['civil', 'admin', 'criminal']);
  const filtered = criminal ? byKey(['criminal', 'civil']) : admin ? byKey(['admin', 'civil'])
    : civil ? byKey(['civil']) : all;
  const select = el('select', { name: 'type', required: '' });
  const toggle = el('input', { type: 'checkbox' });
  const options = types => types.map(({ id, label }) => el('option', { value: id }, label));
  function populate(value) {
    const visible = toggle.checked ? all : filtered;
    const nodes = !visible.length ? options(meta.event_types)
      : visible.length === 1 ? options(visible[0].types)
      : visible.map(g => el('optgroup', { label: g.group }, options(g.types)));
    select.replaceChildren(...nodes);
    // 收起分组时保留跨程序的选中项，也兼容已从词表移除的历史值。
    if (value && ![...select.options].some(o => o.value === value)) {
      const label = meta.event_types.find(t => t.id === value)?.label || value;
      select.append(el('option', { value }, label));
    }
    if (value) select.value = value;
  }
  populate(existing);
  toggle.addEventListener('change', () => populate(select.value));
  return el('div', { class: 'event-type-field' },
    el('label', { class: 'f' }, '事件类型', select),
    filtered.length < all.length ? el('label', { class: 'event-type-toggle' }, toggle, '显示全部程序事件') : null);
}

export function timelineEditor({ id, canWrite, meta, reload, bundle }) {
  const specs = {
    events: [
      ['occurred_on', '发生日期', 'date', true], ['occurred_time', '时刻', 'time'],
      ['location', '地点', 120], ['service_method', '送达方式', 60], ['instrument', '文书或案号', 120], ['note', '备注', 1000],
    ],
    deadlines: [
      ['name', '期限名称', 160, true], ['due_on', '截止日', 'date', true],
      ['severity', '紧急程度', ['normal', 'high', 'critical'].map(key => [key, SEV_LABEL[key]])],
      ['basis', '依据', 300], ['calc_note', '计算说明或备注', 500], ['override_reason', '人工改期原因', 300],
    ],
    tasks: [
      ['title', '标题', 200, true], ['plan_date', '计划日', 'date'], ['due_on', '截止日', 'date'], ['due_time', '截止时刻', 'time'],
      ['priority', '优先级', [['normal', '一般'], ['high', '高'], ['low', '低']]], ['note', '备注', 1000],
    ],
    worklog: [
      ['worked_on', '工作日期', 'date', true], ['content', '进展内容', 2000, true],
      ['minutes', '耗时分钟', 'number'], ['artifacts', '交付物或备注', 500],
    ],
  };

  async function save(kind, row, values, remove = false) {
    const path = '/cases/' + id + '/' + kind + (row ? '/' + row.id : '');
    const body = row ? { ...values, version: row.version } : values;
    const method = remove ? 'DELETE' : row ? 'PATCH' : 'POST';
    let result = await api(path, { method, body });
    if (result.needs_confirm) {
      if (!await confirmRecalc(result)) return false;
      result = await api(path, { method, body: { ...body, confirm: true } });
    }
    const notice = result.derived ? '事件已记录 · 派生 ' + result.derived.deadlines.length +
      ' 条期限、' + result.derived.tasks.length + ' 项待办' : remove ? '已删除' : '已保存';
    toast(notice, 3800);
    await reload().catch(() => toast('写入成功，刷新失败，请重新加载页面'));
    return true;
  }

  function edit(kind, row) {
    const grid = el('div', { class: 'formgrid' });
    const fields = [...specs[kind]];
    const data = bundle();
    if (kind === 'events') grid.append(eventTypeField(meta, data.case, row?.type));
    if (kind === 'deadlines') {
      if (row) fields.push(['status', '状态', [['pending', '待完成'], ['done', '完成'], ['waived', '放弃']]]);
      else fields.push(['trigger_event_id', '关联事件', [['', '不关联'], ...data.events.map(e =>
        [e.id, e.occurred_on + ' · ' + (meta.event_types.find(t => t.id === e.type)?.label || e.type)])]]);
    }
    if (kind === 'tasks') {
      if (row) fields.push(['status', '状态', [['open', '未完成'], ['done', '完成'], ['cancelled', '取消']]]);
      else fields.push(['stage', '阶段', 100], ['deadline_id', '关联期限', [['', '不关联'],
        ...data.deadlines.map(d => [d.id, d.due_on + ' · ' + d.name])]]);
    }
    for (const [name, label, type, required] of fields) {
      const attrs = { name, required: required ? '' : null };
      let input;
      if (Array.isArray(type)) {
        input = el('select', attrs, type.map(([value, title]) => el('option', { value }, title)));
      } else if (typeof type === 'number') {
        input = el(type >= 300 ? 'textarea' : 'input', { ...attrs, maxlength: type });
      } else input = el('input', { ...attrs, type, ...(type === 'number' ? { min: 0, max: 14400 } : {}) });
      if (row) input.value = row[name] ?? '';
      else if (type === 'date' && required) input.value = todayStr();
      else if (name === 'stage') input.value = data.case.stage;
      if (name === 'service_method') input.placeholder = '如公告送达';
      grid.append(el('label', { class: 'f' }, label, input));
    }
    const error = el('p', { role: 'alert' });
    const submit = el('button', { class: 'btn primary', type: 'submit' }, '保存' + labels[kind]);
    const form = el('form', {}, grid, error,
      el('div', { class: 'trace-actions' }, button('取消', () => dialog.close()), submit));
    const dialog = modal((row ? '编辑' : '记录') + labels[kind], form);
    form.onsubmit = async e => {
      e.preventDefault();
      const values = Object.fromEntries(new FormData(form));
      for (const key of ['minutes', 'trigger_event_id', 'deadline_id']) {
        if (key in values) values[key] = values[key] === '' ? null : Number(values[key]);
      }
      submit.disabled = true;
      try {
        if (await save(kind, row, values)) dialog.close();
      } catch (err) { error.textContent = err.message; }
      finally { submit.disabled = false; }
    };
  }
  if (canWrite) for (const b of document.querySelectorAll('[data-add]')) {
    b.addEventListener('click', () => edit(b.dataset.add));
  }
  return function actions(kind, row, runway = false) {
    if (!canWrite) return null;
    const group = el('span', { class: 'trace-actions' });
    if (row.status) {
      const complete = ['pending', 'open'].includes(row.status);
      group.append(button(complete ? '完成' : '重开', async () => {
        const status = complete ? 'done' : kind === 'tasks' ? 'open' : 'pending';
        await save(kind, row, { status }).catch(err => toast(err.message));
      }));
    }
    group.append(button(runway ? '改期' : '编辑', () => edit(kind, row)));
    if (!runway) group.append(button('删除', async () => {
      const warning = kind === 'events' ? '关联期限将保留并解除关联。' : kind === 'deadlines' ? '关联待办将保留并解除关联。' : '';
      if (confirm('删除这条' + labels[kind] + '？' + warning)) await save(kind, row, {}, true).catch(err => toast(err.message));
    }, 'ghost'));
    return group;
  };
}
