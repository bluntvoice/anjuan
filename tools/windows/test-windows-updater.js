import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { execFileSync } from 'node:child_process';
import updater from '../../electron/windows-updater.cjs';
import prepare from '../phase5/prepare-release.cjs';

const { compareVersions, validateRelease, parseChecksum, trustedUrl, createWindowsUpdater } = updater;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anjuan-update-test-'));
const version = '1.10.0';
const repo = 'https://github.com/bluntvoice/anjuan/releases';
const latest = 'https://api.github.com/repos/bluntvoice/anjuan/releases/latest';
const name = 'anjuan-' + version + '-x64-setup.exe';
const data = Buffer.from('synthetic payload');
const hash = createHash('sha256').update(data).digest('hex');
const sidecar = hash + ' *' + name + '\n';
const asset = (name, size) => ({ name, size, state: 'uploaded', browser_download_url: repo + '/download/v' + version + '/' + name });
const base = { tag_name: 'v' + version, html_url: repo + '/tag/v' + version, draft: false, prerelease: false,
  body: '## 更新', published_at: '2026-12-30T01:02:03Z',
  assets: [{ ...asset(name, data.length), digest: 'sha256:' + hash }, asset(name + '.sha256', sidecar.length)] };
const cache = path.join(root, 'anjuan-update');
const folder = path.join(cache, 'v' + version);
const file = path.join(folder, name);
const partial = file + '.part';
const seen = new Set();

function response(chunks, headers = {}, statusCode = 200) {
  return Object.assign(Readable.from(chunks), { statusCode, headers });
}

function fixture(options = {}) {
  const requests = [], states = [], opened = [], launches = [];
  let quits = 0, unrefs = 0;
  const instance = createWindowsUpdater({
    currentVersion: '1.9.0', platform: 'win32', isPackaged: true, tempRoot: root, verifyLaunchWaitMs: 5,
    async requestImpl(url, { headers, signal }) {
      requests.push(url);
      assert.equal(headers['User-Agent'], 'AnJuan-Updater/1.9.0');
      assert(!signal.aborted);
      if (url === latest) {
        assert.equal(headers.Accept, 'application/vnd.github+json');
        assert.equal(headers['X-GitHub-Api-Version'], '2022-11-28');
        return response([JSON.stringify(base)]);
      }
      if (url === base.assets[1].browser_download_url) return response([sidecar]);
      assert.equal(url, base.assets[0].browser_download_url);
      return response([data.subarray(0, 4), data.subarray(4)], { 'content-length': String(data.length) });
    },
    isBackendBusy: async () => false,
    emitState(state) { states.push(state); seen.add(state.status); },
    openExternal(url) { opened.push(url); },
    spawnImpl(...args) {
      launches.push(args);
      const child = new EventEmitter();
      child.unref = () => { unrefs++; };
      queueMicrotask(() => child.emit('spawn'));
      return child;
    },
    quitApp() { assert.equal(unrefs, 1); quits++; },
    ...options,
  });
  seen.add(instance.getState().status);
  assert.equal(requests.length, 0);
  return { ...instance, states, requests, launches, opened, quits: () => quits };
}

async function check(instance, expected = 'available') {
  const state = await instance.check();
  assert.equal(state.status, expected, state.error);
}
async function ready(instance) {
  await check(instance);
  const state = await instance.download();
  assert.equal(state.status, 'ready_to_install', state.error);
  assert.deepEqual(fs.readFileSync(file), data);
  assert(!fs.existsSync(partial));
}

function metadata() {
  assert.equal(compareVersions('1.10.0', '1.9.9'), 1);
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
  assert.equal(compareVersions('2.0.0-rc.2', '2.0.0'), -1);
  assert.equal(compareVersions('2.0.0-beta.11', '2.0.0-beta.2'), 1);
  assert.equal(compareVersions('1.0.9007199254740993', '1.0.9007199254740992'), 1);
  for (const invalid of ['1.0', '01.0.0', '1.2.3-alpha', 'v1.2.3', '1.2.3+meta']) {
    assert.throws(() => compareVersions(invalid, version));
  }
  assert.equal(validateRelease(base).version, version);
  for (const changes of [{ draft: true }, { prerelease: true }, { tag_name: '1.10.0' },
    { tag_name: 'v1.10.0-beta.1' }, { assets: [] }, { assets: [...base.assets, base.assets[1]] },
    { assets: [...base.assets, base.assets[0]] }]) assert.throws(() => validateRelease({ ...base, ...changes }));
  for (const replace of [url => url + '?x', url => url + '#', url => url.replace('github.com', 'github.com:443'),
    url => url.replace('https://', 'https://x@'), url => url.replace('bluntvoice', 'other'), url => url.replace('https:', 'http:')]) {
    assert.throws(() => validateRelease({ ...base, html_url: replace(base.html_url) }));
    for (const i of [0, 1]) {
      const broken = structuredClone(base);
      broken.assets[i].browser_download_url = replace(broken.assets[i].browser_download_url);
      assert.throws(() => validateRelease(broken));
    }
  }
  for (const i of [0, 1]) {
    for (const changes of [{ size: i ? 65537 : 1024 ** 3 + 1 }, { size: 0 }, { size: 1.2 }, { name: name + '.bak' },
      { state: 'open' }, ...(!i ? [{ digest: null }, { digest: 'sha512:' + hash }] : [])]) {
      const broken = structuredClone(base);
      Object.assign(broken.assets[i], changes);
      assert.throws(() => validateRelease(broken));
    }
  }
  assert.equal(parseChecksum(hash.toUpperCase() + '  ' + name + '\r\n', name), hash);
  assert.equal(parseChecksum(sidecar, name), hash);
  for (const bad of [sidecar + sidecar, hash, hash + ' ' + name, sidecar.replace(name, '../' + name), sidecar.slice(1)]) {
    assert.throws(() => parseChecksum(bad, name));
  }
  for (const url of ['http://github.com/a', 'https://github.com.invalid/', 'https://x@github.com/',
    'https://api.github.com:444/', 'file:///x', 'https://raw.githubusercontent.com/']) assert.throws(() => trustedUrl(url));
}

async function checks() {
  for (const opts of [{ platform: 'darwin' }, { isPackaged: false }, { disabledReason: 'preview' }]) {
    const instance = fixture(opts);
    assert(!instance.getState().supported);
    await assert.rejects(instance.check());
    assert.equal(instance.requests.length, 0);
  }
  for (const currentVersion of [version, '2.0.0']) {
    const instance = fixture({ currentVersion, requestImpl: async () => response([JSON.stringify(base)]) });
    await check(instance, 'latest');
    await assert.rejects(instance.download());
    await assert.rejects(instance.openReleasePage());
  }
  for (const count of [5, 6]) {
    let hits = 0;
    const instance = fixture({ requestImpl: async url => {
      if (hits > 0) assert.match(url, /^https:\/\/(objects|release-assets)\.githubusercontent\.com\//);
      if (hits === count) return response([JSON.stringify(base)]);
      const location = 'https://' + (hits % 2 ? 'objects' : 'release-assets') + '.githubusercontent.com/item';
      return response([], { location }, [301, 302, 303, 307, 308][hits++ % 5]);
    } });
    await check(instance, count === 5 ? 'available' : 'check_failed');
    assert.equal(hits, count);
  }
  let hits = 0;
  const blocked = fixture({ requestImpl: async () => {
    hits++;
    return response([], { location: 'https://invalid.example/' }, 302);
  } });
  await check(blocked, 'check_failed');
  assert.equal(hits, 1);
  const instance = fixture();
  await assert.rejects(instance.openReleasePage());
  const pending = instance.check();
  await assert.rejects(instance.check(), /正在进行/);
  await assert.rejects(instance.download(), /正在进行/);
  await pending;
  const snapshot = instance.getState();
  snapshot.releaseUrl = 'https://example.org';
  await instance.openReleasePage();
  assert.deepEqual(instance.opened, [base.html_url]);
  assert.deepEqual(instance.requests, [latest]);
}

async function downloads() {
  function withPayload(make, sum = sidecar) {
    return fixture({ requestImpl: async (url, options) => {
      if (url === latest) return response([JSON.stringify(base)]);
      if (url.endsWith('.sha256')) return response([sum]);
      return make(options);
    } });
  }
  const unknown = withPayload(() => response([data]));
  await ready(unknown);
  assert(unknown.states.some(s => s.receivedBytes === data.length && s.totalBytes === null && s.percent === null));
  const badDigest = withPayload(() => assert.fail('digest must stop download'), '0'.repeat(64) + ' *' + name + '\n');
  const badSidecarSize = withPayload(() => assert.fail('bad checksum size'), sidecar + '\n');
  const badHeader = withPayload(() => response([data], { 'content-length': '999' }));
  for (const instance of [badDigest, badSidecarSize, badHeader, ...[data.subarray(1), Buffer.alloc(data.length), Buffer.alloc(data.length + 1)]
    .map(chunk => withPayload(() => response([chunk])))]) {
    await check(instance);
    assert.equal((await instance.download()).status, 'verify_failed');
    assert(!fs.existsSync(partial));
    await assert.rejects(instance.install());
  }
  const broken = withPayload(() => response((async function* () { yield data; throw new Error('interrupted'); })()));
  await check(broken);
  assert.equal((await broken.download()).status, 'download_failed');
  assert(!fs.existsSync(partial));

  let started;
  const writing = new Promise(resolve => { started = resolve; });
  const instance = withPayload(({ signal }) => {
    const stream = new Readable({ read() {} });
    stream.push(data.subarray(0, 4));
    signal.addEventListener('abort', () => stream.destroy(new Error('cancel')));
    setImmediate(started);
    return Object.assign(stream, { statusCode: 200, headers: {} });
  });
  await check(instance);
  const pending = instance.download();
  await writing;
  assert(fs.existsSync(partial));
  await assert.rejects(instance.install(), /正在进行/);
  await assert.rejects(instance.check(), /正在进行/);
  instance.cancel();
  assert.equal((await pending).status, 'available');
  assert(!fs.existsSync(partial));
}

async function installs() {
  let busy = true;
  const instance = fixture({ isBackendBusy: async () => busy });
  await ready(instance);
  assert(instance.states.some(s => s.status === 'downloading' && s.receivedBytes === 4 &&
    s.totalBytes === data.length && s.percent === Math.floor(400 / data.length)));
  assert.equal((await instance.install()).status, 'ready_to_install');
  assert.equal(instance.states.at(-2).status, 'ready_to_install');
  assert.match(instance.getState().error, /同步/);
  assert(fs.existsSync(file));
  assert.equal(instance.launches.length + instance.quits(), 0);
  busy = false;
  const launch = instance.install();
  await assert.rejects(instance.install(), /正在进行/);
  assert.equal((await launch).status, 'installing');
  assert.deepEqual(instance.launches, [[file, [], { detached: true, stdio: 'ignore', windowsHide: false }]]);
  assert.equal(instance.quits(), 1);

  for (const content of [Buffer.alloc(data.length), data.subarray(1)]) {
    const changed = fixture();
    await ready(changed);
    fs.writeFileSync(file, content);
    assert.equal((await changed.install()).status, 'verify_failed');
    await assert.rejects(changed.install());
    assert.equal(changed.launches.length + changed.quits(), 0);
  }
  const offline = fixture({ isBackendBusy: async () => { throw new Error('timeout'); } });
  await ready(offline);
  assert.equal((await offline.install()).status, 'ready_to_install');
  assert.equal(offline.launches.length + offline.quits(), 0);
  for (const reason of ['error', 'exit', 'throw']) {
    const failed = fixture({ spawnImpl() {
      if (reason === 'throw') throw new Error('spawn failed');
      const child = new EventEmitter();
      queueMicrotask(() => {
        if (reason === 'exit') child.emit('spawn');
        child.emit(reason, new Error('launch failed'));
      });
      return child;
    } });
    await ready(failed);
    assert.equal((await failed.install()).status, 'install_failed');
    assert.equal(failed.quits(), 0);
    assert(fs.existsSync(file));
  }
}

async function paths() {
  const old = path.join(cache, 'v1.0.0');
  const foreign = path.join(root, 'unrelated');
  fs.mkdirSync(foreign);
  fs.mkdirSync(old);
  const leftover = path.join(old, 'anjuan-1.0.0-x64-setup.exe.part');
  fs.writeFileSync(leftover, 'old');
  fs.writeFileSync(path.join(old, 'keep'), 'private');
  const redirected = path.join(cache, 'v1.0.1');
  fs.symlinkSync(foreign, redirected, 'junction');
  const outside = path.join(foreign, 'anjuan-1.0.1-x64-setup.exe');
  fs.writeFileSync(outside, 'private');
  const instance = fixture();
  await ready(instance);
  assert(!fs.existsSync(leftover));
  assert.equal(fs.readFileSync(path.join(old, 'keep'), 'utf8'), 'private');
  assert.equal(fs.readFileSync(outside, 'utf8'), 'private');
  fs.renameSync(folder, path.join(root, 'original'));
  fs.symlinkSync(foreign, folder, 'junction');
  fs.writeFileSync(path.join(foreign, name), data);
  assert.equal((await instance.install()).status, 'verify_failed');
  assert.equal(instance.launches.length + instance.quits(), 0);
  assert.equal((await instance.download()).status, 'download_failed');
  assert.deepEqual(fs.readFileSync(path.join(foreign, name)), data);
}

function versions() {
  const dir = path.join(root, 'versions');
  fs.mkdirSync(dir);
  const script = path.resolve(import.meta.dirname, '../phase5/prepare-release.cjs');
  const run = (...args) => execFileSync(process.execPath, [script, ...args],
    { cwd: dir, encoding: 'utf8', windowsHide: true }).trim();
  const pkg = { version: '1.1.0', dependencies: { test: '1.1.0' } };
  const lock = { version: pkg.version, packages: { '': pkg, other: { version: '1.1.0' } } };
  const save = (file, content) => fs.writeFileSync(path.join(dir, file), content, 'utf8');
  save('package.json', JSON.stringify(pkg));
  save('package-lock.json', JSON.stringify(lock));
  save('CHANGELOG.md', '# 案卷更新日志\r\n\r\n## v1.1.0（2026-12-28）\r\n旧版\r\n');
  save('notes.md', '- 新版\r\n- 第二项');
  fs.mkdirSync(path.join(dir, 'docs'));
  save('docs/WINDOWS-RELEASING.md', 'anjuan-1.1.0-src.zip');
  assert.equal(run('--check-version'), pkg.version);
  assert.equal(run('--validate-target', '1.2.0-beta.1', '--channel', 'prerelease'), '1.2.0-beta.1');
  for (const [target, channel] of [['1.1.0', 'stable'], ['1.0.0', 'stable'], ['1.2.0-rc.1', 'stable'],
    ['1.2.0-alpha.01', 'prerelease'], ['1.2.0', 'prerelease'], ['2.0.0', 'unknown']]) {
    assert.throws(() => prepare.validateTarget(target, channel, pkg.version));
  }
  const next = '1.2.0';
  assert.equal(run('--set-version', next), next);
  assert.equal(prepare.checkVersion(dir), next);
  const read = file => fs.readFileSync(path.join(dir, file), 'utf8');
  assert.equal(JSON.parse(read('package-lock.json')).packages.other.version, '1.1.0');
  assert.deepEqual(JSON.parse(read('package.json')).dependencies, pkg.dependencies);
  assert.equal(read('docs/WINDOWS-RELEASING.md'), 'anjuan-1.2.0-src.zip');
  run('--prepend-changelog', '--version', next, '--notes-file', 'notes.md', '--date', '2026-12-30');
  const changelog = read('CHANGELOG.md');
  assert.match(changelog, /^# 案卷更新日志\n\n## v1\.2\.0（2026-12-30）\n\n- 新版\n- 第二项\n\n## v1\.1\.0/);
  assert.throws(() => prepare.prependChangelog(next, '重复', '2026-12-30', dir));
  assert.throws(() => prepare.prependChangelog('1.3.0', '无效', '2026-02-30', dir));
  assert.throws(() => prepare.prependChangelog('1.3.0', ' ', '2026-12-30', dir));
  assert.equal(read('CHANGELOG.md'), changelog);
  save('package-lock.json', JSON.stringify(lock));
  assert.throws(() => prepare.checkVersion(dir));
}

try {
  metadata();
  await checks();
  await downloads();
  await installs();
  await paths();
  versions();
  assert.deepEqual(seen, new Set(['idle', 'checking', 'latest', 'available', 'downloading', 'verifying',
    'ready_to_install', 'installing', 'check_failed', 'download_failed', 'verify_failed', 'install_failed']));
  console.log('Windows updater: 12 states, offline downloads, installation and release preparation passed');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
