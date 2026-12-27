import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import Database from 'better-sqlite3';
import { startIdentityServer } from '../phase1/http-fixture.js';
import { TestResources, bounded } from '../phase1/test-resources.js';

const resources = new TestResources(import.meta.url);
const root = resources.directory(fs.mkdtempSync(path.join(os.tmpdir(), 'anjuan-p5-e2e-')));
const mkdir = name => {
  const dir = path.join(root, name);
  fs.mkdirSync(dir);
  return dir;
};
const liveDir = mkdir('live');
const backupParent = mkdir('backups');
const restoreParent = mkdir('restores');
const password = crypto.randomBytes(12).toString('base64');
const checks = [];
let failure;

async function startBackend(dataDir) {
  const server = await startIdentityServer({
    database: path.join(dataDir, 'anjian.db'),
    filesRoot: path.join(dataDir, '案件夹'),
    reminderPollSeconds: 1,
  });
  resources.directory(server.root);
  resources.cleanup('phase5 backend', () => server.stop(), 20);
  return server;
}

async function stopBackend(server) {
  const ended = once(server.child, 'exit');
  server.child.send({ type: 'anjuan:shutdown' });
  assert.deepEqual(await bounded(ended, 'IPC graceful shutdown', 12000), [0, null]);
}

async function api(server, expectedStatus, route, { cookie, method = 'GET', body, headers } = {}) {
  const res = await server.request('/api' + route, { cookie, method, body, headers });
  assert.equal(res.status, expectedStatus, `${method} ${route}: got ${res.status} (${res.json?.code || res.text || ''})`);
  checks.push([method, route.replace(/[a-f0-9-]{36}/g, '<id>'), expectedStatus]);
  return res;
}

async function waitUntil(fn, predicate, label) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const value = await fn();
    if (predicate(value)) return value;
    await wait(100);
  }
  assert.fail(label);
}

async function openNotificationStream(server, cookie, extraHeaders = {}) {
  const controller = new AbortController();
  resources.cleanup('abort notification stream', () => controller.abort(), 25);
  const response = await fetch(server.address + '/api/notifications/stream?user_id=forged-target', {
    headers: { Cookie: cookie, ...extraHeaders },
    signal: controller.signal,
  });
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  return {
    async nextEvent() {
      for (;;) {
        const match = /data: (.+)\n\n/u.exec(buffer);
        if (match) {
          buffer = buffer.slice(match.index + match[0].length);
          return JSON.parse(match[1]);
        }
        const chunk = await bounded(reader.read(), 'SSE delivery', 8000);
        assert.equal(chunk.done, false);
        buffer += decoder.decode(chunk.value, { stream: true });
      }
    },
    async expectClosed() {
      await bounded(reader.read().then(chunk => assert.equal(chunk.done, true), () => {}), 'SSE revocation close', 8000);
    },
    abort: () => controller.abort(),
  };
}

const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const fireAtLocal = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 16);

try {
  // 1. Cold start & concurrent single-admin bootstrap
  const live = await startBackend(liveDir);
  await api(live, 401, '/cases');
  await api(live, 401, '/cases', { cookie: 'anjian_token=' + live.staticToken });

  const bootRace = await Promise.all([
    live.request('/api/bootstrap/initialize', {
      method: 'POST',
      headers: { 'X-Anjuan-Bootstrap': live.key },
      body: { username: 'P5Admin', display_name: 'Phase5合成管理员', password },
    }),
    live.request('/api/bootstrap/initialize', {
      method: 'POST',
      headers: { 'X-Anjuan-Bootstrap': live.key },
      body: { username: 'P5AdminSecond', display_name: '并发竞争账号', password },
    }),
  ]);
  assert.deepEqual(bootRace.map(r => r.status).sort(), [201, 409]);
  const winner = bootRace.find(r => r.status === 201).json.user;
  const adminUsername = winner.username;

  const login = async username => (await api(live, 200, '/login', {
    method: 'POST',
    body: { username, password },
  }));
  const admin = await login(adminUsername);
  const editorUser = (await api(live, 201, '/users', {
    cookie: admin.cookie,
    method: 'POST',
    body: { username: 'P5Editor', display_name: 'Phase5合成编辑', role_key: 'editor', password },
  })).json.user;
  const viewerUser = (await api(live, 201, '/users', {
    cookie: admin.cookie,
    method: 'POST',
    body: { username: 'P5Viewer', display_name: 'Phase5合成只读', role_key: 'viewer', password },
  })).json.user;
  const editor = await login('P5Editor');
  const viewer = await login('P5Viewer');

  // 2. Shared case creation, visibility across all 3 roles, and concurrent optimistic locking
  const createdCase = (await api(live, 201, '/cases', {
    cookie: admin.cookie,
    method: 'POST',
    body: {
      name: '合成买卖合同纠纷案-Phase5',
      case_no: '（2026）合民初5001号',
      client: '合成原告甲公司',
      court: '合成中级人民法院',
      procedure: '一审',
      folder_path: '案卷-Phase5-合成合同纠纷',
      note: '端到端集成测试用虚构案件',
    },
    headers: { 'X-Anjian-Actor': viewerUser.id },
  })).json;
  const casePath = '/cases/' + createdCase.id;

  for (const account of [admin, editor, viewer]) {
    const listed = (await api(live, 200, '/cases', { cookie: account.cookie })).json;
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, createdCase.id);
    const detail = (await api(live, 200, casePath, { cookie: account.cookie })).json;
    assert.equal(detail.case.name, createdCase.name);
  }

  const patchRace = await Promise.all([
    live.request('/api' + casePath, {
      method: 'PATCH',
      cookie: admin.cookie,
      body: { version: createdCase.version, note: '管理员并发修订' },
    }),
    live.request('/api' + casePath, {
      method: 'PATCH',
      cookie: editor.cookie,
      body: { version: createdCase.version, note: '编辑并发修订' },
    }),
  ]);
  assert.deepEqual(patchRace.map(r => r.status).sort(), [200, 409]);

  // 3. Contacts, facts, simplified lawyer fees, and case expenses
  const contact = (await api(live, 201, casePath + '/contacts', {
    cookie: editor.cookie,
    method: 'POST',
    body: { name: '合成法务联系人', role: '当事人', phone: '138-0000-0000', org: '合成甲公司' },
    headers: { 'X-Anjian-Actor': admin.json.user.id },
  })).json;
  const fact = (await api(live, 201, casePath + '/facts', {
    cookie: admin.cookie,
    method: 'POST',
    body: { content: '2026-10-01 签订合成买卖合同', occurred_on: '2026-10-01', source: '合同原件' },
  })).json;
  const fee = (await api(live, 201, casePath + '/fees', {
    cookie: editor.cookie,
    method: 'POST',
    body: { agreed_amount: '12000.00', payable_percent: '85', status: 'unpaid', note: '一审基础律师费' },
  })).json;
  assert.equal(fee.payable_amount, '10200.00');
  const expense1 = (await api(live, 201, casePath + '/expenses', {
    cookie: admin.cookie,
    method: 'POST',
    body: { kind: 'litigation', name: '', amount: '500.00', status: 'paid', note: '受理费' },
  })).json;
  const expense2 = (await api(live, 201, casePath + '/expenses', {
    cookie: editor.cookie,
    method: 'POST',
    body: { kind: 'other', name: '公告费', amount: '120.50', status: 'unpaid', note: '合成公告费' },
  })).json;

  // 4. Files: upload, collision safety, Windows reserved/ADS blocking, download & HEAD
  const evidenceText = 'Phase 5 端到端合成起诉状正文 — SHA256 完整性校验样例';
  const evidenceHash = sha256(Buffer.from(evidenceText, 'utf8'));
  const uploadFile = async (name, cookie, expectedStatus) => {
    const res = await fetch(
      live.address + '/api' + casePath + '/files?' + new URLSearchParams({ name, dir: '证据整理' }),
      {
        method: 'PUT',
        body: Buffer.from(evidenceText, 'utf8'),
        headers: { Cookie: cookie, 'Content-Type': 'application/octet-stream' },
      }
    );
    assert.equal(res.status, expectedStatus, `PUT file ${name}`);
    checks.push(['PUT', casePath + '/files', expectedStatus]);
    return res.status === 200 ? res.json() : null;
  };
  const uploaded1 = await uploadFile('合成起诉状.txt', editor.cookie, 200);
  const uploaded2 = await uploadFile('合成起诉状.txt', admin.cookie, 200);
  assert.notEqual(uploaded1.rel_path, uploaded2.rel_path, 'same-name upload must not overwrite original');
  await uploadFile('CON.txt', admin.cookie, 400);
  await uploadFile('bad:stream.txt', editor.cookie, 400);
  await uploadFile('viewer-forbidden.txt', viewer.cookie, 403);

  const downloadRes = await fetch(
    live.address + '/api' + casePath + '/file?' + new URLSearchParams({ path: uploaded1.rel_path }),
    { headers: { Cookie: viewer.cookie } }
  );
  assert.equal(downloadRes.status, 200);
  assert.equal(downloadRes.headers.get('cache-control'), 'no-store');
  assert.equal(sha256(Buffer.from(await downloadRes.arrayBuffer())), evidenceHash);

  // 5. Viewer write denials & closed-module enforcement (all roles including admin)
  for (const [method, route, body] of [
    ['POST', '/cases', { name: '只读禁止建案' }],
    ['PATCH', casePath, { version: createdCase.version + 1, note: '只读禁止改案' }],
    ['POST', casePath + '/contacts', { name: '只读禁止', role: '其他' }],
    ['POST', casePath + '/facts', { content: '只读禁止' }],
    ['POST', casePath + '/fees', { agreed_amount: '10.00', payable_percent: '100', status: 'unpaid', note: '' }],
    ['POST', casePath + '/expenses', { kind: 'litigation', name: '', amount: '10.00', status: 'unpaid', note: '' }],
    ['POST', casePath + '/reminders', { title: '只读禁止提醒', fire_at_local: fireAtLocal() }],
    ['POST', '/data-transfers/backup', { parent: backupParent, request_key: crypto.randomUUID() }],
    ['POST', '/users', { username: 'NoPerm', display_name: 'NoPerm', role_key: 'viewer', password }],
  ]) {
    await api(live, 403, route, { cookie: viewer.cookie, method, body });
  }
  for (const [method, route, body] of [
    ['GET', '/settings', undefined],
    ['GET', '/agent/config', undefined],
    ['GET', '/legalrag/status', undefined],
    ['GET', '/fees/overview', undefined],
    ['DELETE', casePath, undefined],
    ['DELETE', '/attachments/' + uploaded1.attachment.id, undefined],
  ]) {
    await api(live, 403, route, { cookie: admin.cookie, method, body });
  }
  const internalDenied = await live.request('/internal/agent-proposals', {
    method: 'POST',
    cookie: admin.cookie,
    headers: { 'X-Anjian-Key': live.internalKey },
    body: {},
  });
  assert.equal(internalDenied.status, 403);

  // 6. Shared reminders, independent per-account SSE/read state, and session revocation
  assert.equal((await api(live, 200, '/reminder-settings', { cookie: admin.cookie })).json.settings.remind_hearing_eve_time, '12:00');
  await api(live, 200, '/reminder-settings', { cookie: admin.cookie, method: 'PUT', body: { remind_hearing_eve_time: '15:30' } });

  const [adminStream, editorStream] = await Promise.all([
    openNotificationStream(live, admin.cookie, { 'X-Anjian-Actor': editorUser.id }),
    openNotificationStream(live, editor.cookie, { 'X-Anjian-Actor': viewerUser.id }),
  ]);
  const manualReminder = (await api(live, 201, casePath + '/reminders', {
    cookie: editor.cookie,
    method: 'POST',
    body: { title: 'Phase5 共享开庭提醒', body: '核对证据原件', fire_at_local: fireAtLocal() },
  })).json;
  const [adminEvt, editorEvt] = await Promise.all([adminStream.nextEvent(), editorStream.nextEvent()]);
  assert.notEqual(adminEvt.id, editorEvt.id);
  const viewerInbox = (await api(live, 200, '/notifications?user_id=' + admin.json.user.id, { cookie: viewer.cookie })).json;
  assert.equal(viewerInbox.length, 1);
  assert.equal(viewerInbox[0].reminder_id, manualReminder.id);
  assert(![adminEvt.id, editorEvt.id].includes(viewerInbox[0].id));

  // Cross-account isolation
  await api(live, 404, '/notifications/' + editorEvt.id, { cookie: admin.cookie });
  await api(live, 404, '/notifications/' + editorEvt.id + '/read', { cookie: admin.cookie, method: 'POST' });
  await api(live, 400, '/notifications/' + adminEvt.id + '/read', {
    cookie: admin.cookie,
    method: 'POST',
    body: { user_id: editorUser.id },
  });
  await api(live, 200, '/notifications/' + adminEvt.id + '/shown', { cookie: admin.cookie, method: 'POST' });
  await api(live, 200, '/notifications/' + adminEvt.id + '/read', { cookie: admin.cookie, method: 'POST' });
  assert.equal((await api(live, 200, '/notifications/status', { cookie: admin.cookie })).json.unread, 0);
  assert.equal((await api(live, 200, '/notifications/status', { cookie: editor.cookie })).json.unread, 1);
  assert.equal((await api(live, 200, '/notifications/status', { cookie: viewer.cookie })).json.unread, 1);

  // Deactivate editor: live SSE closes & token immediately revoked
  await api(live, 200, '/users/' + editorUser.id, {
    cookie: admin.cookie,
    method: 'PATCH',
    body: { version: editorUser.version, active: false },
  });
  await editorStream.expectClosed();
  await api(live, 401, '/notifications', { cookie: editor.cookie });
  await api(live, 401, '/cases', { cookie: editor.cookie });

  // 7. Unified backup -> inspect -> restore to new isolated directory -> reopen backend
  const waitJob = id => waitUntil(
    async () => (await live.request('/api/data-transfers/' + id, { cookie: admin.cookie })).json,
    job => job?.state && job.state !== 'running',
    'data-transfer job timeout'
  );
  const backupJob = (await api(live, 202, '/data-transfers/backup', {
    cookie: admin.cookie,
    method: 'POST',
    body: { parent: backupParent, request_key: crypto.randomUUID() },
  })).json;
  const backupDone = await waitJob(backupJob.id);
  assert.equal(backupDone.state, 'succeeded', JSON.stringify(backupDone));
  const backupPath = backupDone.result_path;
  const inspected = (await api(live, 200, '/data-transfers/inspect', {
    cookie: admin.cookie,
    method: 'POST',
    body: { backup: backupPath },
  })).json;
  assert.equal(inspected.backup_id, backupJob.id);

  const restoreJob = (await api(live, 202, '/data-transfers/restore', {
    cookie: admin.cookie,
    method: 'POST',
    body: {
      backup: backupPath,
      backupId: inspected.backup_id,
      parent: restoreParent,
      request_key: crypto.randomUUID(),
      confirm: true,
    },
  })).json;
  const restoreDone = await waitJob(restoreJob.id);
  assert.equal(restoreDone.state, 'succeeded', JSON.stringify(restoreDone));
  const restoredDir = restoreDone.result_path;

  // Verify restored SQLite invariants & audit integrity before reopening
  const inspectDb = resources.database(new Database(path.join(restoredDir, 'anjian.db'), { readonly: true }));
  assert.equal(inspectDb.pragma('integrity_check', { simple: true }), 'ok');
  assert.deepEqual(inspectDb.pragma('foreign_key_check'), []);
  assert.equal(inspectDb.prepare('SELECT count(*) FROM user_sessions').pluck().get(), 0);
  assert.equal(inspectDb.prepare('SELECT active FROM users WHERE id=?').pluck().get(editorUser.id), 0);
  const auditRows = inspectDb.prepare('SELECT actor, actor_user_id, entity, action, detail FROM audit_log').all();
  assert(auditRows.some(r => r.entity === 'data-transfer' && r.action === 'restore'));
  assert(auditRows.some(r => r.entity === 'case' && r.action === 'create' && r.actor_user_id === admin.json.user.id));
  assert(auditRows.some(r => r.entity === 'contact' && r.action === 'create' && r.actor_user_id === editorUser.id));
  const auditBlob = JSON.stringify(auditRows);
  assert(!auditBlob.includes(password), 'audit must never contain password');
  assert(!auditBlob.includes(admin.cookie), 'audit must never contain session cookie');
  inspectDb.close();

  // Reopen fresh backend from restored directory and verify end-to-end usability
  const restoredServer = await startBackend(restoredDir);
  await api(restoredServer, 401, '/auth/me', { cookie: admin.cookie });
  const restoredAdmin = await api(restoredServer, 200, '/login', {
    method: 'POST',
    body: { username: adminUsername, password },
  });
  await api(restoredServer, 401, '/login', { method: 'POST', body: { username: 'P5Editor', password } });
  const restoredViewer = await api(restoredServer, 200, '/login', {
    method: 'POST',
    body: { username: 'P5Viewer', password },
  });

  const restoredDetail = (await api(restoredServer, 200, casePath, { cookie: restoredViewer.cookie })).json;
  assert.equal(restoredDetail.case.name, createdCase.name);
  assert.equal((await api(restoredServer, 200, casePath + '/contacts', { cookie: restoredViewer.cookie })).json[0].id, contact.id);
  assert.equal((await api(restoredServer, 200, casePath + '/facts', { cookie: restoredViewer.cookie })).json[0].id, fact.id);
  const restoredFees = (await api(restoredServer, 200, casePath + '/fees', { cookie: restoredViewer.cookie })).json;
  assert.equal(restoredFees.totals.unpaid_fen, '1020000');
  const restoredExpenses = (await api(restoredServer, 200, casePath + '/expenses', { cookie: restoredViewer.cookie })).json;
  assert.deepEqual(restoredExpenses.items.map(r => r.id).sort(), [expense1.id, expense2.id].sort());
  assert.equal((await api(restoredServer, 200, '/reminder-settings', { cookie: restoredAdmin.cookie })).json.settings.remind_hearing_eve_time, '15:30');
  assert.ok((await api(restoredServer, 200, '/notifications/' + adminEvt.id, { cookie: restoredAdmin.cookie })).json.read_at);
  assert.equal((await api(restoredServer, 200, '/notifications/status', { cookie: restoredViewer.cookie })).json.unread, 1);

  const restoredDownload = await fetch(
    restoredServer.address + '/api' + casePath + '/file?' + new URLSearchParams({ path: uploaded1.rel_path }),
    { headers: { Cookie: restoredViewer.cookie } }
  );
  assert.equal(restoredDownload.status, 200);
  assert.equal(sha256(Buffer.from(await restoredDownload.arrayBuffer())), evidenceHash);

  // Explicit logout and clean IPC shutdown on both servers
  await api(restoredServer, 200, '/logout', { cookie: restoredAdmin.cookie, method: 'POST' });
  await api(restoredServer, 200, '/logout', { cookie: restoredViewer.cookie, method: 'POST' });
  await api(restoredServer, 401, '/auth/me', { cookie: restoredAdmin.cookie });
  await stopBackend(restoredServer);

  adminStream.abort();
  await api(live, 200, '/logout', { cookie: admin.cookie, method: 'POST' });
  await api(live, 200, '/logout', { cookie: viewer.cookie, method: 'POST' });
  await stopBackend(live);

  for (const dir of [liveDir, restoredDir]) {
    const finalDb = new Database(path.join(dir, 'anjian.db'), { readonly: true });
    try {
      assert.equal(finalDb.pragma('integrity_check', { simple: true }), 'ok');
      assert.deepEqual(finalDb.pragma('foreign_key_check'), []);
      assert.equal(finalDb.prepare('SELECT count(*) FROM user_sessions').pluck().get(), 0);
    } finally {
      finalDb.close();
    }
  }

  console.log(JSON.stringify({
    suite: 'phase5-e2e-integration',
    runtime: process.versions.electron || process.version,
    platform: process.platform,
    checks: checks.length,
    offlineOnly: true,
    verified: [
      'concurrent-bootstrap',
      'three-role-rbac-and-forged-actor-rejection',
      'optimistic-lock-conflict',
      'fees-expenses-contacts-facts',
      'file-collision-windows-names-and-hash-readback',
      'closed-modules-and-delete-restrictions',
      'shared-reminders-independent-sse-and-revocation',
      'unified-backup-restore-reopen-and-clean-shutdown',
    ],
  }));
} catch (err) {
  failure = err;
  console.error(err);
  process.exitCode = 1;
} finally {
  await resources.finish(failure);
}
