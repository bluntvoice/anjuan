import { api, el } from './api.js';
import { showBeijingTime } from './notify.js';

const timeFields = [
  ['remind_hearing_eve_time', '开庭前一天'],
  ['remind_hearing_day_time', '开庭当天'],
  ['remind_deadline_time', '案件期限提醒时刻'],
];
const numberFields = [
  ['remind_deadline_days_before', '期限提前天数', 30],
  ['remind_task_minutes_before', '待办提前分钟数', 1440],
];
const transfers = '/data-transfers';
const transferPhase = {
  starting: '正在启动', checking_source: '核对源目录及数据', snapshot: '生成 SQLite 一致性快照',
  checking_backup: '核对备份及兼容性', copying: '复制案件文件及必要配置', verifying: '校验完整性',
  complete: '校验完成', interrupted: '上次运行中断',
};
const transferState = { running: '进行中', succeeded: '成功', failed: '失败', unknown: '结果不明' };

function section(title, message, ...content) {
  return el('section', { class: 'panel' }, el('div', { class: 'p-head' }, el('h2', { class: 'p-title' }, title)),
    el('div', { class: 'panel-body' }, el('p', { class: 'muted' }, message), ...content));
}

function settingRow(label, input) {
  return el('label', { class: 'settings-row' }, el('span', { class: 'label' }, label), input);
}

function settingsPanel() {
  const enabled = el('input', { name: 'remind_enabled', type: 'checkbox' });
  const inputs = [
    ...timeFields.map(([key, label]) => [key, label, el('input', { name: key, type: 'time' })]),
    ...numberFields.map(([key, label, max]) => [key, label, el('input', { name: key, type: 'number', min: 0, max, step: 1 })]),
  ];
  const state = el('div', { role: 'status', class: 'muted' });
  const save = el('button', { class: 'btn', type: 'submit', disabled: '' }, '保存提醒规则');
  const reset = el('button', { class: 'btn ghost', type: 'button', disabled: '' }, '恢复默认');
  const form = el('form', {}, settingRow('启用自动提醒', enabled),
    ...inputs.map(([, label, input]) => settingRow(label, input)),
    el('div', { class: 'settings-actions' }, save, reset, state));
  let current;
  function render(result) {
    current = result.settings;
    enabled.checked = current.remind_enabled === 'true';
    for (const [key, , input] of inputs) input.value = current[key];
    save.disabled = reset.disabled = false;
  }
  api('/reminder-settings').then(render).catch(() => { state.textContent = '无法读取提醒规则'; });
  async function update(body) {
    save.disabled = reset.disabled = true;
    try {
      render(await api('/reminder-settings', { method: 'PUT', body }));
      state.textContent = '已保存';
    } catch { state.textContent = '保存失败'; }
    finally { save.disabled = reset.disabled = false; }
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    const next = Object.fromEntries(inputs.map(([key, , input]) => [key, input.value]));
    next.remind_enabled = String(enabled.checked);
    const changed = Object.fromEntries(Object.entries(next).filter(([key, value]) => value !== current[key]));
    if (Object.keys(changed).length) update(changed);
  });
  reset.addEventListener('click', () => {
    if (confirm('恢复共享提醒默认规则？开庭前一天将恢复为北京时间 12:00。')) update({ reset: true });
  });
  return section('共享提醒设置', '所有提醒按北京时间解释。留空可关闭相应档位。软件关闭或电脑关机期间可能错过准时提醒。', form);
}

function directoryInput(label) {
  const input = el('input', { type: 'text', 'aria-label': label, required: '', autocomplete: 'off', spellcheck: 'false' });
  const picker = window.anjianWorkspace ? el('button', {
    type: 'button', class: 'btn ghost',
    onclick: async () => {
      try {
        const selected = await window.anjianWorkspace.chooseDirectory();
        if (selected) {
          input.value = selected;
          input.dispatchEvent(new Event('input'));
        }
      } catch (error) { input.setCustomValidity(error.message); input.reportValidity(); input.setCustomValidity(''); }
    },
  }, '浏览') : null;
  return { input, content: el('div', { class: 'settings-row settings-dir-row' },
    el('span', { class: 'label' }, label), el('div', { class: 'settings-dir-ctrl' }, input, picker)) };
}

function transferPanel() {
  const backupParent = directoryInput('备份目标文件夹');
  const restoreSource = directoryInput('备份文件夹');
  const restoreParent = directoryInput('恢复目标文件夹');
  const inspect = el('button', { class: 'btn ghost', type: 'button' }, '检查备份');
  const inspection = el('p', { class: 'muted', role: 'status' });
  const confirmed = el('input', { type: 'checkbox', required: '' });
  const confirmRow = settingRow('确认恢复到独立新目录，恢复后需要重新登录', confirmed);
  const backupButton = el('button', { class: 'btn', type: 'submit' }, '开始备份');
  const restoreButton = el('button', { class: 'btn', type: 'submit', disabled: '' }, '恢复到新目录');
  const backup = el('form', {}, backupParent.content, backupButton);
  const restore = el('form', {}, restoreSource.content,
    el('div', { class: 'settings-actions' }, inspect, inspection), restoreParent.content, confirmRow, restoreButton);
  const jobs = el('div', { class: 'panel-body', role: 'status', 'aria-live': 'polite' });
  let inspected;
  let busy = false;
  let submitting = false;
  let timer;
  let pending;
  function buttons() {
    backupButton.disabled = submitting || busy;
    restoreButton.disabled = submitting || busy || !inspected;
  }

  function renderJob(job) {
    const label = job.kind === 'backup' ? '备份' : '恢复';
    const details = [transferState[job.state], transferPhase[job.phase], job.error].filter(Boolean);
    if (job.state === 'succeeded' && job.kind === 'restore') details.push('恢复完成。打开恢复目录后需重新登录。');
    return el('div', { class: 'settings-row' }, el('div', {}, el('strong', {}, label, ' · ', showBeijingTime(job.created_at)),
      el('p', {}, details.join(' · ')), job.result_path ? el('code', {}, job.result_path) : null));
  }

  async function refresh() {
    clearTimeout(timer);
    try {
      const rows = await api(transfers);
      busy = rows.some(job => job.state === 'running');
      jobs.replaceChildren(...(rows.length ? rows.map(renderJob) : [el('p', { class: 'muted' }, '暂无备份和恢复记录')]));
      if (busy) timer = setTimeout(refresh, 1200);
    } catch {
      jobs.textContent = '暂时无法读取操作状态';
      if (busy) timer = setTimeout(refresh, 2500);
    }
    buttons();
  }

  async function start(kind, input) {
    submitting = true;
    buttons();
    const request = JSON.stringify([kind, input]);
    if (pending?.request !== request) pending = { request, key: crypto.randomUUID() };
    try {
      await api(`${transfers}/${kind}`, { body: { ...input, request_key: pending.key } });
      pending = undefined;
      await refresh();
    } catch (error) {
      if (error.status >= 400 && error.status < 500) pending = undefined;
      await refresh();
    } finally { submitting = false; buttons(); }
  }

  restoreSource.input.addEventListener('input', () => {
    inspected = undefined;
    confirmed.checked = false;
    inspection.textContent = '';
    buttons();
  });
  inspect.addEventListener('click', async () => {
    const backup = restoreSource.input.value.trim();
    inspected = undefined;
    inspect.disabled = true;
    buttons();
    inspection.textContent = '正在核对文件摘要和数据库';
    try {
      const info = await api(transfers + '/inspect', { body: { backup } });
      if (restoreSource.input.value.trim() !== backup) return;
      inspected = { backup, backupId: info.backup_id };
      inspection.textContent = `兼容 · ${showBeijingTime(info.created_at)} · 版本 ${info.app_version} · ${info.objects.attachments} 项附件`;
    } catch (error) { inspection.textContent = error.message; }
    finally { inspect.disabled = false; buttons(); }
  });
  backup.addEventListener('submit', event => {
    event.preventDefault();
    start('backup', { parent: backupParent.input.value.trim() });
  });
  restore.addEventListener('submit', event => {
    event.preventDefault();
    if (inspected && confirmed.checked) start('restore', { ...inspected, parent: restoreParent.input.value.trim(), confirm: true });
  });
  window.addEventListener('pagehide', () => clearTimeout(timer), { once: true });
  refresh();

  return section('备份与恢复', '备份保存案件数据库、附件和必要配置。选择本机目录，备份与恢复均创建独立子目录。',
    el('h3', {}, '创建备份'), backup, el('h3', {}, '从备份恢复'), restore, el('h3', {}, '操作记录'), jobs);
}

export function mountProfileOperations(target) {
  target.replaceChildren(settingsPanel(), transferPanel());
}
