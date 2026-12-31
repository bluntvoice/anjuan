import '../phase1/r2-loopback-only.js';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import express from 'express';
import pkg from '../../package.json' with { type: 'json' };
import windows from '../../build/windows.json' with { type: 'json' };
import { checkServerUpdate } from '../../src/lib/server-update-check.js';

for (const files of [pkg.build.files, windows.files]) assert(files.includes('CHANGELOG.md'));
const release = version => ({
  tag_name: 'v' + version, html_url: 'https://github.com/bluntvoice/anjuan/releases/tag/v' + version,
  draft: false, prerelease: false, published_at: '2026-12-31T00:00:00Z', body: '**更新** <img src=x>',
});
const response = (body, statusCode = 200, headers = {}) =>
  Object.assign(Readable.from([body]), { statusCode, headers });
const json = data => response(JSON.stringify(data));
const redirect = location => response('', 302, { location });
const newer = release('9007199254740993.0.0');
const check = (currentVersion, version) => checkServerUpdate({ currentVersion, requestImpl: async () => json(release(version)) });
for (const [current, version, status] of [
  ['1.9.9', '1.10.0', 'available'], ['1.0.0-rc.3', '1.0.0', 'available'],
  ['1.0.9007199254740992', '1.0.9007199254740993', 'available'],
  ['2.0.0', '2.0.0', 'latest'], ['2.0.0-alpha.1', '1.9.9', 'latest'],
]) assert.equal((await check(current, version)).status, status);
await assert.rejects(check('1.0.0', '01.2.3'));
await assert.rejects(check('1.0.0', '1.2.3-rc.1'));

process.env.DB_PATH = ':memory:';
delete process.env.ANJIAN_UNSAFE_NO_AUTH;
const { db } = await import('../../src/db.js');
const { identity } = await import('../../src/lib/identity.js');
const { apiAuth } = await import('../../src/middleware/auth.js');
const { default: router } = await import('../../src/routes/phase2.js');
const { createSyncWriteTracker } = await import('../../src/routes/sync.js');
const app = express();
let mutations = 0;
app.use('/api', createSyncWriteTracker({ markLocalMutation() { mutations++; } }), apiAuth, router);
const requests = [];
let reply = () => json(newer);
app.locals.updateCheckRequest = async (url, options) => {
  requests.push({ url, options });
  return reply();
};
const server = app.listen(0, '127.0.0.1');
try {
  await once(server, 'listening');
  const password = randomBytes(12).toString('base64');
  const admin = identity.bootstrap({ username: 'admin', password });
  const cookies = {};
  for (const role of ['admin', 'editor', 'viewer']) {
    if (role !== 'admin') identity.createUser(admin.id, { username: role, password, role_key: role });
    cookies[role] = 'anjian_sess=' + identity.login(role, password).token;
  }
  async function call(role, method, status, route = method === 'GET' ? 'changelog' : 'update-check') {
    const result = await fetch('http://127.0.0.1:' + server.address().port + '/api/app/' + route, {
      method, headers: role ? { Cookie: cookies[role] } : {}, signal: AbortSignal.timeout(5000),
    });
    const data = await result.json();
    assert.equal(result.status, status, JSON.stringify(data));
    if (role && method === 'POST') assert.equal(result.headers.get('cache-control'), 'no-store');
    return data;
  }
  await call(null, 'GET', 401);
  await call(null, 'POST', 401);
  for (const role of Object.keys(cookies)) {
    const local = await call(role, 'GET', 200);
    assert.equal(local.version, pkg.version);
    assert(local.notes.length > 0 && typeof local.date === 'string');
    if (role !== 'admin') assert.equal((await call(role, 'POST', 403)).code, 'update_check_admin_required');
  }
  assert.equal(requests.length, 0);
  const available = await call('admin', 'POST', 200);
  assert.deepEqual(available, { currentVersion: pkg.version, status: 'available', latestVersion: newer.tag_name.slice(1),
    publishedAt: newer.published_at, releaseUrl: newer.html_url, notes: newer.body });
  assert.equal(requests.length, 1);
  const { url, options } = requests[0];
  assert.equal(url, 'https://api.github.com/repos/bluntvoice/anjuan/releases/latest');
  assert.equal(options.method, 'GET');
  assert(options.signal instanceof AbortSignal);
  assert.deepEqual(Object.keys(options.headers).sort(), ['Accept', 'User-Agent']);
  let hops = 0;
  reply = () => ++hops <= 5 ? redirect(url) : json(release('0.0.0'));
  assert.deepEqual(await call('admin', 'POST', 200, 'UPDATE-CHECK/'), {
    currentVersion: pkg.version, status: 'latest', latestVersion: '', publishedAt: '', releaseUrl: '', notes: '',
  });
  assert.equal(hops, 6);
  async function rejected(mock, count = 1) {
    reply = mock;
    const before = requests.length;
    const result = await call('admin', 'POST', 502);
    assert.equal(requests.length - before, count);
    assert.equal(result.code, 'update_check_failed');
    assert.match(result.error, /GitHub/);
    assert.doesNotMatch(JSON.stringify(result), /private|stack|Error:|https:/);
  }
  for (const invalid of [{ draft: true }, { prerelease: true }, { tag_name: 'v2.0.0-beta.1' },
    { html_url: newer.html_url + '?other' }, { html_url: 'https://example.org/private' }]) {
    await rejected(() => json({ ...newer, ...invalid }));
  }
  for (const location of ['https://github.com/', 'http://api.github.com/', 'https://api.github.com:8443/',
    'https://user@api.github.com/', '//api.github.com.example.org/']) await rejected(() => redirect(location));
  await rejected(() => redirect(url), 6);
  await rejected(() => response('private', 503));
  await rejected(() => response('{'));
  await rejected(() => response(JSON.stringify(newer) + ' '.repeat(2 * 1024 * 1024)));
  await rejected(() => { throw new Error('private network details'); });
  await rejected(() => { throw new DOMException('private timeout', 'TimeoutError'); });
  assert.equal(mutations, 0);
  assert((await call('viewer', 'GET', 200)).notes);
  console.log('Offline changelog, role checks, read-only GitHub release checks and packaging passed');
} finally {
  server.close();
  server.closeAllConnections();
  db.close();
}
