import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import Database from 'better-sqlite3';
import { startIdentityServer } from './http-fixture.js';

const server = await startIdentityServer();
const initialPassword = crypto.randomBytes(6).toString('base64');
const password = crypto.randomBytes(12).toString('base64');
const db = new Database(server.database);
let matrixRequests = 0;
// Closed routes deny active users. On opened routes verify password revocation for every role.
const openRoutes = new Set([
  'GET /api/cases', 'POST /api/cases', 'GET /api/cases/:id', 'PATCH /api/cases/:id',
  'GET /api/cases/:id/files', 'GET /api/cases/:id/file', 'PUT /api/cases/:id/files',
  'POST /api/cases/:id/attachments',
  'GET /api/cases/:id/files/events', 'GET /api/cases/:id/files/sig',
  'POST /api/cases/:id/events', 'POST /api/cases/:id/deadlines',
  'GET /api/notifications', 'GET /api/notifications/status', 'GET /api/notifications/stream',
  'GET /api/cases/:id/contacts', 'POST /api/cases/:id/contacts',
  'GET /api/cases/:id/facts', 'POST /api/cases/:id/facts',
  'GET /api/cases/:id/fees', 'POST /api/cases/:id/fees',
]);
try {
  assert.equal((await server.request('/api/auth/me')).status, 401);
  assert.equal((await server.request('/api/bootstrap/status')).status, 403);
  assert.equal((await server.request('/api/bootstrap/status', { headers: { 'X-Anjuan-Bootstrap': 'forged' } })).status, 403);
  const initial = { method: 'POST', body: { username: 'Admin', password: initialPassword }, headers: { 'X-Anjuan-Bootstrap': server.key } };
  async function rejectPassword(route, options, size) {
    const response = await server.request(route, { method: 'POST', ...options, body: { ...options.body, password: 'a'.repeat(size) } });
    assert.equal(response.status, 400);
    assert.deepEqual(response.json, { code: 'password_invalid', error: '密码长度须为 8–20 个字符' });
  }
  await rejectPassword('/api/bootstrap/initialize', initial, 7);
  const race = await Promise.all([server.request('/api/bootstrap/initialize', initial), server.request('/api/bootstrap/initialize', initial)]);
  assert.equal(race.filter(r => r.status === 201).length, 1, 'Concurrent initialization must create exactly one administrator');
  assert.equal(db.prepare('SELECT count(*) AS n FROM users').get().n, 1);
  assert.equal((await server.request('/api/bootstrap/initialize', initial)).status, 409, 'Consumed initialization capability must not create another user');
  assert.equal((await server.request('/api/bootstrap/status', { headers: initial.headers })).json.initialized, true,
    'Trusted status readback remains available for a failed configuration switch');
  const login = async (username, password) => {
    const response = await server.request('/api/login', { method: 'POST', body: { username, password } });
    assert.equal(response.status, 200); assert(response.cookie); return response;
  };
  async function changeAndLogin(username, resetBy) {
    const first = await login(username, initialPassword);
    const { id, version } = first.json.user;
    const route = resetBy ? '/api/users/' + id + '/reset-password' : '/api/auth/change-password';
    const options = resetBy
      ? { cookie: resetBy.cookie, body: { version } }
      : { cookie: first.cookie, body: { old_password: initialPassword, version } };
    await rejectPassword(route, options, resetBy ? 7 : 21);
    const changed = await server.request(route, { ...options, method: 'POST', body: { ...options.body, password } });
    assert.equal(changed.status, 200);
    return { ...await login(username, password), revokedCookie: first.cookie };
  }
  const admin = await changeAndLogin('admin');
  assert.match(admin.headers.get('set-cookie'), /HttpOnly; SameSite=Lax; Max-Age=86400(?:;|$)/);
  await rejectPassword('/api/users', { cookie: admin.cookie, body: { username: 'TooLong', role_key: 'viewer' } }, 21);
  for (const role of ['editor', 'viewer', 'admin']) {
    const created = await server.request('/api/users', { method: 'POST', cookie: admin.cookie,
      body: { username: role + 'Account', display_name: role, role_key: role, password: initialPassword } });
    assert.equal(created.status, 201);
  }
  const editor = await changeAndLogin('editorAccount');
  const viewer = await changeAndLogin('viewerAccount', admin);
  const policyRoute = '/api/users/session-policy';
  const policy = single_session_enabled => ({ single_session_enabled, idle_timeout_hours: 24 });
  const savePolicy = (cookie, body) => server.request(policyRoute, { method: 'PATCH', cookie, body });
  const checkSession = async (session, expected) => {
    assert.equal((await server.request('/api/auth/me', { cookie: session.cookie })).status, expected);
  };
  assert.equal((await server.request(policyRoute)).status, 401);
  for (const { cookie } of [editor, viewer]) {
    assert.equal((await server.request(policyRoute, { cookie })).status, 403);
    assert.equal((await savePolicy(cookie, { single_session_enabled: true })).status, 403);
  }
  for (const invalid of [{}, { single_session_enabled: 'true' }, { single_session_enabled: 1 }, policy(true)]) {
    assert.equal((await savePolicy(admin.cookie, invalid)).status, 400);
  }
  const readPolicy = async () => (await server.request(policyRoute, { cookie: admin.cookie })).json;
  assert.deepEqual(await readPolicy(), { policy: policy(false) });
  const first = await login('adminAccount', initialPassword);
  const second = await login('adminAccount', initialPassword);
  await checkSession(first, 200);
  await checkSession(second, 200);
  async function setPolicy(enabled) {
    const saved = await savePolicy(admin.cookie, { single_session_enabled: enabled });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.json, { ok: true, policy: policy(enabled) });
    assert.deepEqual(await readPolicy(), { policy: policy(enabled) });
    assert.equal(db.prepare("SELECT value FROM settings WHERE key='auth_single_session'").get().value, String(enabled));
  }
  await setPolicy(true);
  await checkSession(first, 200);
  const exclusive = await login('adminAccount', initialPassword);
  await checkSession(first, 401);
  await checkSession(second, 401);
  await checkSession(exclusive, 200);
  const admin2 = await login('adminAccount', initialPassword);
  await checkSession(exclusive, 401);
  await checkSession(admin2, 200);
  await setPolicy(false);
  const concurrent = await login('adminAccount', initialPassword);
  await checkSession(admin2, 200);
  await checkSession(concurrent, 200);
  const policyLogs = db.prepare("SELECT actor_user_id,request_id,detail FROM audit_log WHERE action='identity.session-policy-update' ORDER BY id").all();
  assert.deepEqual(policyLogs.map(row => JSON.parse(row.detail)), [policy(true), policy(false)]);
  assert(policyLogs.every(row => row.actor_user_id === admin.json.user.id && row.request_id));
  assert.notEqual(admin.json.user.id, admin2.json.user.id);
  assert.equal((await server.request('/api/users', { cookie: viewer.cookie })).status, 403);
  assert.equal((await server.request('/api/users', { method: 'POST', cookie: editor.cookie, body: {} })).status, 403);
  const me = await server.request('/api/auth/me?user_id=' + viewer.json.user.id, { cookie: editor.cookie, headers: { 'X-Anjian-Actor': viewer.json.user.id } });
  assert.equal(me.json.user.id, editor.json.user.id);
  const profile = (cookie, body) => server.request('/api/auth/profile', { method: 'PATCH', cookie, body });
  assert.equal((await profile(undefined, {})).status, 401);
  for (const session of [admin, editor, viewer]) {
    const { cookie, json: { user } } = session;
    const { version, id } = user;
    const name = '法务' + '😀'.repeat(78);
    assert.equal((await profile(session.revokedCookie, { version, display_name: name })).status, 401);
    for (const display_name of [undefined, null, 42, '', '  ', '字'.repeat(81), '😀'.repeat(81), '\ud800', '名\x00称', '\t昵称', '昵称\n', '名\x7f称']) {
      const bad = await profile(cookie, { version, display_name });
      assert.deepEqual([bad.status, bad.json.code], [400, 'display_name_invalid']);
    }
    for (const extra of [{ user_id: admin2.json.user.id }, { role_key: 'admin' }, { username: 'other' }]) {
      const bad = await profile(cookie, { version, display_name: name, ...extra });
      assert.deepEqual([bad.status, bad.json.code], [400, 'fields_invalid']);
    }
    const missing = await profile(cookie, { display_name: name });
    assert.deepEqual([missing.status, missing.json.code], [409, 'version_conflict']);
    const saved = await profile(cookie, { version, display_name: '  ' + name + '  ' });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.json, { ok: true, user: { ...user, display_name: name, version: version + 1 } });
    const stale = await profile(cookie, { version, display_name: '旧数据' });
    assert.deepEqual([stale.status, stale.json.code], [409, 'version_conflict']);
    const active = await server.request('/api/auth/me', { cookie });
    assert.equal(active.status, 200);
    assert.deepEqual(active.json.user, saved.json.user);
    const logs = db.prepare("SELECT target_user_id, request_id FROM audit_log WHERE actor_user_id=? AND action='identity.display-name-update'").all(id);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].target_user_id, id);
    assert(logs[0].request_id);
    session.json.user = saved.json.user;
  }
  for (const [method, route] of [['POST', '/api/cases'], ['PUT', '/api/fx-settings'], ['PATCH', '/api/users/' + editor.json.user.id]]) {
    assert.equal((await server.request(route, { cookie: viewer.cookie, method, body: {} })).status, 403);
  }
  const inventory = JSON.parse(fs.readFileSync(new URL('../../docs/phase0/evidence/endpoint-permissions.json', import.meta.url)));
  for (const session of [admin, editor, viewer]) {
    for (const route of inventory.filter(r => r.file !== 'src/routes/auth.js')) {
      const open = openRoutes.has(route.method + ' ' + route.path);
      const cookie = open ? session.revokedCookie : session.cookie;
      const expected = open ? 401 : 403;
      const url = route.path.replace(/:[a-zA-Z_][a-zA-Z0-9_]*/g, 'synthetic-missing-id');
      const response = await server.request(url, { method: route.method, cookie,
        body: ['POST', 'PUT', 'PATCH', 'DELETE'].includes(route.method) ? {} : undefined });
      assert.equal(response.status, expected, `${session.json.user.role_key} must be denied ${route.method} ${url}`);
      matrixRequests++;
      if (open && session === viewer && route.method !== 'GET') {
        const denied = await server.request(url, { method: route.method, cookie: viewer.cookie, body: {} });
        assert.equal(denied.status, 403);
        assert.equal(denied.json.code, 'case_forbidden');
        matrixRequests++;
      }
      if (route.method === 'GET') {
        assert.equal((await server.request(url, { method: 'HEAD', cookie })).status, expected);
        matrixRequests++;
      }
    }
  }
  assert.equal((await server.request('/api/auth/me', { cookie: 'anjian_token=' + server.staticToken })).status, 401);
  assert.equal(db.prepare('SELECT count(*) AS n FROM sessions').get().n, 0, 'Bootstrap must invalidate old sessions');
  const obsoleteToken = crypto.randomBytes(32).toString('hex');
  db.prepare("INSERT INTO sessions(token,expires_at) VALUES (?,datetime('now','+1 day'))").run(obsoleteToken);
  assert.equal((await server.request('/api/auth/me', { cookie: 'anjian_sess=' + obsoleteToken })).status, 401,
    'A valid-looking legacy session must not authenticate a new user');
  assert.equal((await server.request('/internal/cases', { headers: { 'X-Anjian-Key': server.internalKey } })).status, 403);
  const rejectedOrigin = await server.request('/api/users', { method: 'POST', cookie: admin.cookie, body: {}, headers: { Origin: 'https://untrusted.example' } });
  assert.equal(rejectedOrigin.status, 403);
  // fetch normalizes Host in this Node version; use a real raw Host header.
  assert.equal((await server.rawRequest('/api/auth/me', { Cookie: admin.cookie, Host: 'untrusted.example' })).status, 403);
  const failed1 = await server.request('/api/login', { method: 'POST', body: { username: 'admin', password: 'incorrect' } });
  const failed2 = await server.request('/api/login', { method: 'POST', body: { username: 'unknown', password: 'incorrect' } });
  assert.deepEqual(failed1.json, failed2.json); assert.equal(failed1.status, 401);
  const viewerId = viewer.json.user.id;
  const beforeAudit = db.prepare('SELECT max(id) AS id FROM audit_log').get().id;
  const disabled = await server.request('/api/users/' + viewerId, { method: 'PATCH', cookie: admin.cookie,
    headers: { 'X-Anjian-Actor': editor.json.user.id }, body: { active: false, version: viewer.json.user.version } });
  assert.equal(disabled.status, 200);
  const audit = db.prepare('SELECT * FROM audit_log WHERE id>? ORDER BY id LIMIT 1').get(beforeAudit);
  assert.equal(audit.actor_user_id, admin.json.user.id); assert.equal(audit.target_user_id, viewerId);
  assert.equal((await server.request('/api/auth/me', { cookie: viewer.cookie })).status, 401);
  assert.equal((await server.request('/api/users/' + viewerId, { method: 'PATCH', cookie: admin.cookie, body: { active: true, version: 1 } })).status, 409);
  assert.equal((await server.request('/api/users/' + viewerId, { method: 'PATCH', cookie: admin.cookie, body: { active: true, version: disabled.json.user.version, user_id: editor.json.user.id } })).status, 400);
  const passwordChanged = await server.request('/api/auth/change-password', { method: 'POST', cookie: editor.cookie,
    body: { old_password: password, password: '😀'.repeat(20), version: editor.json.user.version } });
  assert.equal(passwordChanged.status, 200); assert.match(passwordChanged.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal((await server.request('/api/auth/me', { cookie: editor.cookie })).status, 401);
  const adminRace = await Promise.all([
    server.request('/api/users/' + admin.json.user.id, { method: 'PATCH', cookie: admin.cookie, body: { role_key: 'viewer', version: admin.json.user.version } }),
    server.request('/api/users/' + admin2.json.user.id, { method: 'PATCH', cookie: admin2.cookie, body: { role_key: 'viewer', version: 1 } }),
  ]);
  assert.equal(adminRace.filter(r => r.status === 200).length, 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM users WHERE active=1 AND role_key='admin'").get().n, 1);
  const remaining = adminRace[0].status === 200 ? admin2 : admin;
  const logout = await server.request('/api/logout', { method: 'POST', cookie: remaining.cookie });
  assert.equal(logout.status, 200);
  assert.equal((await server.request('/api/auth/me', { cookie: remaining.cookie })).status, 401);
  assert.equal(db.prepare('SELECT count(*) AS n FROM sessions').get().n, 1,
    'Only the deliberately injected obsolete row remains; new logins never write legacy sessions');
  assert.equal(db.prepare('SELECT token FROM sessions').get().token, obsoleteToken);
  console.log(JSON.stringify({ test: 'identity HTTP', initializationRace: true, businessMatrixRequests: matrixRequests,
    phase2: true, adminAlsoDenied: true, csrfAndHost: true, userIdAudit: true, revocation: true, lastAdminRace: true, logout: true }));
} finally { db.close(); await server.stop(); }
