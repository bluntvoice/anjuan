import { fillOptions } from './case-attribution.js';
import { el } from './api.js';
import { newPasswordError } from './password-policy.js';
import { bindDisplayName } from './display-name.js';
const $ = id => document.getElementById(id);
const roles = { admin: '管理员', editor: '编辑人员', viewer: '只读人员' };
let current, resetTarget, ownRow;
function message(text) { $('message').textContent = text; }
async function request(url, method = 'GET', body) {
  const response = await fetch('/api' + url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  if (response.status === 401) { location.replace('/login.html'); throw new Error('请重新登录'); }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '操作未完成');
  return data;
}
async function action(button, work) {
  if (button) button.disabled = true;
  message('');
  try { await work(); } catch (error) { message(error.message); } finally { if (button) button.disabled = false; }
}
function checkPassword(password) { const error = newPasswordError(password); if (error) throw new Error(error); }
function bindScope(role, mode, subsidiary, department, creating = false) {
  function sync() {
    mode.disabled = role.value === 'admin';
    if (mode.disabled) mode.value = 'all';
    for (const input of [subsidiary, department]) {
      input.disabled = mode.value !== 'scoped';
      if (input.disabled) input.value = '';
    }
  }
  role.addEventListener('change', () => {
    if (creating) mode.value = role.value === 'viewer' ? 'scoped' : 'all';
    sync();
  });
  mode.addEventListener('change', sync);
  sync();
  return sync;
}
const create = $('create-user').elements;
const syncCreate = bindScope(create.role_key, create.data_scope, create.scope_subsidiary, create.scope_department, true);

function scopeSummary(user) {
  if (user.data_scope === 'scoped') {
    const parts = [user.scope_subsidiary && '分子公司 · ' + user.scope_subsidiary, user.scope_department && '部门 · ' + user.scope_department];
    return '限定：' + parts.filter(Boolean).join(' / ');
  }
  return '全部案件（' + ({ admin: '管理员', viewer: '领导只读', editor: '集团法务' })[user.role_key] + '）';
}

async function bindSessionPolicy() {
  const toggle = $('single-session');
  const status = $('session-policy-status');
  const { policy } = await request('/users/session-policy');
  toggle.checked = policy.single_session_enabled;
  toggle.disabled = false;
  toggle.addEventListener('change', async () => {
    const enabled = toggle.checked;
    toggle.disabled = true;
    status.textContent = '';
    try {
      const saved = await request('/users/session-policy', 'PATCH', { single_session_enabled: enabled });
      toggle.checked = saved.policy.single_session_enabled;
      status.textContent = toggle.checked ? '已开启单点互斥登录' : '已关闭单点互斥登录，允许同账号多端在线';
    } catch (error) {
      toggle.checked = !enabled;
      status.textContent = error.message;
    } finally {
      toggle.disabled = false;
    }
  });
}

async function loadUsers() {
  const [{ users }, options] = await Promise.all([request('/users'), request('/case-options')]);
  fillOptions(options.case_field_options);
  $('users').replaceChildren();
  for (const user of users) {
    const row = document.createElement('tr');
    const title = document.createElement('td'); title.textContent = [user.username, user.display_name].filter(Boolean).join(' / ');
    if (user.id === current.id) ownRow = { user, title };
    const roleCell = document.createElement('td'), select = document.createElement('select');
    select.setAttribute('aria-label', `${user.username} 的角色`);
    for (const [key, text] of Object.entries(roles)) { const option = document.createElement('option'); option.value = key; option.textContent = text; select.append(option); }
    select.value = user.role_key; roleCell.append(select);
    const mode = el('select', { name: 'data_scope', 'aria-label': user.username + ' 的数据范围' },
      el('option', { value: 'all' }, '全部案件'), el('option', { value: 'scoped' }, '限定分子公司或部门'));
    mode.value = user.data_scope || 'all';
    function scopeInput(key, label) {
      const input = el('input', { name: 'scope_' + key, list: 'opt-' + key, placeholder: label, 'aria-label': user.username + ' 的' + label });
      input.value = user['scope_' + key] || '';
      return input;
    }
    const subsidiary = scopeInput('subsidiary', '所属分子公司');
    const department = scopeInput('department', '所属部门');
    bindScope(select, mode, subsidiary, department);
    const scopeCell = el('td', {}, el('div', { class: 'scope-controls' }, el('small', {}, scopeSummary(user)), mode, subsidiary, department));
    const state = el('td', {}, el('span', { class: 'id-status ' + (user.active ? 'is-active' : 'is-inactive') },
      user.active ? '启用' : '停用'));
    const save = document.createElement('button'); save.textContent = '保存角色与范围';
    const toggle = document.createElement('button'); toggle.textContent = user.active ? '停用' : '启用';
    const reset = document.createElement('button'); reset.textContent = '重置密码';
    const update = async body => {
      const data = await request('/users/' + encodeURIComponent(user.id), 'PATCH', { version: user.version, ...body });
      if (data.login_required) location.replace('/login.html'); else { await loadUsers(); message('账号已更新，旧会话已撤销'); }
    };
    save.addEventListener('click', () => action(save, () => update({
      role_key: select.value, data_scope: mode.value, scope_subsidiary: subsidiary.value, scope_department: department.value,
    })));
    toggle.addEventListener('click', () => action(toggle, () => update({ active: !user.active })));
    reset.addEventListener('click', () => { resetTarget = user; $('reset-target').value = user.username; $('reset-password').reset(); $('reset-target').value = user.username; $('reset-password').hidden = false; });
    const operations = el('td', {}, el('div', { class: 'id-ops' }, save, toggle, reset));
    row.append(title, roleCell, scopeCell, state, operations); $('users').append(row);
  }
}
$('logout').addEventListener('click', () => action($('logout'), async () => { await request('/logout', 'POST'); location.replace('/login.html'); }));
$('change-password').addEventListener('submit', event => {
  event.preventDefault(); const button = event.submitter; const form = event.currentTarget;
  action(button, async () => {
    const body = Object.fromEntries(new FormData(form)); checkPassword(body.password);
    await request('/auth/change-password', 'POST', { ...body, version: current.version });
    form.reset(); location.replace('/login.html');
  });
});
$('create-user').addEventListener('submit', event => {
  event.preventDefault(); const form = event.currentTarget;
  action(event.submitter, async () => {
    const body = Object.fromEntries(new FormData(form)); checkPassword(body.password);
    await request('/users', 'POST', body); form.reset(); syncCreate(); await loadUsers(); message('账号已创建');
  });
});
$('reset-password').addEventListener('submit', event => {
  event.preventDefault(); const form = event.currentTarget;
  action(event.submitter, async () => {
    const password = new FormData(form).get('password'); checkPassword(password);
    const data = await request('/users/' + encodeURIComponent(resetTarget.id) + '/reset-password', 'POST', { password, version: resetTarget.version });
    form.reset(); form.hidden = true; resetTarget = null;
    if (data.login_required) location.replace('/login.html'); else { await loadUsers(); message('密码已重置，旧会话已撤销'); }
  });
});
$('cancel-reset').addEventListener('click', () => { $('reset-password').reset(); $('reset-password').hidden = true; resetTarget = null; });
$('refresh').addEventListener('click', () => action($('refresh'), loadUsers));
try {
  current = (await request('/auth/me')).user;
  bindDisplayName($('change-display-name'), current, () => {
    $('current').textContent = `${current.display_name}（${current.username}） · ${roles[current.role_key]}`;
    if (ownRow) {
      Object.assign(ownRow.user, current);
      ownRow.title.textContent = `${current.username} / ${current.display_name}`;
    }
  });
  if (current.role_key === 'admin') {
    $('admin').hidden = false;
    await Promise.all([loadUsers(), bindSessionPolicy()]);
  }
} catch (error) { message(error.message); }
