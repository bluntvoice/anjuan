import '../phase1/r2-loopback-only.js';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { createLanShare, isPrivateLanIp, lanBoundary, listLanAddresses } from '../../src/lib/lan-share.js';
import { startIdentityServer } from '../phase1/http-fixture.js';
import { TestResources, bounded } from '../phase1/test-resources.js';

for (const ip of ['10.0.0.1', '172.16.1.2', '172.31.255.254', '192.168.1.2', '127.9.0.1', '::1', '::ffff:192.168.1.2']) {
  assert(isPrivateLanIp(ip), ip);
}
for (const ip of ['172.15.1.1', '172.32.1.1', '8.8.8.8', '169.254.1.1', '::ffff:8.8.8.8', '10.1.2.999', '10.1', 'fe80::1']) {
  assert(!isPrivateLanIp(ip), ip);
}
const ipv4 = (address, internal = false) => ({ family: 'IPv4', address, internal });
const virtual = ['vEthernet', 'WSL', 'Docker', 'Hyper-V', 'VMware', 'VirtualBox', 'Tailscale', 'Clash', 'Meta',
  'utun0', 'tun1', 'tap0', 'Loopback', 'ZeroTier'];
const adapters = Object.fromEntries(virtual.map((name, i) => [name, [ipv4('10.1.1.' + (i + 1))]]));
const rows = listLanAddresses({ ...adapters, WLAN: [ipv4('192.168.1.28'), ipv4('127.0.0.1'), ipv4('10.1.1.2', true),
  ipv4('169.254.1.1'), ipv4('8.8.8.8'), { family: 'IPv6', address: '::1' }], 以太网: [ipv4('172.19.0.2')] }, 3900);
assert.deepEqual(rows[0], { address: '192.168.1.28', interfaceName: 'WLAN', url: 'http://192.168.1.28:3900',
  virtual: false, recommended: true });
assert.equal(rows[1].interfaceName, '以太网');
assert.deepEqual(rows.slice(2).map(row => row.interfaceName), virtual);
assert(rows.slice(2).every(row => row.virtual) && rows.slice(1).every(row => !row.recommended));
assert(!listLanAddresses(adapters).some(row => row.recommended));
const originalInterfaces = os.networkInterfaces;
try {
  const host = '192.168.1.28:3800';
  const request = { socket: { remoteAddress: '::ffff:192.168.1.3' }, url: '/api/cases',
    headers: { host, origin: 'http://' + host }, headersDistinct: { host: [host] } };
  os.networkInterfaces = () => ({ WLAN: [ipv4('192.168.1.28')] });
  assert(lanBoundary(request, 3800));
  assert(!lanBoundary({ ...request, socket: { remoteAddress: '8.8.8.8' } }, 3800));
  os.networkInterfaces = () => ({ WLAN: [ipv4('192.168.1.29')] });
  assert(!lanBoundary(request, 3800));
  assert.equal(listLanAddresses()[0].url, 'http://192.168.1.29:3800');
} finally { os.networkInterfaces = originalInterfaces; }

const resources = new TestResources(import.meta.url);
async function reserve(host = '127.0.0.1') {
  const server = resources.server(net.createServer(socket => socket.destroy()));
  server.listen(0, host);
  await once(server, 'listening');
  return server;
}
async function freePort() {
  const server = await reserve();
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

function lan(port, route, { headers = {}, cookie, body, method = body ? 'POST' : 'GET' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: route, agent: false, method,
      signal: AbortSignal.timeout(8000), headers: { 'Content-Type': 'application/json',
        ...(cookie ? { Cookie: cookie } : {}), ...headers } }, res => {
      let text = '';
      res.setEncoding('utf8').on('data', chunk => { text += chunk; });
      res.on('error', reject).on('end', () => resolve({ status: res.statusCode,
        cookie: res.headers['set-cookie']?.[0].split(';')[0], text }));
    });
    req.on('error', reject);
    req.end(body && JSON.stringify(body));
  });
}

async function run() {
  const service = await startIdentityServer();
  resources.directory(service.root);
  resources.cleanup('desktop backend', () => service.stop(), 20);
  const file = path.join(service.root, 'lan-share-config.json');
  const get = '/api/lan-share/state', put = '/api/lan-share/config';
  const credentials = username => ({ username, password: randomBytes(12).toString('base64') });
  const admin = credentials('LanAdmin');
  const post = (route, body, options) => service.request(route, { method: 'POST', body, ...options });
  assert.equal((await post('/api/bootstrap/initialize', admin, { headers: { 'X-Anjuan-Bootstrap': service.key } })).status, 201);
  const { cookie } = await post('/api/login', admin);
  assert(cookie);
  const state = async () => (await service.request(get, { cookie })).json;
  const save = (body, headers) => service.request(put, { method: 'PUT', cookie, body, headers });
  for (const [route, method] of [[get, 'GET'], [put, 'PUT']]) {
    const anon = await service.request(route, { method });
    assert.equal(anon.status, 401);
    assert.equal(anon.headers.get('cache-control'), 'no-store');
  }
  const initial = await state();
  assert(initial.supported && !initial.enabled && !initial.running && initial.mode === 'desktop');
  assert.equal(initial.port, 3800);
  for (const body of [{}, { enabled: 1 }, { enabled: true, host: 'localhost' },
    ...[80, 70000, 1023, 1234.5, null, '3800'].map(port => ({ enabled: true, port }))]) {
    assert.equal((await save(body)).status, 400);
  }
  assert(!fs.existsSync(file));
  const dirty = async () => (await service.request('/api/sync/state', { cookie })).json.desktop.local_dirty;
  assert.equal(await dirty(), false);
  const port = await freePort();
  const opened = await save({ enabled: true, port });
  assert.equal(opened.status, 200, opened.text);
  assert(opened.json.running && opened.json.enabled && opened.json.actual_port === port);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { enabled: true, port });
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal((await save({ enabled: false }, { 'If-Match': '"lan-0-3800"' })).status, 409);
  assert.equal(await dirty(), false);
  const origin = 'http://127.0.0.1:' + port;
  assert.equal((await lan(port, '/healthz')).status, 200);
  for (const row of opened.json.addresses) {
    const headers = { Host: new URL(row.url).host, Origin: row.url };
    assert.equal((await lan(port, '/api/cases', { headers, cookie })).status, 200);
    assert.equal((await service.request('/api/cases', { headers: { Origin: row.url }, cookie })).status, 403);
  }
  assert.equal((await lan(port, '/profile.html')).status, 302);
  assert.equal((await lan(port, '/api/cases')).status, 401);
  for (const headers of [{ Host: 'localhost:' + port }, { Host: '127.0.0.1:80' }, { Host: 'evil.example:' + port },
    { Origin: 'https://example.org' }, { Origin: 'null' }, { Origin: '' }, { 'Sec-Fetch-Site': 'cross-site' }]) {
    assert.equal((await lan(port, '/healthz', { headers })).status, 403);
  }
  for (const route of ['/internal/status', '/api/bootstrap/status', '/API/Bootstrap/initialize', '/internal']) {
    assert.equal((await lan(port, route, { cookie })).status, 403);
  }
  const closed = await lan(port, put, { cookie, method: 'PUT', body: { enabled: false } });
  assert.equal(closed.status, 200, closed.text);
  assert(!JSON.parse(closed.text).running);
  await assert.rejects(lan(port, '/healthz'), { code: 'ECONNREFUSED' });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { enabled: false, port });
  const overlap = await save({ enabled: true, port: Number(new URL(service.address).port) });
  assert.equal(overlap.status, 409);
  assert.match(overlap.json.error, /主服务占用/);
  const occupied = await reserve('0.0.0.0');
  const busyPort = occupied.address().port;
  const failed = await save({ enabled: true, port: busyPort });
  assert.equal(failed.status, 409, failed.text);
  assert(!failed.json.running && failed.json.enabled);
  assert.match(failed.json.error, /已被占用/);
  assert.equal((await service.request('/healthz')).status, 200);
  assert.equal(await dirty(), false);

  // Same saved file, isolated controller: preview, hosted server and test never auto-bind.
  for (const options of [{ preview: true }, { mode: 'remote-server' }, { test: true }, {}]) {
    const control = createLanShare({ mode: 'standalone-lan', file, ...options });
    await control.start(3456);
    try {
      const snapshot = control.state();
      assert(!snapshot.running);
      if (options.preview || options.mode) {
        assert(!snapshot.supported && snapshot.disabled_reason);
        if (options.mode) assert.equal(snapshot.actual_port, 3456);
        await assert.rejects(control.apply({ enabled: true }), { status: 403 });
      } else if (options.test) assert.equal(snapshot.error, '');
      else assert.match(snapshot.error, /已被占用/);
    } finally { await control.shutdown(); }
  }
  assert.equal((await save({ enabled: true, port })).status, 200);
  assert.equal(await dirty(), false);
  const syncFile = path.join(service.root, 'sync-config.json');
  assert(!fs.existsSync(syncFile));
  for (const role_key of ['editor', 'viewer']) {
    const user = credentials('Lan' + role_key);
    assert.equal((await post('/api/users', { ...user, role_key }, { cookie })).status, 201);
    const login = await lan(port, '/api/login', { body: user, headers: { Origin: origin } });
    assert.equal(login.status, 200);
    const auth = { cookie: login.cookie };
    assert.equal((await lan(port, '/api/cases', auth)).status, 200);
    for (const page of ['/profile.html', '/about.html']) assert.equal((await lan(port, page, auth)).status, 200);
    for (const response of [await lan(port, get, auth), await lan(port, put, { ...auth, method: 'PUT', body: { enabled: false } })]) {
      assert.equal(response.status, 403);
      assert.equal(JSON.parse(response.text).code, 'lan_share_admin_required');
    }
    if (role_key === 'viewer') assert.equal((await lan(port, '/api/cases', { ...auth, body: { name: '合成案件' } })).status, 403);
  }
  const before = fs.readFileSync(syncFile, 'utf8');
  const nextPort = await freePort();
  assert.equal((await save({ enabled: true, port: nextPort })).status, 200);
  await assert.rejects(lan(port, '/healthz'), { code: 'ECONNREFUSED' });
  assert.equal((await lan(nextPort, '/healthz')).status, 200);
  assert.equal(fs.readFileSync(syncFile, 'utf8'), before);
  const db = resources.database(new Database(service.database, { readonly: true }));
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit_log WHERE action='update' AND entity='lan-share' AND actor_user_id IS NOT NULL").get().n, 6);
  const exited = once(service.child, 'exit');
  service.child.send({ type: 'anjuan:shutdown' });
  assert.equal((await bounded(exited, 'graceful shutdown', 10000))[0], 0);
  await assert.rejects(lan(nextPort, '/healthz'), { code: 'ECONNREFUSED' });
  const restarted = createLanShare({ mode: 'standalone-lan', file, app: (_req, res) => res.end('ok') });
  try {
    await restarted.start(3456);
    assert(restarted.state().running);
    assert.equal((await lan(nextPort, '/healthz')).text, 'ok');
  } finally { await restarted.shutdown(); }
}

let failure;
try { await run(); }
catch (error) { failure = error; throw error; }
finally { await resources.finish(failure); }
console.log('LAN sharing: interface filtering, roles, boundaries, audit, sync isolation, restart and shutdown passed');
