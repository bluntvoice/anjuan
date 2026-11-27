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
import { encryptSecret } from '../../src/lib/secret-box.js';

const resources = new TestResources(import.meta.url);
const root = resources.directory(fs.mkdtempSync(path.join(os.tmpdir(), 'a4-')));
const use = name => { const directory = path.join(root, name); fs.mkdirSync(directory); return directory; }
const live = use('live'), backups = use('backup'), restores = use('restore');
const password = crypto.randomBytes(24).toString('base64');
const checks = [];
const loginBody = username => ({ username, password });
let failure;

async function start(dataDir) {
  const server = await startIdentityServer({ database: path.join(dataDir, 'anjian.db'), filesRoot: path.join(dataDir, '案件夹'), reminderPollSeconds: 1 });
  resources.directory(server.root);
  resources.cleanup('owned backend', () => server.stop(), 20);
  return server;
}

async function stop(server) {
  const ended = once(server.child, 'exit');
  server.child.send({ type: 'anjuan:shutdown' });
  assert.deepEqual(await bounded(ended, 'IPC stop', 12000), [0, null]);
}

async function request(server, status, route, cookie, method, body, headers) {
  const received = await server.request('/api' + route, { cookie, method, body, headers });
  assert.equal(received.status, status, `${method || 'GET'} ${route}: ${received.json?.code || ''}`);
  checks.push([method || 'GET', route.replace(/[a-f0-9-]{36}/g, '<id>'), status]);
  return received;
}

async function until(read, check, label) {
  const cutoff = Date.now() + 20000;
  while (Date.now() < cutoff) {
    const value = await read();
    if (check(value)) return value;
    await wait(100);
  }
  assert.fail(label);
}

async function stream(server, cookie, headers) {
  const abort = new AbortController();
  resources.cleanup('cancel notification stream', () => abort.abort(), 25);
  const response = await fetch(server.address + '/api/notifications/stream?user_id=forged', {
    headers: { Cookie: cookie, ...headers }, signal: abort.signal,
  });
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  return {
    async item() {
      for (;;) {
        const match = /data: (.+)\n\n/u.exec(text);
        if (match) {
          text = text.slice(match.index + match[0].length);
          return JSON.parse(match[1]);
        }
        const chunk = await bounded(reader.read(), 'SSE event', 7000);
        assert.equal(chunk.done, false);
        text += decoder.decode(chunk.value, { stream: true });
      }
    },
    async closed() {
      await bounded(reader.read().then(row => assert.equal(row.done, true), () => {}), 'SSE revoked', 7000);
    },
    abort: () => abort.abort(),
  };
}

const fireAt = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 16);
const jobs = '/data-transfers';
const fileName = '合成证据.txt';
const content = '合成附件，供 Phase 4 验收';
try {
  const server = await start(live);
  await request(server, 201, '/bootstrap/initialize', null, 'POST', loginBody('SyntheticAdmin'), { 'X-Anjuan-Bootstrap': server.key });
  const admin = (await request(server, 200, '/login', null, 'POST', loginBody('SyntheticAdmin'))).cookie;
  const create = async (name, role) => (await request(server, 201, '/users', admin, 'POST',
    { ...loginBody(name), display_name: name, role_key: role })).json.user;
  const editorUser = await create('SyntheticEditor', 'editor');
  const viewerUser = await create('SyntheticViewer', 'viewer');
  const editor = (await request(server, 200, '/login', null, 'POST', loginBody('SyntheticEditor'))).cookie;
  const viewer = (await request(server, 200, '/login', null, 'POST', loginBody('SyntheticViewer'))).cookie;
  assert.equal((await request(server, 200, '/reminder-settings', admin)).json.settings.remind_hearing_eve_time, '12:00');
  assert.equal((await request(server, 200, '/reminder-settings', admin, 'PUT', { remind_hearing_eve_time: '18:00' })).json.settings.remind_hearing_eve_time, '18:00');
  await request(server, 400, '/reminder-settings', admin, 'PUT', { remind_hearing_eve_time: '25:00' });
  assert.equal((await request(server, 200, '/reminder-settings', admin, 'PUT', { reset: true })).json.settings.remind_hearing_eve_time, '12:00');
  await request(server, 200, '/reminder-settings', admin, 'PUT', { remind_hearing_eve_time: '19:30' });
  await request(server, 403, '/reminder-settings', editor);
  await request(server, 403, '/reminder-settings', viewer, 'PUT', { reset: true });
  await request(server, 401, '/notifications');
  await request(server, 401, '/notifications/stream', 'anjian_token=' + server.staticToken);
  await request(server, 403, '/settings', admin);
  await request(server, 403, '/reminders', admin);
  await request(server, 403, '/agent/config', admin);
  await request(server, 403, '/legalrag/status', admin);
  const row = (await request(server, 201, '/cases', editor, 'POST',
    { name: '合成案卷', folder_path: '案卷-合成', procedure: '一审' })).json;
  const emptyCase = '合成空目录';
  const casePath = '/cases/' + row.id;
  fs.mkdirSync(path.join(live,'案件夹',row.folder_path,emptyCase));
  assert.ok(row.id);
  const [aStream, bStream] = await Promise.all([
    stream(server, admin, { 'X-Anjian-Actor': editorUser.id }),
    stream(server, editor, { 'X-Anjian-Actor': viewerUser.id }),
  ]);

  await request(server, 403, casePath + '/reminders', viewer, 'POST', { title: '拒绝', fire_at_local: fireAt() });
  const manual = (await request(server, 201, casePath + '/reminders', editor, 'POST',
    { title: '共享合成提醒', body: '测试通知', fire_at_local: fireAt() })).json;
  const [aEvent, bEvent] = await Promise.all([aStream.item(), bStream.item()]);
  assert.notEqual(aEvent.id, bEvent.id);
  const a = (await request(server, 200, '/notifications/' + aEvent.id, admin)).json;
  const b = (await request(server, 200, '/notifications/' + bEvent.id, editor)).json;
  assert.equal(a.reminder_id, manual.id);
  assert.equal(b.reminder_id, manual.id);
  assert.ok(a.received_at);
  assert.equal(a.shown_at, null);
  assert.equal(a.read_at, null);
  const viewerInbox = (await request(server, 200, '/notifications?user_id=' + editorUser.id, viewer)).json;
  assert.equal(viewerInbox.length, 1);
  const v = viewerInbox[0];
  assert.equal(v.reminder_id, manual.id);
  assert(![a.id, b.id].includes(v.id));
  await request(server, 404, '/notifications/' + b.id, admin);
  await request(server, 404, '/notifications/' + b.id + '/shown', admin, 'POST');
  await request(server, 404, '/notifications/' + b.id + '/read', admin, 'POST');
  await request(server, 400, '/notifications/' + a.id + '/read', admin, 'POST', { user_id: editorUser.id });
  await request(server, 200, '/notifications/' + a.id + '/shown', admin, 'POST');
  assert.equal((await request(server, 200, '/notifications/' + a.id, admin)).json.read_at, null);
  await request(server, 200, '/notifications/' + a.id + '/read', admin, 'POST');
  await request(server, 200, '/notifications/read-all', viewer, 'POST');
  assert.equal((await request(server, 200, '/notifications/' + b.id, editor)).json.read_at, null);
  assert.equal((await request(server, 200, '/notifications/status', admin)).json.unread, 0);
  assert.equal((await request(server, 200, '/notifications/status', editor)).json.unread, 1);
  const replay = await stream(server, editor);
  assert.equal((await replay.item()).id, b.id);
  replay.abort();
  await request(server, 200, '/users/' + editorUser.id, admin, 'PATCH', { version: editorUser.version, active: false });
  await bStream.closed();
  await request(server, 401, '/notifications', editor);

  const target = casePath + '/files?' + new URLSearchParams({ name: fileName, dir: '证据整理' });
  const uploaded = await fetch(server.address + '/api' + target, { method: 'PUT', body: Buffer.from(content),
    headers: { Cookie: admin, 'Content-Type': 'application/octet-stream' } });
  assert.equal(uploaded.status, 200);
  const { attachment } = await uploaded.json();
  await request(server, 201, casePath + '/fees', admin, 'POST',
    { agreed_amount: '100.00', payable_percent: '90', status: 'unpaid', note: '合成律师费' });
  await request(server, 201, casePath + '/expenses', admin, 'POST',
    { kind: 'litigation', name: '', amount: '30.00', status: 'unpaid', note: '' });

  const direct = resources.database(new Database(path.join(live, 'anjian.db')));
  const key = crypto.randomBytes(32);
  fs.writeFileSync(path.join(live, 'secret.key'), key, { flag: 'wx', mode: 0o600 });
  direct.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('agent_api_key_encrypted',?)").run(encryptSecret('synthetic', key));
  key.fill(0);
  assert.ok(fs.statSync(path.join(live, 'anjian.db-wal')).size > 0);
  await request(server, 403, jobs + '/backup', viewer, 'POST', { parent: backups, request_key: crypto.randomUUID() });

  const checkJob = async id => until(async () => (await server.request('/api' + jobs + '/' + id, { cookie: admin })).json,
    row => row?.state && row.state !== 'running', 'transfer job timeout');
  const conflict = { parent: backups, request_key: crypto.randomUUID() };
  const rejected = (await request(server, 202, jobs + '/backup', admin, 'POST', conflict)).json;
  direct.prepare("UPDATE cases SET note='写入发生于快照期间' WHERE id=?").run(row.id);
  if (process.platform === 'win32') {
    await request(server, 409, jobs + '/backup', admin, 'POST', { ...conflict, request_key: crypto.randomUUID() });
    const rejectedResult = await checkJob(rejected.id);
    assert.equal(rejectedResult.state, 'failed');
    assert.equal(rejectedResult.failure, 'source_changed');
    assert(!fs.existsSync(path.join(backups, 'backup-' + rejected.id, 'manifest.json')));
  } else {
    await checkJob(rejected.id);
  }
  const bk = { parent: backups, request_key: crypto.randomUUID() };
  const started = (await request(server, 202, jobs + '/backup', admin, 'POST', bk)).json;
  assert.equal((await request(server, 200, jobs + '/backup', admin, 'POST', bk)).json.id, started.id);
  const completed = await checkJob(started.id);
  assert.equal(completed.state, 'succeeded', JSON.stringify(completed));
  const backup = completed.result_path;
  const manifest = JSON.parse(fs.readFileSync(path.join(backup, 'manifest.json'), 'utf8'));
  assert.equal(manifest.complete, true);
  assert.equal(manifest.objects.attachments, 1);
  assert.equal(manifest.has_key, true);
  assert.equal(manifest.backup_id, started.id);
  assert(manifest.entries.some(entry => entry.path.endsWith(fileName)));
  assert(manifest.directories.some(directory => directory.endsWith(emptyCase)));
  await request(server, 403, jobs, viewer);
  await request(server, 403, jobs + '/inspect', viewer, 'POST', { backup });
  await request(server, 403, jobs + '/restore', viewer, 'POST', {});
  const info = (await request(server, 200, jobs + '/inspect', admin, 'POST', { backup })).json;
  assert.equal(info.backup_id, started.id);

  const bad = path.join(backups, 'missing');
  fs.cpSync(backup, bad, { recursive: true });
  fs.unlinkSync(path.join(bad, 'secret.key'));
  await request(server, 400, jobs + '/inspect', admin, 'POST', { backup: bad });
  const tampered = path.join(backups, 'tampered');
  fs.cpSync(backup, tampered, { recursive: true });
  const relative = manifest.entries.find(entry => entry.path.endsWith(fileName)).path;
  fs.writeFileSync(path.join(tampered, relative), 'tampered', 'utf8');
  await request(server, 400, jobs + '/inspect', admin, 'POST', { backup: tampered });
  const malformed = path.join(backups, 'malformed');
  fs.cpSync(backup, malformed, { recursive: true });
  const alteredManifest = read => fs.writeFileSync(path.join(malformed, 'manifest.json'), JSON.stringify(read));
  alteredManifest({ ...manifest, complete: false });
  await request(server, 400, jobs + '/inspect', admin, 'POST', { backup: malformed });
  alteredManifest({ ...manifest, schema_version: 999 });
  await request(server, 400, jobs + '/inspect', admin, 'POST', { backup: malformed });
  alteredManifest({ ...manifest, entries: [{ ...manifest.entries[0], path: '../anjian.db' }, ...manifest.entries.slice(1)] });
  await request(server, 400, jobs + '/inspect', admin, 'POST', { backup: malformed });
  alteredManifest(manifest);
  fs.unlinkSync(path.join(malformed, 'config.json'));
  await request(server, 400, jobs + '/inspect', admin, 'POST', { backup: malformed });
  const invalidTarget = (await request(server, 202, jobs + '/restore', admin, 'POST', {
    backup, backupId: info.backup_id, parent: live, request_key: crypto.randomUUID(), confirm: true,
  })).json;
  assert.equal((await checkJob(invalidTarget.id)).failure, 'unsafe_path');

  const restored = (await request(server, 202, jobs + '/restore', admin, 'POST', {
    backup, backupId: info.backup_id, parent: restores, request_key: crypto.randomUUID(), confirm: true,
  })).json;
  const restoredJob = await checkJob(restored.id);
  assert.equal(restoredJob.state, 'succeeded', JSON.stringify(restoredJob));
  const restoredRoot = restoredJob.result_path;
  assert.notEqual(restoredRoot, live);
  assert.deepEqual(fs.readdirSync(path.join(restoredRoot,'案件夹',row.folder_path,emptyCase)), []);
  assert.equal(fs.readFileSync(path.join(restoredRoot, relative), 'utf8'), content);
  assert.equal(fs.readFileSync(path.join(live, relative), 'utf8'), content);
  const recovered = resources.database(new Database(path.join(restoredRoot, 'anjian.db'), { readonly: true }));
  assert.equal(recovered.pragma('integrity_check', { simple: true }), 'ok');
  assert.deepEqual(recovered.pragma('foreign_key_check'), []);
  assert.equal(recovered.prepare('SELECT count(*) FROM user_sessions').pluck().get(), 0);
  assert.equal(recovered.prepare("SELECT active FROM users WHERE id=?").pluck().get(editorUser.id), 0);
  assert.ok(recovered.prepare("SELECT 1 FROM audit_log WHERE entity='data-transfer' AND action='restore'").get());
  recovered.close();

  const next = await start(restoredRoot);
  await request(next, 401, '/auth/me', admin);
  const newAdmin = (await request(next, 200, '/login', null, 'POST', loginBody('SyntheticAdmin'))).cookie;
  assert.equal((await request(next, 200, '/auth/me', newAdmin)).json.user.role_key, 'admin');
  await request(next, 200, casePath, newAdmin);
  await request(next, 200, casePath + '/fees', newAdmin);
  assert.equal((await request(next, 200, casePath + '/expenses', newAdmin)).json.items.length, 1);
  assert.equal((await request(next, 200, '/reminder-settings', newAdmin)).json.settings.remind_hearing_eve_time, '19:30');
  assert.ok((await request(next, 200, '/notifications/' + a.id, newAdmin)).json.read_at);
  const route = casePath + '/file?' + new URLSearchParams({ path: attachment.rel_path });
  const file = await fetch(next.address + '/api' + route, { headers: { Cookie: newAdmin } });
  assert.equal(file.status, 200);
  assert.equal(await file.text(), content);
  await request(next, 200, '/logout', newAdmin, 'POST');
  await stop(next);
  aStream.abort();
  direct.close();
  await stop(server);
  console.log(JSON.stringify({ runtime: process.versions.electron || process.version, checks: checks.length, windows: process.platform === 'win32',
    notifications: 'independent session-scoped receive, show, read, backlog, revocation', transfer: 'online WAL snapshot, manifest, tampering rejection, independent restore and real backend reopen' }));
} catch (error) {
  failure = error;
  console.error(error);
  process.exitCode = 1;
} finally {
  await resources.finish(failure);
}
