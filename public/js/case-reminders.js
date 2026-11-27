import { api, el } from './api.js';
import { showBeijingTime } from './notify.js';

export async function mountCaseReminders(target, id, canWrite) {
  const endpoint = `/cases/${id}/reminders`;
  const list = el('div');
  const title = el('input', { name: 'title', maxlength: 160, required: '' });
  const fireAt = el('input', { type: 'datetime-local', name: 'fire_at_local', required: '' });
  const submit = el('button', { type: 'submit', class: 'btn small' }, '添加提醒');
  const cancelEdit = el('button', { type: 'button', class: 'btn ghost small', hidden: '' }, '取消编辑');
  const form = el('form', { class: 'settings-row' },
    el('label', {}, '标题 ', title), el('label', {}, '北京时间 ', fireAt), submit, cancelEdit);
  let editing;

  function reset() {
    editing = undefined;
    form.reset();
    submit.textContent = '添加提醒';
    cancelEdit.hidden = true;
  }
  cancelEdit.addEventListener('click', reset);

  async function render() {
    const rows = await api(endpoint);
    list.replaceChildren(...rows.map(row => {
      const manual = canWrite && row.origin === 'manual';
      const edit = manual ? el('button', { type: 'button', class: 'btn ghost small', onclick: () => {
        editing = row;
        title.value = row.title;
        fireAt.value = new Date(Date.parse(row.fire_at) + 8 * 3600_000).toISOString().slice(0, 16);
        submit.textContent = '保存提醒';
        cancelEdit.hidden = false;
        title.focus();
      } }, '修改') : null;
      const cancel = manual ? el('button', { type: 'button', class: 'btn ghost small', onclick: async () => {
        if (!confirm('取消这条提醒？')) return;
        try {
          await api(`${endpoint}/${row.id}/cancel`, { body: { version: row.version } });
          if (editing?.id === row.id) reset();
          await render();
        } catch { /* api reports errors */ }
      } }, '取消提醒') : null;
      return el('div', { class: 'settings-row' }, el('span', {}, row.title),
        el('small', {}, showBeijingTime(row.fire_at)), edit, cancel);
    }));
    if (!rows.length) list.append(el('p', { class: 'muted' }, '暂无待触发提醒'));
  }
  form.addEventListener('submit', async event => {
    event.preventDefault();
    submit.disabled = true;
    const body = { title: title.value, fire_at_local: fireAt.value };
    try {
      if (editing) await api(`${endpoint}/${editing.id}`, { method: 'PATCH', body: { ...body, version: editing.version } });
      else await api(endpoint, { body });
      reset();
      await render();
    } catch { /* api reports errors */ }
    finally { submit.disabled = false; }
  });
  target.replaceChildren(list, canWrite ? form : document.createTextNode(''));
  await render();
}
