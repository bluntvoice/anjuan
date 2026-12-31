import { api, el } from './api.js';
import { showBeijingTime } from './notify.js';
import { CURRENCIES } from './currency.js';
import { syncPanel } from './sync-panel.js';
import { lanSharePanel } from './lan-share-panel.js';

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
  const save = el('button', { class: 'btn primary', type: 'submit', disabled: '' }, '保存提醒规则');
  const reset = el('button', { class: 'btn', type: 'button', disabled: '' }, '恢复默认');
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
    type: 'button', class: 'btn',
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
  const inspect = el('button', { class: 'btn', type: 'button' }, '检查备份');
  const inspection = el('p', { class: 'muted', role: 'status' });
  const confirmed = el('input', { type: 'checkbox', required: '' });
  const confirmRow = settingRow('确认恢复到独立新目录，恢复后需要重新登录', confirmed);
  const backupButton = el('button', { class: 'btn primary', type: 'submit' }, '开始备份');
  const restoreButton = el('button', { class: 'btn danger', type: 'submit', disabled: '' }, '恢复到新目录');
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

function fxPanel() {
  const enabled = el('input', { name: 'fx_enabled', type: 'checkbox' });
  const save = el('button', { class: 'btn primary', type: 'submit', disabled: '' }, '保存汇率设置');
  const sync = el('button', { class: 'btn', type: 'button', disabled: '' }, '立即同步今日汇率');
  const state = el('div', { role: 'status', class: 'muted' });
  const ratesBody = el('div', { class: 'fx-rate-grid' });
  const ratesFold = el('details', { class: 'fx-rate-fold', hidden: '' },
    el('summary', {}, '查看已缓存官方汇率明细'),
    ratesBody,
  );
  const form = el('form', {},
    settingRow('允许联网查询官方汇率并在统计总览按人民币折算总金额', enabled),
    el('div', { class: 'settings-actions' }, save, sync, state),
    ratesFold,
  );
  let current = false;

  function render(result) {
    current = Boolean(result.enabled);
    enabled.checked = current;
    save.disabled = false;
    sync.disabled = !current;
    const fx = result.fx || {};
    if (!current) {
      state.textContent = '当前已关闭（软件保持 100% 离线零外联）';
    } else if (fx.ready) {
      const parts = [];
      if (fx.pboc_date) parts.push('人行中间价 ' + fx.pboc_date);
      if (fx.boc_date) parts.push('中行越南盾折算价 ' + fx.boc_date);
      if (fx.sync_error) parts.push(fx.sync_error);
      state.textContent = parts.join(' · ') || '已开启并缓存汇率';
    } else {
      state.textContent = fx.sync_error || '已开启，点击「立即同步今日汇率」或打开统计总览时自动获取';
    }
    const rates = fx.rates;
    if (rates && Object.keys(rates).length > 1) {
      ratesFold.hidden = false;
      const items = CURRENCIES.filter(c => c.code !== 'CNY' && rates[c.code]).map(c => {
        const r = rates[c.code];
        return el('div', { class: 'fx-rate-item' },
          el('span', { class: 'fx-rate-code' }, c.code + ' · ' + c.name),
          el('b', { class: 'fx-rate-val' }, r.quote),
          el('small', { class: 'muted' }, r.source === 'boc' ? '中行折算价' : '人行中间价'),
        );
      });
      ratesBody.replaceChildren(...items);
    } else {
      ratesFold.hidden = true;
    }
  }

  api('/fx-settings').then(render).catch(() => { state.textContent = '无法读取汇率设置'; });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    save.disabled = sync.disabled = true;
    state.textContent = enabled.checked ? '正在保存并同步官方汇率…' : '正在保存…';
    try {
      const result = await api('/fx-settings', { method: 'PUT', body: { enabled: enabled.checked } });
      render(result);
    } catch (error) {
      state.textContent = error.message || '保存失败';
      save.disabled = false;
      sync.disabled = !current;
    }
  });

  sync.addEventListener('click', async () => {
    save.disabled = sync.disabled = true;
    state.textContent = '正在向中国外汇交易中心与中国银行同步最新汇率…';
    try {
      const result = await api('/fx-rates/refresh', { method: 'POST', body: {} });
      render(result);
    } catch (error) {
      state.textContent = error.message || '同步失败';
      save.disabled = false;
      sync.disabled = !current;
    }
  });

  return section(
    '多币种汇率换算（可选联网）',
    '默认关闭，保持 100% 离线零外联。开启后，仅在每日首次打开统计总览或手动点击同步时，向中国人民银行授权中国外汇交易中心（10 种外币中间价）与中国银行外汇牌价（越南盾折算价）发起只读查询并缓存到本地。',
    form,
  );
}

export function mountProfileOperations(target) {
  target.replaceChildren(lanSharePanel(), syncPanel(), fxPanel(), settingsPanel(), transferPanel());
}
