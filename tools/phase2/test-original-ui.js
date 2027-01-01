import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { amountSummary } from '../../public/js/case-claims.js';
import { icon } from '../../public/js/icons.js';
import { overviewModel } from '../../public/js/overview-model.js';
import { renderOverview } from '../../public/js/overview-render.js';
import { Element, loadDocument } from './renderer-dom.js';
import { CASE_TYPE_FORM_ORDER } from '../../public/js/case-types.js';

const now = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });
const caseRow = { id: 8, name: '合成案件甲', subsidiary: '甲公司', department: '法务部', inhouse_lead: '张法务', external_counsel: '李律师', law_firm: '甲律所', procedure: '一审', stage: '待受理', status: 'active', version: 7 };
const sampleAmounts = [
  { currency: 'CNY', amount_fen: 1000000, amount: '10000.00', label: '本金' },
  { currency: 'USD', amount_fen: 1000000, amount: '10000.00', label: '' },
];
const numbered = '1. CNY ¥10,000.00 · 本金\n2. USD $10,000.00';
assert.equal(amountSummary({ claim_items: sampleAmounts }), numbered);
assert.equal(amountSummary({ claim_items: sampleAmounts.slice(0, 1) }), 'CNY ¥10,000.00 · 本金');
assert.equal(amountSummary({ currency: 'CNY', claim_amount_fen: Number.MAX_SAFE_INTEGER }), 'CNY ¥90,071,992,547,409.91');
assert.equal(amountSummary({ claim_items: [] }), '');
const deadline = { id: 23, name: '合成期限', due_on: now, severity: 'critical', status: 'pending',
  days_left: 0, case_id: 8, case_name: caseRow.name, advisory: 0 };
const task = { id: 29, title: '合成待办', plan_date: now, due_on: now, due_time: '', status: 'open',
  priority: 'normal', origin: 'manual', case_id: 8, case_name: caseRow.name };
const options = { case_field_options: { subsidiary: ['甲公司'], department: ['法务部'], inhouse_lead: ['张法务'], external_counsel: ['李律师'], law_firm: ['甲律所'] },
  case_types: ['民事'], procedures: { 一审: ['待受理', '审查'], 刑事侦查: ['侦查'], 行政复议: ['申请准备'], 非诉: ['接洽'] }, criminal_fields: [],
  contact_roles: ['其他'], stage_labels: [], event_types: [{ id: 'hearing', label: '开庭' }], law_texts: [], advisory_notes: {} };
const reads = {
  '/lan-share/state': { supported: true, mode: 'desktop', enabled: false, running: false, port: 3800, actual_port: 3800,
    addresses: [
      { address: '192.168.1.28', interfaceName: 'WLAN', url: 'http://192.168.1.28:3800', virtual: false, recommended: true },
      { address: '172.19.2.1', interfaceName: 'vEthernet <img>', url: 'http://172.19.2.1:3800', virtual: true, recommended: false },
    ] },
  '/app/changelog': { version: '1.1.0', date: '2026-12-28', notes: '### 本地日志\n- **同步** <img onerror=bad()>' },
  '/notifications': [], '/notifications/status': { enabled: true, unread: 0, overdue: 0 },
  '/case-options': options,
  '/cases': [{ ...caseRow, claim_items: sampleAmounts, exposure_items: sampleAmounts }, { ...caseRow, claim_items: sampleAmounts.slice(0, 1), id: 9, name: '合成案件乙', status: 'closed' }],
  '/cases/8': { case: { ...caseRow, claim_items: sampleAmounts, award_items: sampleAmounts, settled_items: sampleAmounts.slice(0, 1), exposure_items: sampleAmounts }, stages: [...options.procedures.一审, '开庭', '归档'], condition_warnings: [],
    events: [{ id: 27, type: 'hearing', occurred_on: now, note: '合成开庭' }],
    deadlines: [deadline], tasks: [task], worklog: [{ id: 31, worked_on: now, content: '合成日志' }],
    attachments: [{ id: 18, entity: 'event', entity_id: 27, rel_path: '证据整理/材料.txt' }],
    contacts: [{ id: 17, name: '合成联系人', role: '其他', version: 1 }], participants: [] },
  '/cases/8/facts': [{ id: 12, content: '合成事实', version: 1 }],
  '/cases/8/fees': { totals: { unpaid_fen: '1533', paid_fen: '0', legacy_count: 3 }, items: [
    { id: 1, agreed_amount: '17.03', payable_percent: '90.00', payable_amount: '15.33', status: 'unpaid', version: 3 },
    { id: 2, recorded_amount: '2.01', legacy: true, status: 'paid' },
    { id: 3, recorded_amount: null, legacy: true, status: 'unpaid' },
    { id: 4, recorded_amount: '0.00', legacy: true, status: 'unpaid' },
  ] },
  '/cases/8/expenses': { totals: { unpaid_fen: '1010', paid_fen: '205' }, items: [
    { id: 31, kind: 'litigation', name: '', amount: '0.00', status: 'paid', note: '合成零元费用', version: 1 },
    { id: 32, kind: 'preservation', name: '', amount: '10.10', status: 'unpaid', note: '', version: 1 },
    { id: 33, kind: 'preservation_bond', name: '', amount: '1.00', status: 'paid', note: '', version: 1 },
    { id: 34, kind: 'other', name: '合成公告费', amount: '1.05', status: 'paid', note: '合成其他费备注', version: 2 },
  ] },
  '/cases/8/files': { exists: true, dirs: ['证据整理'], files: [{ name: '材料.txt', size: 4, mtime: '合成时间' }],
    write_dirs: ['证据整理'] },
  '/case-dashboard/today': { date: now, counts: { active_cases: 2, open_tasks: 2 },
    red: [deadline], week: [], watch: [], hearings: [], today_tasks: [task], week_tasks: [],
    all_tasks: [task], no_deadline_cases: [] },
  '/users': { users: [{ id: 'admin', username: 'admin', role_key: 'admin', display_name: '合成账号', active: true },
    { id: 'viewer', username: '合成只读', role_key: 'viewer', data_scope: 'scoped', scope_subsidiary: '甲公司', active: true }] },
  '/fx-settings': { enabled: false, fx: { enabled: false } },
  '/sync/state': {
    mode: 'desktop', busy: false,
    desktop: { enabled: false, auto_sync: true, debounce_ms: 8000, server_url: '', has_token: false, token_preview: '', base_revision: 0, local_dirty: false, conflict: null, history: [] },
    server: { revision: 0, initialized: false, tokens: [], history: [] },
    archives: [],
  },
  '/reminder-settings': { settings: {}, defaults: {} }, '/data-transfers': [],
};

const storage = new Map();
let visit = 0;
async function page(html, module, role, search = '', override, desktop) {
  const requests = [];
  globalThis.document = loadDocument(new URL('../../public/' + html, import.meta.url));
  globalThis.window = new Element('window');
  window.matchMedia = globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
  globalThis.MutationObserver = globalThis.IntersectionObserver = class { observe() {} };
  globalThis.HTMLElement = Element;
  globalThis.requestAnimationFrame = callback => callback();
  globalThis.localStorage = {
    getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key),
  };
  globalThis.FormData = class {
    constructor(form) { this.fields = Object.entries(form.elements).filter(([, node]) => !node.disabled); }
    entries() { return this.fields.map(([name, node]) => [name, node.value])[Symbol.iterator](); }
    [Symbol.iterator]() { return this.entries(); }
  };
  globalThis.history = { replaceState(_state, _title, url) { this.url = url; } };
  globalThis.location = { pathname: '/' + html, search, hash: '', replace(value) { this.href = value; } };
  if (desktop) {
    window.anjianUpdaterStatus = desktop;
    if (html === 'about.html') window.anjianUpdater = desktop;
    location.hash = desktop.hash;
    const create = document.createElement;
    document.createElement = tag => {
      const element = create(tag);
      if (tag === 'dialog') {
        element.showModal = () => { element.open = true; };
        element.close = () => { element.open = false; };
      }
      return element;
    };
  }
  globalThis.fetch = async (destination, request = {}) => {
    const url = new URL(destination, 'http://127.0.0.1:18000');
    assert.equal(url.origin, 'http://127.0.0.1:18000');
    assert(url.pathname.startsWith('/api/'));
    const route = url.pathname.slice(4);
    const method = request.method ?? 'GET';
    requests.push({ method, route, query: url.search, body: request.body });
    let body;
    if (route === '/auth/me') body = { app_version: '1.1.0', user: { id: role, username: role, display_name: '合成账号', role_key: role, version: 1,
      ...(role === 'editor' ? { data_scope: 'scoped', scope_subsidiary: '甲公司', scope_department: '法务部' } : {}) } };
    else if (route === '/auth/profile') {
      const input = JSON.parse(request.body);
      return Response.json({ ok: true, user: { display_name: input.display_name.trim(), version: input.version + 1 } });
    } else if (route === '/logout') body = { ok: true };
    else if (route === '/cases/8/audit') body = {
      items: url.search ? [
        { id: 31, at: now, action: 'derive-deadline', entity: 'deadline', entity_id: 23, actor: 'synthetic' },
        { id: 28, at: now, action: 'derive-task', entity: 'task', entity_id: 29, actor: 'synthetic' },
      ] : [{ id: 31, at: now, action: 'derive-deadline', entity: 'deadline', entity_id: 23, actor: 'synthetic' }],
      next_before: url.search ? null : 31,
    };
    else if (route === '/case-dashboard/calendar') {
      const month = url.searchParams.get('month');
      const span = { ...task, id: 31, title: '合成跨日待办', plan_date: month + '-02', due_on: month + '-04' };
      body = { month, tasks: month === now.slice(0, 7) ? [task, span] : [], holidays: {}, hearings: [],
        deadlines: month === now.slice(0, 7) ? [deadline] : [],
        unplanned_tasks: [{ ...task, id: 30, title: '合成未排期', due_on: '', plan_date: '' }] };
    } else body = reads[route];
    const response = override?.(requests.at(-1));
    if (response) return Response.json(response.body, { status: response.status });
    assert.equal(method, route === '/logout' ? 'POST' : 'GET', 'unexpected method ' + route);
    assert(body, 'unexpected request ' + route);
    return Response.json(body);
  };
  await import('../../public/js/' + module + '.js?visit=' + ++visit);
  return requests;
}

const id = name => document.getElementById(name);
const paths = requests => requests.map(entry => entry.route);
const text = node => node.textContent.replace(/\s+/g, ' ').trim();
const flush = () => new Promise(resolve => setImmediate(resolve));
// notify.js mounts once per module instance in this shared DOM harness.
let notificationRequests = ['/notifications', '/notifications/status'];
function assertAttribution(form, role) {
  for (const key of ['subsidiary', 'department', 'inhouse_lead', 'external_counsel', 'law_firm']) {
    const input = form.elements[key];
    assert.equal(input.getAttribute('list'), 'opt-' + key);
    assert.equal(id('opt-' + key).options[0].value, caseRow[key]);
    const locked = role === 'editor' && ['subsidiary', 'department'].includes(key);
    assert.equal(Boolean(input.readOnly), locked);
    if (locked || form === id('edit-form')) assert.equal(input.value, caseRow[key]);
  }
}
async function assertIntakeTabs(form, prefix) {
  assert.deepEqual(form.querySelectorAll('.intake-core-grid [name]').map(node => node.getAttribute('name')),
    ['case_type', 'procedure', 'stage', 'risk_level']);
  assert.equal(form.elements.attributed_at.getAttribute('type'), 'date');
  assert(form.querySelector('[data-add-claim] svg.ic') && form.querySelector('[data-add-amount] svg.ic'));
  assert.equal(form.querySelector('.claim-amount-row select').options.length, 12);
  assert.equal(form.querySelector('.claim-money').getAttribute('inputmode'), 'decimal');
  assert.equal(form.querySelector('.case-hero-input'), form.elements.name);
  assert(form.elements.name.hasAttribute('required'));
  assert.match(text(form.elements.name.parentElement), /案件名称/);
  const tabs = form.querySelectorAll('[data-intake-tab]');
  const groups = ['basic', 'litigation', 'team', 'claims', 'outcome'];
  assert.deepEqual(tabs.map(tab => tab.dataset.intakeTab), groups);
  assert.deepEqual(form.querySelectorAll('[data-disposition-kind]').map(b => b.dataset.dispositionKind),
    ['judgment', 'mediation', 'ruling']);
  assert(form.elements.close_method.options.some(o => o.value === '裁定'));
  const draft = form.elements.case_no.value;
  for (const [i, button] of tabs.entries()) {
    const panel = id(prefix + '-' + groups[i]);
    assert.equal(button.getAttribute('aria-controls'), panel.id);
    assert.equal(button.getAttribute('type'), 'button');
    assert(form.contains(panel));
    await button.emit('click');
    assert.equal(button.getAttribute('aria-pressed'), 'true');
    assert.deepEqual(form.querySelectorAll('[data-intake-group]').filter(n => !n.hidden), [panel]);
    assert.match(text(button.querySelector('.intake-count')), /^\d+\/\d+$/);
    if (i === 1) {
      form.elements.case_no.value = '跨组草稿';
      await form.emit('input');
      assert.match(text(button.querySelector('.intake-count')), /^[1-6]\/6$/);
    }
  }
  await form.emit('invalid', { target: form.elements.parent_case_id });
  assert.equal(document.activeElement, form.elements.parent_case_id);
  assert(!id(prefix + '-team').hidden);
  await tabs[1].emit('click');
  assert.equal(form.elements.case_no.value, '跨组草稿');
  form.elements.case_no.value = draft;
  await tabs[0].emit('click');
}
async function fillResults(form) {
  const values = {};
  for (const block of form.querySelectorAll('[data-disposition-kind]')) {
    const kind = block.dataset.dispositionKind;
    const add = block.querySelector('[data-add-disposition]');
    await add.emit('click');
    await add.emit('click');
    await block.querySelector('.claim-remove').emit('click');
    assert.deepEqual(block.querySelectorAll('.claim-row .meta').map(text), ['1.', '2.']);
    values[kind + '_items'] = block.querySelectorAll('textarea').map((field, i) => field.value = kind + (i + 1));
  }
  return values;
}
async function checkNickname(requests, identityId) {
  const form = id('change-display-name');
  assert.equal(form.elements.display_name.value, '合成账号');
  for (const version of [1, 2]) {
    const display_name = ' 法务' + version + ' ';
    form.elements.display_name.value = display_name;
    await form.emit('submit');
    const saved = requests.at(-1);
    assert.equal(saved.route, '/auth/profile');
    assert.equal(saved.method, 'PATCH');
    assert.deepEqual(JSON.parse(saved.body), { display_name, version });
    assert.equal(form.elements.display_name.value, display_name.trim());
    assert(text(id(identityId)).startsWith(display_name.trim()));
    if (identityId === 'nav-identity') assert.equal(text(id('account-name')), display_name.trim());
    assert.equal(text(id('toast')), '昵称已更新');
  }
}

async function checkDesktopUpdates(role) {
  let state = { supported: true, currentVersion: '1.1.0', status: 'idle' };
  const listeners = new Set();
  const calls = [];
  function send(status, changes = {}) {
    state = { ...state, status, error: '', ...changes };
    for (const notify of listeners) notify(state);
    return state;
  }
  const desktop = {
    hash: '', getState: async () => state,
    onState(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    async check() {
      calls.push('check');
      send('checking');
      return send('available', { latestVersion: '1.2.0', size: 1000, publishedAt: '2026-12-30T01:00:00Z',
        notes: '# 修复\n- **重点** <img onerror=bad()>\n1. 最后一条' });
    },
    async openReleasePage() { calls.push('github'); },
    async download() { calls.push('download'); return send('downloading', { receivedBytes: 0, totalBytes: null, percent: null }); },
    async cancel() { calls.push('cancel'); return send('available'); },
    async install() { calls.push('install'); return send('installing'); },
  };
  function visit(html) {
    listeners.clear();
    return page(html + '.html', html, role, '', null, desktop);
  }
  const badge = () => document.querySelector('.nav-update-badge');
  const dialog = () => document.querySelector('dialog.update-dialog');
  const click = name => {
    const button = document.querySelectorAll('button').find(item => text(item) === name);
    assert(button && !button.disabled && !button.hidden, name);
    return button.emit('click');
  };
  const initial = await visit('about');
  assert.deepEqual(paths(initial), ['/auth/me', '/app/changelog']);
  assert.match(text(id('update-current-changelog')), /当前版本 v1\.1\.0 · 更新日志.*2026-12-28.*本地日志.*同步/);
  assert(id('update-remote-changelog').hidden);
  assert(badge().hidden && !dialog().open);
  assert.deepEqual(calls, []);
  await click('检查更新');
  assert(dialog().open);
  assert.match(text(dialog()), /v1.1.0 → v1.2.0.*2026-12-30.*1000 B.*最后一条/);
  assert.equal(dialog().querySelector('img'), null);
  const card = id('update-remote-changelog');
  assert(!card.hidden);
  assert.match(text(card), /发现新版本 v1\.2\.0 · 更新日志.*2026-12-30.*重点.*最后一条/);
  assert.equal(text(card.querySelector('.update-release-notes')), text(dialog().querySelector('.update-release-notes')));
  assert(!card.querySelector('img') && !id('update-current-changelog').hidden);
  assert.equal(text(badge()), '有新版本 v1.2.0');
  assert.equal(badge().getAttribute('href'), '/about.html#update');
  assert.equal(badge().parentElement.children.indexOf(badge()) + 1,
    badge().parentElement.children.indexOf(id('nav-identity')));
  await click('在 GitHub 查看');
  await click('立即更新');
  assert(!dialog().querySelector('progress').hasAttribute('value'));
  assert(!text(dialog()).includes('%'));
  await click('取消下载');
  await click('立即更新');
  send('downloading', { receivedBytes: 620, totalBytes: 1000, percent: 62 });
  assert.equal(dialog().querySelector('progress').getAttribute('value'), '62');
  await click('关闭');
  await visit('cases');
  assert.equal(text(badge()), '更新中 62%');
  assert(!window.anjianUpdater);
  send('verifying');
  assert.equal(text(badge()), '校验中');
  send('verify_failed', { error: '校验未通过' });
  assert.equal(text(badge()), '更新异常');
  desktop.hash = '#update';
  await visit('about');
  assert(dialog().open && text(dialog()).includes('校验未通过'));
  await click('重新下载');
  send('ready_to_install');
  assert.equal(text(badge()), '更新就绪');
  await click('启动安装');
  assert(document.querySelector('.update-confirm').open);
  await click('暂不安装');
  assert.deepEqual(calls, ['check', 'github', 'download', 'cancel', 'download', 'download']);
  await click('启动安装');
  await click('确认安装');
  assert.equal(calls.at(-1), 'install');
  assert.equal(text(badge()), '启动安装中');
  send('install_failed');
  await click('重试安装');
  assert(document.querySelector('.update-confirm').open);
  send('latest', { latestVersion: '', notes: '' });
  assert(id('update-remote-changelog').hidden);
}

const scope = process.argv[2] ?? 'all';
assert(['all', 'w1', 'w2', 'w3'].includes(scope));

if (scope === 'all' || scope === 'w1') {
  for (const role of ['admin', 'editor', 'viewer']) {
    const requests = await page('cases.html', 'cases', role, '?q=%E5%90%88%E6%88%90', entry => {
      if (entry.method !== 'POST' || entry.route !== '/cases') return null;
      if (JSON.parse(entry.body).claim_items[0]?.amount === '无效') return { status: 400, body: { error: '标的额格式错误' } };
      return { status: 201, body: { id: 10 } };
    });
    assert.deepEqual(paths(requests), ['/auth/me', ...notificationRequests, '/case-options', '/cases']);
    if (notificationRequests.length) {
      const notify = readFileSync(new URL('../../public/js/notify.js', import.meta.url), 'utf8');
      const styleCss = readFileSync(new URL('../../public/css/style.css', import.meta.url), 'utf8');
      assert(notify.includes("iconEl('bell')") && !notify.includes('🔔'));
      assert(notify.includes('notify-head') && notify.includes('notify-meta') && notify.includes('notify-foot'));
      assert(styleCss.includes('@media (max-width: 720px)') && styleCss.includes('.notify-wrap { position: static; }'));
      assert(icon('bell').includes('M18 8A6 6 0 0 0 6 8'));
      assert(document.querySelector('.notify-button svg.ic'));
      assert(document.querySelector('.notify-dropdown .notify-head'));
    }
    notificationRequests = [];
    assert.equal(new URLSearchParams(requests.at(-1).query).get('q'), '合成');
    assert.equal(history.url, '/cases.html?q=%E5%90%88%E6%88%90');
    assert.equal(id('new-case').hidden, role === 'viewer');
    assert.deepEqual(document.querySelectorAll('.case-card').map(card => card.getAttribute('href')),
      ['/case.html?id=8', '/case.html?id=9']);
    assert.deepEqual(document.querySelectorAll('.case-card-amount .meta').map(text), ['标的额', '风险敞口', '标的额']);
    assert.deepEqual(document.querySelectorAll('.case-card .claim-summary').map(n => n.textContent),
      [numbered, numbered, 'CNY ¥10,000.00 · 本金']);
    const links = document.querySelectorAll('.topnav .links a').map(node => node.getAttribute('href'));
    assert.deepEqual(links, ['/', '/cases.html', '/calendar.html', '/overview.html', '/profile.html', '/about.html']);
    for (const closed of ['/fees.html', '/contacts.html', '/stats.html', '/share-repairs.html']) assert(!links.includes(closed));
    const hamburger = document.querySelector('.hamburger');
    await hamburger.emit('click');
    assert.equal(hamburger.getAttribute('aria-expanded'), 'true');
    await document.emit('keydown', { key: 'Escape' });
    assert.equal(hamburger.getAttribute('aria-expanded'), 'false');
    await document.querySelector('.sk[data-skin-value="paper"]').emit('click');
    assert.equal(document.documentElement.getAttribute('data-skin'), 'paper');
    const form = id('new-case-form');
    const dialog = id('new-case-dialog');
    assert.equal(id('new-case').tagName, 'BUTTON');
    assert.equal(dialog.open, false);
    await id('new-case').emit('click');
    assert.equal(dialog.open, role !== 'viewer');
    assertAttribution(form, role);
    assert.match(text(id('case-list')), /甲公司.*法务部.*张法务.*李律师/);
    if (role !== 'viewer') {
      assert.equal(document.activeElement, form.elements.name);
      assert.equal(text(id('nc-defaults-summary')), '当前设置：民事 · 民事一审 · 待受理');
      await dialog.emit('click', { target: form });
      assert(dialog.open);
      for (const close of [id('new-case-close'), id('new-case-cancel'), dialog]) {
        await close.emit('click');
        assert(!dialog.open);
        await id('new-case').emit('click');
      }
      await assertIntakeTabs(form, 'nc');
      assert.deepEqual(form.elements.case_type.options.map(o => o.value), CASE_TYPE_FORM_ORDER);
      assert.deepEqual(id('f-type').options.map(o => o.value), ['', ...CASE_TYPE_FORM_ORDER]);
      assert.equal(form.elements.case_type.value, '民事');
      assert.deepEqual(id('nc-procedure').options.map(o => o.value), ['一审']);
      for (const [type, procedure, stage] of [['刑事', '刑事侦查', '侦查'], ['行政', '行政复议', '申请准备'],
        ['非诉', '非诉', '接洽'], ['民事', '一审', '待受理']]) {
        form.elements.case_type.value = type;
        await form.elements.case_type.emit('change');
        assert.equal(id('nc-procedure').value, procedure);
        assert.equal(id('nc-stage').value, stage);
        assert.equal(id('nc-criminal-fields').hidden, type !== '刑事');
        assert.equal(text(id('nc-defaults-summary')), '当前设置：' + [type, procedure === '一审' ? '民事一审' : procedure, stage].join(' · '));
      }
      id('nc-stage').value = '审查';
      await id('nc-stage').emit('change');
      assert.equal(text(id('nc-defaults-summary')), '当前设置：民事 · 民事一审 · 审查');
      form.elements.name.value = '合成新案件';
      form.elements.law_firm.value = '乙律所';
      form.elements.note.value = '合成备注';
      form.querySelector('.claim-money').value = '无效';
      await form.emit('submit', { submitter: form.querySelector('button[type="submit"]') });
      assert(dialog.open && !id('nc-error').hidden);
      assert.equal(text(id('nc-error')), '标的额格式错误');
      assert.equal(form.elements.name.value, '合成新案件');
      form.elements.attributed_at.value = '2025-02-01';
      await form.querySelector('[data-add-claim]').emit('click');
      const claims = form.querySelectorAll('.claim-row textarea');
      assert.equal(document.activeElement, claims[1]);
      claims[1].value = '合成请求';
      await form.querySelector('.claim-row .claim-remove').emit('click');
      assert.equal(text(form.querySelector('.claim-row .meta')), '1.');
      const firstCurrency = form.querySelector('.claim-amount-row select');
      firstCurrency.value = 'USD';
      await firstCurrency.emit('change');
      assert.equal(form.querySelectorAll('[data-case-currency-tag]').length, 0);
      await form.querySelector('[data-add-claim]').emit('click');
      form.querySelectorAll('[data-claim-rows] textarea')[1].value = '合成请求二';
      await form.querySelector('[data-intake-tab="outcome"]').emit('click');
      const results = await fillResults(form);
      const blocks = form.querySelectorAll('[data-intake-group="outcome"] [data-amount-kind]');
      assert.deepEqual(blocks.map(b => b.getAttribute('data-amount-kind')), ['award', 'settled', 'exposure']);
      for (const block of blocks) {
        assert.equal(block.querySelector('select').options.length, 12);
        assert.equal(block.querySelector('select').value, 'USD');
        block.querySelector('.claim-money').value = '10000.01';
        block.querySelector('.claim-label').value = '本金';
        assert(block.querySelector('[data-add-amount] svg.ic'));
        await block.querySelector('[data-add-amount]').emit('click');
        const added = block.querySelectorAll('.claim-amount-row')[1];
        assert(added.querySelector('.claim-remove svg.ic'));
        assert.equal(added.querySelector('select').value, 'USD');
        added.querySelector('select').value = 'EUR';
        added.querySelector('.claim-money').value = '0.02';
        await added.querySelector('.claim-money').emit('input');
        assert.equal(text(block.querySelector('.claim-subtotal')), '小计 USD $10,000.01 + EUR €0.02');
      }
      form.querySelector('.claim-money').value = '0.10';
      await form.querySelector('[data-add-amount]').emit('click');
      const second = form.querySelectorAll('.claim-money')[1];
      assert.equal(document.activeElement, second);
      second.value = '0.20';
      await second.emit('input');
      assert.match(text(form.querySelector('.claim-subtotal')), /USD \$0\.30/);
      const currency = form.querySelectorAll('.claim-amount-row select')[1];
      currency.value = 'CNY';
      await currency.emit('change');
      assert.match(text(form.querySelector('.claim-subtotal')), /CNY ¥0\.20 \+ USD \$0\.10/);
      await form.emit('submit', { submitter: form.querySelector('button[type="submit"]') });
      assert(id('nc-error').hidden);
      const body = JSON.parse(requests.at(-1).body);
      assert.deepEqual(body.claims, ['合成请求', '合成请求二']);
      for (const [key, values] of Object.entries(results)) assert.deepEqual(body[key], values);
      assert.equal(body.attributed_at, '2025-02-01');
      assert.equal(body.currency, 'USD');
      for (const kind of ['award', 'settled', 'exposure']) {
        assert.deepEqual(body[kind + '_items'], [{ currency: 'USD', amount: '10000.01', label: '本金' },
          { currency: 'EUR', amount: '0.02', label: '' }]);
        assert(!(kind + '_amount' in body));
      }
      assert.deepEqual(body.claim_items, [{ currency: 'USD', amount: '0.10', label: '' }, { currency: 'CNY', amount: '0.20', label: '' }]);
      assert.equal(body.name, '合成新案件');
      assert.equal(body.stage, '审查');
      assert.equal(body.law_firm, '乙律所');
      assert.equal(body.note, '合成备注');
      assert.equal(body.department, role === 'editor' ? '法务部' : '');
      assert(!('folder_path' in body));
      assert.equal(location.href, '/case.html?id=10');
    } else assert(!form.listeners.has('submit'));
    assert(document.querySelector('.topnav [aria-label="退出登录"]'));
    let lan = reads['/lan-share/state'];
    const profile = await page('profile.html', 'profile', role, '', entry => {
      if (entry.route === '/lan-share/state') return { status: 200, body: lan };
      if (entry.route === '/lan-share/config') {
        lan = { ...lan, running: true, enabled: true, actual_port: 3888, port: 3888,
          addresses: lan.addresses.map(row => ({ ...row, url: row.url.replace('3800', '3888') })) };
        return { status: 200, body: lan };
      }
    });
    const profilePaths = role === 'admin' ? ['/auth/me', '/lan-share/state', '/sync/state', '/fx-settings', '/reminder-settings', '/data-transfers'] : ['/auth/me'];
    assert.deepEqual(paths(profile), profilePaths);
    const panel = id('lan-share-panel');
    if (role === 'admin') {
      await flush();
      assert.equal(id('profile-operations').children[0], panel);
      assert.match(text(panel), /局域网共享（本机服务）.*未开启 · 仅本机可访问.*虚拟网卡.*HTTP 明文/);
      assert.equal(text(panel.querySelector('.is-recommended code')), 'http://192.168.1.28:3800');
      assert.equal(panel.querySelector('a').getAttribute('href'), '/users.html');
      assert(!panel.querySelector('img'));
      const copy = panel.querySelector('.is-recommended button');
      assert.equal(text(copy), '复制地址');
      let copied;
      const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
      try {
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async url => { copied = url; } } });
        await copy.emit('click');
        assert.equal(copied, 'http://192.168.1.28:3800');
        assert.match(text(panel.querySelector('.lan-feedback')), /已复制/);
        delete navigator.clipboard;
        await copy.emit('click');
        assert.match(text(panel.querySelector('.lan-feedback')), /长按复制/);
      } finally {
        delete navigator.clipboard;
        if (original) Object.defineProperty(navigator, 'clipboard', original);
      }
      const form = panel.querySelector('form');
      assert.equal(form.elements.port.value, '3800');
      form.elements.enabled.checked = true;
      form.elements.port.value = '3888';
      await form.emit('submit');
      profilePaths.push('/lan-share/config');
      assert.equal(profile.at(-1).method, 'PUT');
      assert.deepEqual(JSON.parse(profile.at(-1).body), { enabled: true, port: 3888 });
      assert.match(text(panel), /已开启 · 局域网可访问.*192\.168\.1\.28:3888/);
      lan = { ...lan, addresses: [] };
      const refresh = panel.querySelectorAll('button').find(b => text(b) === '刷新本机 IP');
      await refresh.emit('click');
      profilePaths.push('/lan-share/state');
      assert.match(text(panel), /未检测到可用局域网 IPv4/);
      lan = { ...lan, supported: false, mode: 'remote-server', disabled_reason: '远程服务仅供参考' };
      await refresh.emit('click');
      profilePaths.push('/lan-share/state');
      assert.match(text(panel), /只读.*远程服务仅供参考/);
      assert(form.querySelector('.primary').hidden);
    } else {
      assert(!panel && !paths(profile).some(path => path.startsWith('/lan-share')));
    }
    assert(text(id('account-role')).includes(role));
    assert.match(text(id('account-name')), /合成账号/);
    await checkNickname(profile, 'nav-identity');
    assert.equal(id('accounts-link').getAttribute('href'), '/users.html');
    assert(document.querySelectorAll('main a').some(link => link.getAttribute('href') === '/deploy.html'));
    await document.querySelector('.topnav [aria-label="退出登录"]').emit('click');
    assert.equal(location.href, '/login.html');
    assert.deepEqual(paths(profile), [...profilePaths, '/auth/profile', '/auth/profile', '/logout']);
    if (role === 'admin') {
      // 验证同步冲突三段式差异对照、账号覆盖提醒与中文操作流水（防 XSS）
      const conflictState = {
        ...reads['/sync/state'],
        desktop: {
          ...reads['/sync/state'].desktop,
          enabled: true,
          server_url: 'https://legal.example.com',
          has_token: true,
          token_preview: '****abcd',
          conflict: {
            detected_at: '2027-01-01T13:00:00Z',
            local: {
              cases_count: 3, active_cases: 2, files_count: 2, users_count: 2,
              updated_at: '2027-01-01T12:50:00Z', updated_by: '张法务',
              recent_audits: [{ at: '2027-01-01T12:50:00Z', actor: '张法务', action: 'update', entity: 'case', case_name: '设备买卖纠纷' }],
            },
            remote: {
              revision: 4, cases_count: 2, active_cases: 2, files_count: 1, users_count: 1,
              updated_at: '2027-01-01T12:30:00Z', updated_by: '李律师',
              recent_audits: [{ at: '2027-01-01T12:30:00Z', actor: '李律师', action: 'create', entity: 'deadline', case_name: '' }],
            },
            diff: {
              cases: {
                only_local: [{ id: 12, name: '仅桌面新增案<img onerror=bad()>', case_no: '', status: 'active', procedure: '一审', stage: '已立案' }],
                only_remote: [],
                changed: [{ id: 8, name: '设备买卖纠纷', reasons: ['程序阶段：一审·举证 vs 一审·开庭'], local_updated_at: '2027-01-01T12:50:00Z', remote_updated_at: '2027-01-01T12:30:00Z' }],
                same_count: 1,
              },
              files: {
                only_local: [{ path: '设备买卖纠纷/补充证据.pdf', size: 2048 }],
                only_remote: [],
                changed: [],
                same_count: 1,
              },
              users: {
                has_diff: true,
                only_local: [{ username: 'editor1', display_name: '王编辑', role_key: 'editor', active: true }],
                only_remote: [],
                changed: [{ username: 'admin', reasons: ['同名账号但底层身份不同（覆盖后该账号密码将以所选端为准，另一端原会话需重新登录）'] }],
                local_count: 2, remote_count: 1,
              },
            },
          },
        },
      };
      const syncConflictPage = await page('profile.html', 'profile', role, '', entry =>
        entry.route === '/sync/state' ? { status: 200, body: conflictState } : null);
      assert(syncConflictPage.some(r => r.route === '/sync/state'));
      await flush();
      const conflictBox = document.querySelector('.sync-conflict-box');
      assert(conflictBox && !conflictBox.hidden);
      assert.equal(conflictBox.querySelector('img'), null);
      const conflictText = text(conflictBox);
      assert.match(conflictText, /仅桌面端案件 \+1.*双端不同案件 1.*附件差异 1 份.*账号差异 2 项/);
      assert.match(conflictText, /两端登录账号不一致.*统一以所选端为准.*editor1.*管理员|admin/);
      assert.match(conflictText, /另有 1 宗案件双端完全一致.*设备买卖纠纷.*一审·举证 vs 一审·开庭/);
      assert.match(conflictText, /设备买卖纠纷\/补充证据\.pdf.*2\.0 KB/);
      assert.match(conflictText, /修改案件《设备买卖纠纷》.*新建期限/);
      localStorage.removeItem('anjuan-sync-active');
    }
    const available = { status: 'available', latestVersion: '1.2.0', publishedAt: '2026-12-31T01:00:00Z',
      notes: '### 新功能\n- **安全** <script>bad()</script>', releaseUrl: 'https://github.com/bluntvoice/anjuan/releases/tag/v1.2.0' };
    let result = { status: 200, body: available };
    const aboutRequests = await page('about.html', 'about', role, '', entry =>
      entry.route === '/app/update-check' ? result : null);
    assert.deepEqual(paths(aboutRequests), ['/auth/me', '/app/changelog']);
    const about = document.querySelector('main');
    assert.match(text(about), /六朝声/);
    assert(text(about).includes('https://github.com/bluntvoice/anjuan'));
    assert.equal(about.querySelector('a').getAttribute('href'), 'https://github.com/bluntvoice/anjuan');
    assert(about.querySelectorAll('a').some(link => link.getAttribute('href') === '/deploy.html'));
    const local = id('update-current-changelog');
    const remote = id('update-remote-changelog');
    assert(!local.hidden && remote.hidden && !local.querySelector('img'));
    assert.match(text(local), /当前版本 v1\.1\.0 · 更新日志.*2026-12-28.*本地日志.*同步/);
    assert(!document.querySelector('.nav-update-badge'));
    const check = id('update-panel').querySelector('button');
    if (role === 'admin') {
      assert.match(text(id('update-panel')), /当前服务端版本 v1\.1\.0.*仅在你点击时以只读方式查询 GitHub.*不会下载安装包或自动更新服务器/);
      assert.equal(text(check), '检查新版本');
      await check.emit('click');
      assert.deepEqual(paths(aboutRequests), ['/auth/me', '/app/changelog', '/app/update-check']);
      assert.equal(aboutRequests.at(-1).method, 'POST');
      assert(!remote.hidden && !remote.querySelector('script'));
      assert.match(text(remote), /发现新版本 v1\.2\.0 · 更新日志.*2026-12-31.*新功能.*安全.*在 GitHub 查看.*查看升级步骤/);
      assert.deepEqual(remote.querySelectorAll('a').map(a => a.getAttribute('href')), [available.releaseUrl, '/deploy.html']);
      result.body = { ...available, notes: '  ' };
      await check.emit('click');
      assert(text(remote).includes('该版本暂未提供更新说明。'));
      result.body = { status: 'latest' };
      await check.emit('click');
      assert(remote.hidden && text(id('update-summary')) === '已是最新正式版或更高版本');
      result = { status: 502, body: { error: '无法查询 GitHub' } };
      await check.emit('click');
      assert(!check.disabled && !id('update-error').hidden && !id('update-error').open);
      assert(text(id('update-error')).includes('无法查询 GitHub') && text(local).includes('本地日志'));
    } else {
      assert.match(text(id('update-panel')), /当前服务端版本 v1\.1\.0.*软件内下载安装仅适用于 Windows 桌面端.*联系管理员.*部署指引.*GitHub Releases/);
      assert(!check);
    }
    await page('about.html', 'about', role, '', entry => entry.route === '/auth/me' ?
      { status: 200, body: { user: { role_key: role } } } : entry.route === '/app/changelog' ?
        { status: 200, body: { version: '1.1.0', notes: '' } } : null);
    assert.equal(text(id('update-version')), '当前运行版本未知');
    assert(text(id('update-current-changelog')).includes('当前版本暂无本地更新日志。'));
    await checkDesktopUpdates(role);
    const guide = await page('deploy.html', 'deploy', role);
    const [it, ai] = document.querySelectorAll('.deploy-workflow button');
    assert.equal(it.getAttribute('aria-pressed'), 'true');
    assert.equal(ai.getAttribute('aria-pressed'), 'false');
    assert.equal(text(id('deploy-download')), '一键下载 IT 交付清单 (.md)');
    assert.equal(id('deploy-audit').children.length, 6);
    assert.equal(id('deploy-steps').children.length, 5);
    assert.match(text(id('deploy-steps')), /版本升级与回滚（常规变更）.*docker compose stop.*sha256sum -c.*docker compose build/);
    assert.match(text(id('deploy-steps')), /docker-compose\.yml/);
    assert.equal(document.querySelectorAll('.deploy-block button').length, document.querySelectorAll('.deploy-block pre').length);
    id('deploy-proxy').value = 'Caddy';
    await id('deploy-proxy').emit('change');
    assert.match(text(id('deploy-steps')), /Caddyfile/);
    id('deploy-mode').value = 'systemd';
    await id('deploy-mode').emit('change');
    assert.match(text(id('deploy-steps')), /User=anjuan/);
    assert.match(text(id('deploy-steps')), /版本升级与回滚（常规变更）.*systemctl stop.*sha256sum -c.*npm ci --omit=dev --ignore-scripts/);
    id('deploy-dir').value = '/srv/legal/team';
    await id('deploy-dir').emit('input');
    await ai.emit('click');
    assert.equal(it.getAttribute('aria-pressed'), 'false');
    assert.equal(ai.getAttribute('aria-pressed'), 'true');
    assert.equal(text(id('deploy-download')), '一键下载 AI 代部署包 (.md)');
    assert.equal(id('deploy-audit').children.length, 6);
    assert.equal(id('deploy-steps').children.length, 3);
    assert.match(text(id('deploy-steps')), /最小信息与临时权限申请单.*标准化一键代部署指令.*部署后共同验收清单/);
    id('deploy-port').value = '3201';
    await id('deploy-port').emit('input');
    const docs = document.querySelectorAll('.deploy-block');
    assert.equal(docs.length, 2);
    for (const doc of docs) {
      assert.deepEqual(doc.querySelectorAll('button').map(text), ['复制', '下载 .md']);
      assert.match(text(doc), /systemd.*Caddy.*\/srv\/legal\/team.*3201/);
    }
    await it.emit('click');
    assert.match(text(id('deploy-steps')), /PORT=3201.*DB_PATH=\/srv\/legal\/team\/anjian.db.*Caddyfile/);
    await ai.emit('click');
    id('deploy-mode').value = 'trial';
    await id('deploy-mode').emit('change');
    assert(id('deploy-proxy-field').hidden);
    assert.match(text(id('deploy-steps')), /ANJIAN_TRUST_PROXY=0/);
    id('deploy-port').value = '70000';
    await id('deploy-port').emit('input');
    assert(id('deploy-download').disabled && !id('deploy-error').hidden);
    assert.equal(text(id('deploy-steps')), '');
    await it.emit('click');
    assert.equal(text(id('deploy-download')), '一键下载 IT 交付清单 (.md)');
    assert(id('deploy-download').disabled && !id('deploy-error').hidden);
    assert.equal(text(id('deploy-steps')), '');
    id('deploy-mode').value = 'systemd';
    await id('deploy-mode').emit('change');
    assert.equal(id('deploy-port').value, '3201');
    assert(!id('deploy-download').disabled);
    assert.deepEqual(guide, [], '生成配置无需 API 请求');
    let rejectPolicy = false;
    const accounts = await page('users.html', 'users', role, '', entry => {
      if (entry.route !== '/users/session-policy') return;
      if (rejectPolicy) return { status: 403, body: { error: '无权修改策略' } };
      const enabled = entry.method === 'GET' ? false : JSON.parse(entry.body).single_session_enabled;
      return { status: 200, body: { policy: { single_session_enabled: enabled, idle_timeout_hours: 24 } } };
    });
    assert.deepEqual(paths(accounts), role === 'admin' ? ['/auth/me', '/users', '/case-options', '/users/session-policy'] : ['/auth/me']);
    await checkNickname(accounts, 'current');
    assert.equal(id('admin').hidden, role !== 'admin');
    const toggle = id('single-session');
    assert(id('admin').contains(toggle));
    assert.equal(toggle.disabled, role !== 'admin');
    if (role === 'admin') {
      assert.equal(toggle.checked, false);
      for (const enabled of [true, false]) {
        toggle.checked = enabled;
        await toggle.emit('change');
        const saved = accounts.at(-1);
        assert.equal(saved.route, '/users/session-policy');
        assert.equal(saved.method, 'PATCH');
        assert.deepEqual(JSON.parse(saved.body), { single_session_enabled: enabled });
        assert.equal(text(id('session-policy-status')), enabled ? '已开启单点互斥登录' : '已关闭单点互斥登录，允许同账号多端在线');
        assert.equal(toggle.checked, enabled);
      }
      rejectPolicy = true;
      toggle.checked = true;
      await toggle.emit('change');
      assert.equal(toggle.checked, false);
      assert.equal(toggle.disabled, false);
      assert.equal(text(id('session-policy-status')), '无权修改策略');
      assert.match(text(id('users')), /admin \/ 法务2/);
      assert.match(text(id('users')), /限定：分子公司 · 甲公司/);
      const fields = id('create-user').elements;
      for (const roleKey of ['viewer', 'editor', 'admin']) {
        fields.role_key.value = roleKey;
        await fields.role_key.emit('change');
        assert.equal(fields.data_scope.value, roleKey === 'viewer' ? 'scoped' : 'all');
        assert.equal(fields.data_scope.disabled, roleKey === 'admin');
        assert.equal(fields.scope_subsidiary.disabled, roleKey !== 'viewer');
        assert.equal(fields.scope_department.disabled, roleKey !== 'viewer');
      }
    }
  }
}

if (scope === 'all' || scope === 'w2') {
  for (const role of ['admin', 'editor', 'viewer']) {
    const requests = await page('case.html', 'case', role, '?id=8', entry =>
      entry.method === 'PATCH' && entry.route === '/cases/8'
        ? { status: 409, body: { error: '记录已更新', code: 'version_conflict' } }
        : entry.method === 'PATCH' && entry.route === '/cases/8/expenses/34'
          ? { status: 409, body: { error: '记录已更新', code: 'version_conflict' } }
          : entry.method === 'POST' && ['/cases/8/contacts', '/cases/8/facts', '/cases/8/fees', '/cases/8/attachments', '/cases/8/expenses'].includes(entry.route)
          ? { status: 201, body: { id: 21 } }
          : entry.method === 'PUT' && entry.route === '/cases/8/files'
            ? { status: 200, body: { ok: true } } : null);
    assert.deepEqual(new Set(paths(requests)), new Set(['/auth/me', ...notificationRequests, '/case-options', '/cases/8',
      '/cases/8/facts', '/cases/8/fees', '/cases/8/expenses', '/cases/8/files']));
    notificationRequests = [];
    for (const element of document.querySelectorAll('[data-case-write]')) assert.equal(element.hidden, role === 'viewer');
    assert.equal(id('case-source-info').hidden, role === 'viewer');
    assert.equal(text(id('subtitle')), '诉讼识别信息待补');
    assert.match(text(id('case-badges')), /民事一审 · 待受理.*一般风险/);
    assert(!id('case-finance-strip').hidden);
    assert.deepEqual(id('case-finance-strip').querySelectorAll('.claim-summary').map(n => n.textContent),
      [numbered, numbered, numbered, 'CNY ¥10,000.00 · 本金']);
    assert.equal(id('case-dispositions').hidden, role === 'viewer');
    assert(!id('case-overview').querySelector('form'));
    assert(id('case-profile-panel').contains(id('case-attribution')));
    assert.equal(id('stepper-box').querySelectorAll('li').length, 4);
    assert.match(text(id('stepper-box')), /◷开庭已排期.*今日/);
    await document.querySelector('[data-stage-mode="dated"]').emit('click');
    assert.deepEqual(id('stepper-box').querySelectorAll('strong').map(text), ['待受理', '开庭']);
    await document.querySelector('[data-stage-mode="all"]').emit('click');
    assert.equal(id('stepper-box').querySelectorAll('li').length, 4);
    assert.equal(id('case-claims-edit').hidden, role === 'viewer');
    assert.equal(Boolean(id('adjust-attribution')), role !== 'viewer');
    assert.match(text(id('case-attribution')), /默认按建档日/);
    assert.equal(id('case-note-edit').hidden, role === 'viewer');
    if (role !== 'viewer') {
      const next = id('stepper-box').querySelectorAll('button')[1];
      const prior = requests.length;
      globalThis.confirm = () => false;
      await next.emit('click');
      assert.equal(requests.length, prior);
      globalThis.confirm = () => true;
      await next.emit('click');
      delete globalThis.confirm;
      assert.deepEqual(JSON.parse(requests.at(-1).body), { stage: '审查', version: 7 });
      await id('case-dispositions-edit').emit('click');
      const inline = id('case-dispositions-body').querySelector('form');
      const results = await fillResults(inline);
      await inline.emit('submit');
      assert.deepEqual(JSON.parse(requests.at(-1).body), { ...results, version: 7 });
      assert.equal(inline.querySelector('textarea').value, 'judgment1');
      await inline.querySelector('.claim-editor-actions button').emit('click');
      assert.equal(id('case-dispositions-edit').hidden, false);
      await id('case-claims-edit').emit('click');
      const panel = id('case-claims-body');
      panel.querySelector('textarea').value = '请求冲突草稿';
      await panel.querySelector('.primary').emit('click');
      assert.deepEqual(JSON.parse(requests.at(-1).body), { claims: ['请求冲突草稿'], version: 7 });
      assert.equal(panel.querySelector('textarea').value, '请求冲突草稿');
      assert(panel.querySelector('.claim-editor-foot button svg.ic'));
      const actions = panel.querySelectorAll('.claim-editor-actions button');
      assert.deepEqual(actions.map(text), ['取消', '保存诉讼请求']);
      await actions[0].emit('click');
      const adjusting = id('adjust-attribution').emit('click');
      const date = document.querySelector('[role="dialog"] form');
      date.querySelector('input').value = '2020-12-31';
      await date.emit('submit');
      assert.deepEqual(JSON.parse(requests.at(-1).body), { attributed_at: '2020-12-31', version: 7 });
      await date.querySelector('button[type="button"]').emit('click');
      await adjusting;
      assert.equal(text(id('case-note-edit')), '添加备注');
      assert(id('case-source-text').classList.contains('section-empty'));
      assert.equal(text(id('case-source-text')), '暂无案件备注，可点击右上角添加');
      const adding = id('case-note-edit').emit('click');
      const form = document.querySelector('[role="dialog"] form');
      assert.equal(text(form.querySelector('h3')), '添加案件备注');
      form.querySelector('textarea').value = '备注冲突草稿';
      await form.emit('submit');
      assert.deepEqual(JSON.parse(requests.at(-1).body), { note: '备注冲突草稿', version: 7 });
      assert.equal(form.querySelector('textarea').value, '备注冲突草稿');
      assert.equal(form.querySelector('[role="alert"]').hidden, false);
      await form.querySelector('button[type="button"]').emit('click');
      await adding;
    } else {
      assert(!id('case-note-edit').listeners.has('click'));
    }
    assert.equal(id('case-changes').hidden, role !== 'admin');
    assert.match(text(id('timeline')), /合成开庭.*合成日志|合成日志.*合成开庭/s);
    assert.match(text(id('case-runway')), /合成期限/);
    assert.match(text(id('open-tasks')), /合成待办/);
    assert.match(text(id('contact-list')), /合成联系人/);
    assert.match(text(id('fact-list')), /合成事实/);
    assert.match(text(id('expense-viz')), /未付款 ¥10\.10.*已付款 ¥2\.05/);
    for (const name of ['诉讼费', '保全费', '保全担保费', '其他费用', '合成公告费', '合成其他费备注']) {
      assert(text(id('expense-list')).includes(name));
    }
    assert.equal(id('expense-list').querySelectorAll('button').length, role === 'viewer' ? 0 : 4);
    id('expense-filter').value = 'other';
    await id('expense-filter').emit('change');
    assert.match(text(id('expense-list')), /其他费用.*合成公告费/);
    assert(!text(id('expense-list')).includes('保全担保费'));
    assert.match(text(id('fee-list')), /15\.33.*90\.00/);
    assert.match(text(id('case-archive-body')), /2\.01.*原金额未记录.*0\.00/s);
    assert(id('file-list').querySelectorAll('[download]').every(node => node.getAttribute('href').startsWith('/api/cases/8/file?')));
    assert.equal(id('file-list').querySelectorAll('[download]').length, 1);
    const edit = id('edit-form');
    assert.deepEqual(edit.elements.case_type.options.map(o => o.value), CASE_TYPE_FORM_ORDER);
    assert.equal(edit.elements.case_type.value, '未分类');
    assertAttribution(edit, role);
    assert.match(text(id('case-attribution')), /甲公司.*法务部.*张法务.*李律师/);
    if (role !== 'viewer') {
      const modal = id('edit-case-dialog');
      await id('case-edit-open').emit('click');
      assert(modal.open && !id('edit-basic').hidden);
      assert.equal(document.activeElement, edit.elements.name);
      await assertIntakeTabs(edit, 'edit');
      const results = await fillResults(edit);
      await edit.emit('submit');
      assert.deepEqual(JSON.parse(requests.at(-1).body), { ...results, version: 7 });
      assert(modal.open && !id('edit-error').hidden);
      assert.match(text(id('edit-error')), /记录已更新/);
      await id('edit-case-cancel').emit('click');
      assert(!modal.open);
      for (const key of ['team', 'outcome']) {
        await document.querySelector('[data-edit-group="' + key + '"]').emit('click');
        assert(modal.open && !id('edit-' + key).hidden);
        assert.equal(edit.querySelector('[data-disposition-kind] textarea').value, '');
        if (key === 'team') await id('edit-case-close').emit('click');
      }
      const settlement = edit.querySelector('[data-amount-kind="settled"]');
      await settlement.querySelector('.claim-remove').emit('click');
      await edit.emit('submit', { submitter: edit.querySelector('button[type="submit"]') });
      assert.deepEqual(JSON.parse(requests.at(-1).body), { settled_items: [], version: 7 });
      await settlement.querySelector('[data-add-amount]').emit('click');
      settlement.querySelector('.claim-money').value = '10000.00';
      settlement.querySelector('.claim-label').value = '本金';
      const primary = edit.querySelector('[data-amount-kind="claim"] select');
      primary.value = 'EUR';
      await primary.emit('change');
      assert.equal(settlement.querySelector('select').value, 'EUR');
      assert.deepEqual(edit.querySelectorAll('[data-amount-kind="award"] select').map(n => n.value), ['CNY', 'USD']);
      await edit.emit('submit', { submitter: edit.querySelector('button[type="submit"]') });
      const changedCurrency = JSON.parse(requests.at(-1).body);
      assert.deepEqual(Object.keys(changedCurrency).sort(), ['claim_items', 'currency', 'version']);
      assert.equal(changedCurrency.currency, 'EUR');
      primary.value = 'CNY';
      await primary.emit('change');
      assert.equal(settlement.querySelector('select').value, 'CNY');
      edit.elements.name.value = '合成冲突草稿';
      await edit.emit('submit', { submitter: edit.querySelector('button[type="submit"]') });
      assert.deepEqual(JSON.parse(requests.at(-1).body), { name: '合成冲突草稿', version: 7 });
      assert.equal(edit.elements.name.value, '合成冲突草稿');
      await id('edit-case-cancel').emit('click');
      const contact = id('contact-form');
      contact.elements.name.value = '新增合成联系人';
      await contact.emit('submit', { submitter: contact.querySelector('button[type="submit"]') });
      const createdContact = requests.find(request => request.method === 'POST' && request.route === '/cases/8/contacts');
      assert.equal(JSON.parse(createdContact.body).name, '新增合成联系人');

      const addFact = id('fact-add').emit('click');
      const factForm = document.querySelector('[role="dialog"] form');
      factForm.querySelector('textarea').value = '新增合成事实';
      await factForm.emit('submit');
      await addFact;
      await flush();
      const createdFact = requests.find(request => request.method === 'POST' && request.route === '/cases/8/facts');
      assert.equal(JSON.parse(createdFact.body).content, '新增合成事实');

      const addFee = id('fee-add').emit('click');
      const feeForm = document.querySelector('[role="dialog"] form');
      const [feeCurrency] = feeForm.querySelectorAll('select');
      assert.equal(feeCurrency.value, 'CNY');
      const [amount, percent] = feeForm.querySelectorAll('input');
      amount.value = '10.05';
      percent.value = '50';
      await feeForm.emit('submit');
      await addFee;
      await flush();
      const createdFee = requests.find(request => request.method === 'POST' && request.route === '/cases/8/fees');
      assert.deepEqual(JSON.parse(createdFee.body), { currency: 'CNY', agreed_amount: '10.05', payable_percent: '50', status: 'unpaid', note: '' });

      const addExpense = id('expense-add').emit('click');
      const expenseForm = document.querySelector('[role="dialog"] form');
      const [kind, expenseCurrency, expenseStatus] = expenseForm.querySelectorAll('select');
      const [name, expenseAmount] = expenseForm.querySelectorAll('input');
      kind.value = 'other';
      assert.equal(expenseCurrency.value, 'CNY');
      expenseCurrency.value = 'USD';
      expenseStatus.value = 'paid';
      name.value = '合成新费用名';
      expenseAmount.value = '0.00';
      expenseForm.querySelector('textarea').value = '合成逐笔备注';
      await expenseForm.emit('submit');
      await addExpense;
      const createdExpense = requests.find(entry => entry.method === 'POST' && entry.route === '/cases/8/expenses');
      assert.deepEqual(JSON.parse(createdExpense.body), {
        kind: 'other', name: '合成新费用名', currency: 'USD', amount: '0.00', status: 'paid', note: '合成逐笔备注',
      });

      const editExpense = id('expense-list').querySelector('button').emit('click');
      const expenseEditForm = document.querySelector('[role="dialog"] form');
      expenseEditForm.querySelector('textarea').value = '费用冲突草稿';
      await expenseEditForm.emit('submit');
      const updatedExpense = requests.find(entry => entry.method === 'PATCH' && entry.route === '/cases/8/expenses/34');
      assert.equal(JSON.parse(updatedExpense.body).version, 2);
      assert.equal(expenseEditForm.querySelector('textarea').value, '费用冲突草稿');
      assert.match(text(expenseEditForm.querySelector('[role="alert"]')), /记录已更新/);
      const cancelExpense = expenseEditForm.querySelector('button[type="button"]');
      await cancelExpense.emit('click');
      await editExpense;

      id('up-files').files = [new File(['仅合成'], '材料测试.txt')];
      await id('up-btn').emit('click');
      const uploaded = requests.find(request => request.method === 'PUT' && request.route === '/cases/8/files');
      assert.equal(new URLSearchParams(uploaded.query).get('dir'), '证据整理');
      assert.equal(uploaded.body.name, '材料测试.txt');

      const attachmentButton = id('file-list').querySelector('button');
      const registration = attachmentButton.emit('click');
      const confirm = [...document.querySelectorAll('[role="dialog"] button')].find(button => text(button) === '登记');
      await confirm.emit('click');
      await registration;
      const attached = requests.find(request => request.method === 'POST' && request.route === '/cases/8/attachments');
      assert.deepEqual(JSON.parse(attached.body), { rel_path: '证据整理/材料.txt' });
    } else {
      assert(!edit.listeners.has('submit') && !id('fact-add').listeners.has('click') && !id('up-btn').listeners.has('click'));
      assert(!document.querySelector('.case-stages button'));
      assert(!id('case-dispositions-edit').listeners.has('click'));
      assert(!id('expense-add').listeners.has('click'));
    }
    if (role === 'admin') {
      const fold = id('case-changes-fold');
      fold.open = true;
      await fold.emit('toggle');
      await flush();
      const last = id('case-changes-body').querySelector('button');
      await Promise.all([last.emit('click'), last.emit('click')]);
      assert.equal(paths(requests).filter(route => route === '/cases/8/audit').length, 2);
      assert.equal(text(id('case-changes-body')).match(/derive-deadline/g).length, 1);
      assert.match(text(id('case-changes-body')), /derive-task/);
      assert.equal(last.hidden, true);
    }
  }
  for (const role of ['admin', 'editor', 'viewer']) {
    let row = { ...caseRow, law_firm: '', case_no: '合成案号', cause: '合同', court: '合成法院',
      client: '甲', client_role: '原告', opponent: '乙', judgment_items: [{ content: '<合成判决>' }, { content: '第二项' }],
      mediation_items: [{ content: '合成调解' }], ruling_items: [{ content: '合成裁定' }], note: '原备注\n<合成来源>' };
    const requests = await page('case.html', 'case', role, '?id=8', entry => {
      if (entry.route !== '/cases/8') return;
      if (entry.method === 'PATCH') {
        row = { ...row, note: JSON.parse(entry.body).note, version: row.version + 1 };
        return { status: 200, body: row };
      }
      return { status: 200, body: { ...reads['/cases/8'], case: row } };
    });
    assert(id('case-finance-strip').hidden);
    assert.deepEqual(id('subtitle').querySelectorAll('dd').map(text), ['合成案号', '合同', '合成法院', '甲（原告）', '乙']);
    assert.match(text(id('case-team').querySelector('.prop-more summary')), /展开 1 项待补字段（承办律所）/);
    assert(!id('case-dispositions').hidden);
    assert.deepEqual(id('case-dispositions').querySelectorAll('ol li').map(text), ['<合成判决>', '第二项', '合成调解', '合成裁定']);
    const button = id('case-note-edit');
    assert.equal(id('case-source-info').hidden, false);
    assert.equal(id('case-source-text').textContent, row.note);
    assert(!id('case-source-text').classList.contains('section-empty'));
    assert.equal(button.hidden, role === 'viewer');
    if (role === 'viewer') {
      assert(!button.listeners.has('click'));
      continue;
    }
    assert.equal(text(button), '编辑备注');
    const note = '背景更新\n<关键风险>';
    const patches = () => requests.filter(entry => entry.method === 'PATCH');
    for (const value of [row.note, note]) {
      const editing = button.emit('click');
      const form = document.querySelector('[role="dialog"] form');
      assert.equal(text(form.querySelector('h3')), '编辑案件备注');
      const input = form.querySelector('textarea');
      assert.equal(input.getAttribute('rows'), '6');
      assert.equal(input.value, row.note);
      input.value = value;
      await form.emit('submit');
      await editing;
      assert(!document.querySelector('[role="dialog"]'));
      if (value !== note) assert.equal(patches().length, 0);
    }
    assert.equal(patches().length, 1);
    assert.equal(patches()[0].route, '/cases/8');
    assert.deepEqual(JSON.parse(patches()[0].body), { note, version: 7 });
    assert.equal(id('case-source-text').textContent, note);
    assert.equal(id('edit-form').elements.note.value, note);
  }
  const groups = [
    { key: 'civil', group: '民事及通用', types: [...options.event_types, { id: 'filed', label: '立案' }] },
    { key: 'admin', group: '行政专用', types: [{ id: 'review', label: '复议' }] },
    { key: 'criminal', group: '刑事专用', types: [{ id: 'arrest', label: '逮捕' }] },
  ];
  const grouped = { ...options, event_type_groups: groups, event_types: groups.flatMap(g => g.types) };
  async function openEvents(type, procedure, meta = grouped, eventType = 'hearing') {
    await page('case.html', 'case', 'admin', '?id=8', entry => {
      if (entry.route === '/case-options') return { status: 200, body: meta };
      if (entry.route === '/cases/8') return { status: 200, body: {
        ...reads['/cases/8'], case: { ...caseRow, case_type: type, procedure },
        events: [{ ...reads['/cases/8'].events[0], type: eventType }],
      } };
    });
    const create = document.createElement;
    document.createElement = tag => {
      const node = create(tag);
      if (tag === 'dialog') node.showModal = () => { node.open = true; };
      return node;
    };
    await document.querySelector('[data-add="events"]').emit('click');
    return document.querySelector('.trace-dialog select[name="type"]');
  }
  const labels = select => select.querySelectorAll('optgroup').map(g => g.getAttribute('label'));
  const events = await openEvents('民事', '一审', grouped, 'review');
  assert.deepEqual(events.options.map(o => o.value), ['hearing', 'filed']);
  assert.deepEqual(labels(events), []);
  events.value = 'filed';
  const toggle = document.querySelector('.event-type-toggle input');
  toggle.checked = true;
  await toggle.emit('change');
  assert.deepEqual(labels(events), ['民事及通用', '行政专用', '刑事专用']);
  assert.equal(events.value, 'filed');
  toggle.checked = false;
  await toggle.emit('change');
  assert.deepEqual(events.options.map(o => o.value), ['hearing', 'filed']);
  assert.equal(events.value, 'filed');
  const eventEdit = document.querySelector('.tl-node-event').parentElement.querySelector('.tl-actions button');
  await eventEdit.emit('click');
  const existing = document.querySelectorAll('.trace-dialog select[name="type"]').at(-1);
  assert.equal(existing.value, 'review');
  assert(existing.options.some(o => o.value === 'review'));
  await document.querySelector('[data-add="deadlines"]').emit('click');
  assert.deepEqual(document.querySelector('.trace-dialog [name="severity"]').options.map(text), ['一般', '重要', '紧急']);
  assert.deepEqual(labels(await openEvents('未分类', '刑事侦查')), ['刑事专用', '民事及通用']);
  assert.deepEqual(labels(await openEvents('行政', '一审')), ['行政专用', '民事及通用']);
  const fields = id('edit-form').elements;
  assert.equal(fields.procedure.value, '一审');
  assert.equal(id('reconsideration-precondition-field').hidden, false);
  fields.case_type.value = '刑事';
  await fields.case_type.emit('change');
  assert.equal(fields.procedure.value, '刑事侦查');
  assert.equal(fields.stage.value, '侦查');
  assert.equal(id('edit-criminal-fields').hidden, false);
  assert.equal(id('reconsideration-precondition-field').hidden, true);
  assert.deepEqual(labels(await openEvents('其他', '')), ['民事及通用', '行政专用', '刑事专用']);
  assert.equal(id('edit-form').elements.procedure.value, '');
  assert.equal((await openEvents('民事', '一审', options)).value, 'hearing');
  assert(!document.querySelector('.event-type-toggle'));
  const forbidden = await page('case.html', 'case', 'viewer', '?id=8', entry => entry.route === '/cases/8'
    ? { status: 403, body: { code: 'case_scope_forbidden', error: '当前账号无权访问该归属范围外的案件' } } : null);
  assert.deepEqual(paths(forbidden), ['/auth/me', '/case-options', '/cases/8']);
  assert.match(text(document.querySelector('.case-page')), /无权访问.*返回案件列表/);
}

if (scope === 'all' || scope === 'w3') {
  const modern = readFileSync(new URL('../../public/css/modern-ui.css', import.meta.url), 'utf8');
  assert.match(modern, /\.p-title \.count:empty\s*\{\s*display:\s*none;\s*\}/);
  for (const role of ['admin', 'editor', 'viewer']) {
    const today = await page('index.html', 'today', role, '', entry => {
      if (entry.route !== '/case-dashboard/today') return;
      assert(id('runway-count').hidden, 'The count must be hidden before the first render');
      id('runway-count').hidden = false;
      id('runway-count').textContent = '旧计数';
    });
    const expectedToday = ['/auth/me', ...notificationRequests, '/case-dashboard/today'];
    assert.deepEqual(paths(today), expectedToday);
    assert.equal(text(id('runway-count')), '');
    assert(id('runway-count').hidden);
    assert.match(text(id('runway-meta')), /按剩余天数升序.*1 项/);
    assert.equal(text(id('gap-meta')), '在办案件均已设置跟进 DDL ✓');
    notificationRequests = [];
    assert.match(text(id('sec-lead')), /合成期限/);
    assert.match(text(id('sec-tasks')), /合成待办/);
    assert.match(text(id('sec-weektasks')), /本周无新增待办/);
    await id('sec-tasks').querySelector('button').emit('click');
    assert.match(text(document.querySelector('[role="dialog"]')), /合成待办/);
    assert(!document.querySelector('[role="dialog"] input'));
    assert.deepEqual(paths(today), expectedToday);

    const calendar = await page('calendar.html', 'calendar', role);
    assert.deepEqual(paths(calendar), ['/auth/me', '/case-dashboard/calendar']);
    assert.match(text(id('grid')), /合成期限/);
    assert.match(text(id('unplanned-list')), /合成未排期/);
    assert(![...document.querySelectorAll('#grid [draggable]')].some(node => node.getAttribute('draggable') === 'true'));
    for (const [node, event, label] of [
      [id('unplanned-list').querySelector('button'), 'click', '合成未排期'],
      [id('grid').querySelector('.cal-chip.task'), 'click', '合成待办'],
      [id('grid').querySelector('.task-span'), 'keydown', '合成跨日待办'],
    ]) {
      await node.emit(event, { key: 'Enter' });
      const dialog = document.querySelector('[role="dialog"]');
      assert(text(dialog).includes(label));
      assert(!dialog.querySelector('input, textarea, select'));
      await dialog.querySelector('button').emit('click');
    }
    await id('next').emit('click');
    await flush();
    assert.match(text(id('cal-load')), /本月无排期/);
    await id('prev').emit('click');
    await flush();
    assert.match(text(id('grid')), /合成期限/);
    assert.equal(calendar[1].query, calendar.at(-1).query);
    assert(calendar.every(call => call.method === 'GET'));
  }
}

if (scope === 'all') {
  const dir = new URL('../../public/', import.meta.url);
  const scripts = new Set();
  for (const file of readdirSync(dir).filter(f => f.endsWith('.html') && f !== 'phase2.html')) {
    const html = readFileSync(new URL(file, dir), 'utf8');
    const script = html.match(/<script>.*anjian-skin.*<\/script>/)?.[0];
    assert(script?.includes("jade:'#111318'") && html.indexOf(script) < html.indexOf('rel="stylesheet"'), file);
    scripts.add(script);
  }
  assert.equal(scripts.size, 1, 'skin bootstrap must match on all active pages');
  const css = readFileSync(new URL('../../public/css/overview.css', import.meta.url), 'utf8');
  assert.match(css, /#overview,#overview \* \{box-sizing:border-box/);
  assert.match(css, /\.ov-filter-box :is\(input,button,select\) \{min-width:0;width:100%/);
  for (const prefix of ['body[data-layout="mobile"]', '@media (max-width:720px)']) {
    assert(css.includes(prefix));
    const rules = css.slice(css.indexOf(prefix) + prefix.length).split('@media')[0];
    assert.match(rules, /:is\(\.ov-filter-top,\.ov-filters\) \{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
    assert.match(rules, /\.ov-filter-top input \{grid-column:1\/-1\}/);
  }
  for (const [risks, note] of [
    [['major', 'important'], '高危：重大 1 · 重要 1'],
    [['important', 'normal'], '高危：重要 1'],
    [['normal', 'normal'], '暂无高危案件'],
  ]) {
    globalThis.document = loadDocument(new URL('../../public/overview.html', import.meta.url));
    const cases = risks.map((risk_level, i) => ({ ...caseRow, id: i + 1, risk_level, created_at: now,
      currency: i ? 'CNY' : 'USD', claim_amount_fen: '10000', exposure_amount_fen: '5000', expense_total_fen: '2000',
      deadlines_due_total: 0, deadlines_on_time: 0, deadlines_overdue: 0, timeline: [] }));
    const fx = { enabled: true, ready: true, rates: { USD: { num: '7', den: '1' } } };
    renderOverview({ cases, today: now, year: now.slice(0, 4), filters: {}, fx }, overviewModel());
    const cells = document.querySelectorAll('.ov-strip-cell');
    assert.equal(cells.length, 4);
    assert.equal(text(cells[1].querySelector('strong')), '≈ ¥800.00');
    assert.equal(text(cells[2].querySelector('.ov-strip-valrow')), '≈ ¥400.00');
    assert.equal(text(cells[2].querySelector('.ov-strip-note')), note);
    for (const cell of cells.slice(1, 3)) assert.match(text(cell), /折合人民币/);
    assert.match(text(document.querySelectorAll('.ov-sub-charts .ov-card-metric').at(-1)), /≈ ¥160\.00.*折合人民币/);
  }
  globalThis.document = loadDocument(new URL('../../public/overview.html', import.meta.url));
  const cases = ['USD', 'CNY'].map((currency, i) => ({ ...caseRow, id: i + 8, name: '合成案件' + i,
    risk_level: 'major', created_at: now, currency, claim_amount_fen: '10000', exposure_amount_fen: i ? null : '5000',
    deadlines_due_total: 0, deadlines_on_time: 0, deadlines_overdue: 0, timeline: [] }));
  const fx = { enabled: true, ready: true, rates: { USD: { num: '7', den: '1' } } };
  const opened = [];
  const downloads = [];
  renderOverview({ cases, today: now, year: now.slice(0, 4), filters: {}, fx }, overviewModel(), {
    open: id => opened.push(id),
    download: (format, filters) => downloads.push([format, { ...filters }]),
  });
  const [first, second] = document.querySelectorAll('.ov-click-bar');
  const preview = document.querySelector('.ov-claim-preview');
  assert(preview.hidden);
  await first.emit('click');
  assert.deepEqual(opened, []);
  assert(!preview.hidden);
  assert.equal(first.getAttribute('aria-pressed'), 'true');
  assert.equal(text(preview.querySelector('h3')), cases[0].name);
  assert.match(text(preview), /甲公司 · 一审 \/ 待受理.*在办.*重大/);
  assert.match(text(preview), /标的额 折合人民币 ≈ ¥700\.00.*原币 USD \$100\.00.*风险敞口 USD \$50\.00/);
  const view = preview.querySelector('.ov-primary');
  assert.equal(text(view), '查看案件');
  await view.emit('click');
  assert.deepEqual(opened, [cases[0].id]);
  await second.emit('click');
  assert.equal(first.getAttribute('aria-pressed'), 'false');
  assert.equal(second.getAttribute('aria-pressed'), 'true');
  assert.equal(text(preview.querySelector('h3')), cases[1].name);
  assert.doesNotMatch(text(preview), /风险敞口|原币|折合人民币/);
  await second.emit('click');
  assert(preview.hidden);
  assert.deepEqual(opened, [cases[0].id]);
  const search = document.querySelector('.ov-filter-top input');
  search.value = cases[0].name;
  search.oninput();
  const excel = document.querySelectorAll('button').find(node => text(node) === '导出 Excel (XLSX)');
  assert(excel);
  await excel.emit('click');
  assert.deepEqual(downloads, [['xlsx', { q: cases[0].name }]]);

  globalThis.document = loadDocument(new URL('../../public/overview.html', import.meta.url));
  const mixed = { ...cases[1], claim_by_currency: { CNY: '10000', USD: '5000' } };
  renderOverview({ cases: [mixed], today: now, year: now.slice(0, 4), filters: {}, fx }, overviewModel());
  assert.match(text(document.querySelector('.ov-click-bar')), /折合 ≈ ¥450\.00.*¥100\.00 \+ \$50\.00/);
  assert.match(text(document.querySelector('tbody')), /¥100\.00 \+ \$50\.00/);
  const select = document.querySelector('.ov-inline-select');
  select.value = 'USD';
  select.onchange();
  assert.match(text(document.querySelector('.ov-click-bar')), /标的 \$50\.00/);
}
console.log('Phase2 original UI synthetic DOM passed: ' + scope);
