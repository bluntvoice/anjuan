import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { fork } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import backend from '../../electron/backend-env.js';
import { TestResources, bounded } from '../phase1/test-resources.js';

const { buildBackendEnv, waitForBackend } = backend;
const resources = new TestResources(import.meta.url);
let primaryError;
try {
  for (const [message, expected] of [
    [{ type: 'anjuan:bootstrap-ready', ok: true }, /可信初始化/],
    [{ type: 'anjuan:listening', address: '0.0.0.0', port: 5000 }, /回环/],
    [{ type: 'anjuan:listening', address: '127.0.0.1', port: 0 }, /回环/],
  ]) {
    const child = new EventEmitter();
    child.send = () => assert.fail('Invalid IPC must not receive a bootstrap capability');
    const started = waitForBackend(child, {}, 500);
    child.emit('message', message);
    await assert.rejects(started, expected);
    assert.equal(child.listenerCount('message'), 0);
  }
  await assert.rejects(waitForBackend(new EventEmitter(), {}, 20), /启动超时/);
  const root = resources.directory(fs.mkdtempSync(path.join(os.tmpdir(), 'anjuan-win-start-')));
  const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(ANJIAN_|LEGALRAG_|DEEPSEEK_|NODE_OPTIONS$|DB_PATH$|HOST$|PORT$)/i.test(key)));
  const appRoot = path.resolve(import.meta.dirname, '../..');
  async function start(name) {
    const dataDir = path.join(root, name);
    fs.mkdirSync(dataDir);
    const env = buildBackendEnv({ baseEnv, config: { dataDir }, port: 0 });
    const child = fork(path.join(appRoot, 'server.js'), [], { env, cwd: root, execArgv: [], windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    const finished = once(child, 'exit');
    child.stdout.resume();
    child.stderr.pipe(process.stderr, { end: false });
    resources.cleanup('owned backend ' + name, async () => {
      if (child.exitCode === null && child.signalCode === null) {
        if (child.connected) child.send({ type: 'anjuan:shutdown' });
        try { await bounded(finished, 'IPC cleanup', 12000); }
        catch (error) { child.kill(); await bounded(finished, 'owned process cleanup', 3000); throw error; }
      }
    }, 20);
    const port = await waitForBackend(child, { key: randomBytes(32).toString('hex'), legacy: null });
    return { child, finished, port, dataDir, base: 'http://127.0.0.1:' + port };
  }
  const first = await start('一号 合成');
  const second = await start('二号 合成');
  assert.notEqual(first.port, second.port);
  for (const server of [first, second]) {
    assert.equal((await fetch(server.base + '/healthz')).status, 200);
    assert.equal((await fetch(server.base + '/api/auth/me')).status, 401);
  }
  first.child.send({ type: 'anjuan:shutdown' });
  second.child.disconnect();
  for (const server of [first, second]) {
    assert.deepEqual(await bounded(server.finished, 'backend exit', 12000), [0, null]);
    await assert.rejects(fetch(server.base + '/healthz', { signal: AbortSignal.timeout(2000) }),
      error => error.cause?.code === 'ECONNREFUSED');
    const db = new Database(path.join(server.dataDir, 'anjian.db'), { readonly: true });
    try {
      assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
      assert.deepEqual(db.pragma('foreign_key_check'), []);
    } finally {
      db.close();
    }
  }
  console.log(JSON.stringify({ runtime: process.versions.electron || process.version, windows: process.platform === 'win32',
    twoConcurrentListeners: true, ipcAndDisconnectExit: [0, 0], released: true, sqlite: 'ok' }));
} catch (error) {
  primaryError = error;
  console.error(error);
  process.exitCode = 1;
} finally {
  await resources.finish(primaryError);
}
