'use strict';

const https = require('node:https');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { URL } = require('node:url');

const LATEST = 'https://api.github.com/repos/bluntvoice/anjuan/releases/latest';
const RELEASES = 'https://github.com/bluntvoice/anjuan/releases';
const HOSTS = new Set(['api.github.com', 'github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com']);
const MAX_INSTALLER = 1024 ** 3;
const MAX_CHECKSUM = 64 * 1024;
const TAG = /^v(\d+)\.(\d+)\.(\d+)$/;
const progressReset = { receivedBytes: 0, totalBytes: null, percent: null };

class VerificationError extends Error {}

function parseVersion(value) {
  const match = typeof value === 'string' && /^(\d+)\.(\d+)\.(\d+)(?:-(alpha|beta|rc)\.(\d+))?$/.exec(value);
  if (!match || [match[1], match[2], match[3], match[5]].some(n => /^0\d/.test(n))) {
    throw new Error('版本号格式不正确');
  }
  return [BigInt(match[1]), BigInt(match[2]), BigInt(match[3]),
    ['alpha', 'beta', 'rc', undefined].indexOf(match[4]), BigInt(match[5] || 0)];
}

function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1;
  }
  return 0;
}

function validateRelease(data) {
  if (!data || data.draft === true || data.prerelease === true ||
      typeof data.tag_name !== 'string' || !TAG.test(data.tag_name)) throw new Error('仅支持正式发布版本');
  const version = data.tag_name.slice(1);
  parseVersion(version);
  const releaseUrl = RELEASES + '/tag/v' + version;
  if (data.html_url !== releaseUrl || !Array.isArray(data.assets)) throw new Error('发布页或资产列表无效');
  function asset(name, max) {
    const matches = data.assets.filter(item => item?.name === name);
    const item = matches[0];
    const url = RELEASES + '/download/v' + version + '/' + name;
    if (matches.length !== 1 || item.state !== 'uploaded' || item.browser_download_url !== url ||
        !Number.isSafeInteger(item.size) || item.size <= 0 || item.size > max) {
      throw new Error('发布文件缺失、重复或无效：' + name);
    }
    return { name, size: item.size, url, digest: item.digest };
  }
  const installer = asset('anjuan-' + version + '-x64-setup.exe', MAX_INSTALLER);
  const checksum = asset(installer.name + '.sha256', MAX_CHECKSUM);
  if (installer.digest !== undefined && (typeof installer.digest !== 'string' ||
      !/^sha256:[0-9a-fA-F]{64}$/.test(installer.digest))) throw new Error('安装包 digest 格式错误');
  return { version, releaseUrl, installer, checksum,
    notes: typeof data.body === 'string' ? data.body : '',
    publishedAt: typeof data.published_at === 'string' ? data.published_at : '' };
}

function parseChecksum(text, name) {
  const lines = text.split(/\r?\n/).filter(line => line.trim());
  const match = lines.length === 1 && /^([a-fA-F0-9]{64}) [ *](.+)$/.exec(lines[0]);
  if (!match || match[2] !== name) throw new VerificationError('SHA-256 校验文件内容不正确');
  return match[1].toLowerCase();
}

function trustedUrl(value, base) {
  const url = new URL(value, base);
  if (url.protocol !== 'https:' || url.username || url.password || !HOSTS.has(url.host)) {
    throw new Error('拒绝非官方更新地址');
  }
  return url.href;
}

function request(url, options) {
  return new Promise((resolve, reject) => {
    https.request(url, options, resolve).once('error', reject).end();
  });
}

async function getResponse(requestImpl, url, options) {
  for (let hops = 0; ; ++hops) {
    options.signal.throwIfAborted();
    const response = await requestImpl(trustedUrl(url), options);
    if (response.statusCode === 200) return response;
    response.destroy();
    if (![301, 302, 303, 307, 308].includes(response.statusCode) || !response.headers.location) {
      throw new Error('GitHub 请求失败，HTTP ' + response.statusCode);
    }
    if (hops >= 5) throw new Error('重定向次数超过限制');
    url = trustedUrl(response.headers.location, url);
  }
}

async function readText(response, limit, signal) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response) {
    signal.throwIfAborted();
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > limit) throw new Error('响应超过大小限制');
    chunks.push(bytes);
  }
  signal.throwIfAborted();
  return Buffer.concat(chunks).toString('utf8');
}

// Only operate on exact names in physical directories. Never recursively remove a cache tree.
function physical(file, directory) {
  const stat = fs.lstatSync(file, { bigint: true });
  if (stat.isSymbolicLink() || !(directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1n) ||
      path.relative(file, fs.realpathSync.native(file)) !== '') throw new Error('更新路径不安全');
  return stat;
}

function updateDirectory(root, version, create = false) {
  if (fs.lstatSync(root).isSymbolicLink()) throw new Error('临时目录不安全');
  let dir = fs.realpathSync.native(root);
  for (const part of ['anjuan-update', ...(version ? ['v' + version] : [])]) {
    dir = path.join(dir, part);
    if (create && !fs.lstatSync(dir, { throwIfNoEntry: false })) fs.mkdirSync(dir, { mode: 0o700 });
    physical(dir, true);
  }
  return dir;
}

function removeOwned(dir, name) {
  const file = path.join(dir, name);
  if (!fs.lstatSync(file, { throwIfNoEntry: false })) return;
  physical(file, false);
  fs.unlinkSync(file);
}

function cleanOldVersions(root, keep) {
  const base = updateDirectory(root, null, true);
  for (const entry of fs.readdirSync(base)) {
    if (!TAG.test(entry) || entry === 'v' + keep) continue;
    const version = entry.slice(1);
    try {
      const dir = updateDirectory(root, version);
      const name = 'anjuan-' + version + '-x64-setup.exe';
      removeOwned(dir, name + '.part');
      removeOwned(dir, name);
      if (!fs.readdirSync(dir).length) fs.rmdirSync(dir);
    } catch { /* Leave foreign, locked or redirected entries alone. */ }
  }
}

function sameFile(before, after) {
  return ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].every(key => before[key] === after[key]);
}

async function recheck(root, release, verified) {
  const { version, installer } = release;
  const file = path.join(updateDirectory(root, version), installer.name);
  const stat = physical(file, false);
  if (file !== verified.file || stat.size !== BigInt(installer.size)) throw new Error('安装包路径或大小已改变');
  const hash = createHash('sha256');
  const stream = fs.createReadStream(file, { end: installer.size - 1 });
  for await (const chunk of stream) hash.update(chunk);
  if (hash.digest('hex') !== verified.sha256 || path.dirname(file) !== updateDirectory(root, version) ||
      !sameFile(stat, physical(file, false))) throw new Error('安装包已改变，请重新下载');
}

function launch(file, spawnImpl, waitMs) {
  return new Promise((resolve, reject) => {
    const child = spawnImpl(file, [], { detached: true, stdio: 'ignore', windowsHide: false });
    let timer;
    function fail(error) {
      clearTimeout(timer);
      reject(error);
    }
    child.once('error', fail);
    child.once('exit', () => fail(new Error('安装向导提前退出')));
    child.once('spawn', () => {
      timer = setTimeout(() => {
        child.unref();
        resolve();
      }, waitMs);
    });
  });
}

function createWindowsUpdater({
  currentVersion, platform = process.platform, isPackaged = false, disabledReason = '',
  tempRoot = os.tmpdir(), requestImpl = request, spawnImpl = spawn, quitApp, openExternal,
  isBackendBusy, emitState = () => {}, verifyLaunchWaitMs = 450,
}) {
  const supported = platform === 'win32' && isPackaged && !disabledReason;
  const initial = { supported, disabledReason, currentVersion, status: 'idle', error: '', ...progressReset };
  let state = initial;
  let release, verified, controller;
  let locked = false;
  const getState = () => ({ ...state });
  function set(status, changes = {}) {
    state = { ...state, status, error: '', ...changes };
    emitState(getState());
    return getState();
  }

  async function exclusive(work) {
    if (!supported) throw new Error(disabledReason || '仅支持 Windows 桌面安装版');
    if (locked || state.status === 'installing') throw new Error('更新操作正在进行');
    locked = true;
    try { return await work(); } finally { locked = false; }
  }

  function fetchAsset(url, signal, api = false) {
    const headers = { 'User-Agent': 'AnJuan-Updater/' + currentVersion };
    if (api) {
      headers.Accept = 'application/vnd.github+json';
      headers['X-GitHub-Api-Version'] = '2022-11-28';
    }
    return getResponse(requestImpl, url, { headers, signal });
  }

  async function check() {
    release = verified = null;
    state = initial;
    set('checking');
    const signal = AbortSignal.timeout(30_000);
    try {
      const response = await fetchAsset(LATEST, signal, true);
      const data = JSON.parse(await readText(response, 2 * 1024 * 1024, signal));
      const candidate = validateRelease(data);
      const newer = compareVersions(candidate.version, currentVersion) > 0;
      cleanOldVersions(tempRoot, newer ? candidate.version : null);
      if (!newer) return set('latest');
      release = candidate;
      return set('available', { latestVersion: release.version, releaseUrl: release.releaseUrl,
        notes: release.notes, publishedAt: release.publishedAt, size: release.installer.size });
    } catch (error) {
      return set('check_failed', { error: signal.aborted ? '检查更新超时' : error.message });
    }
  }

  async function download() {
    if (!release || !['available', 'verify_failed', 'download_failed'].includes(state.status)) {
      throw new Error('请先检查更新');
    }
    const { version, installer, checksum } = release;
    controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30 * 60_000)]);
    const part = installer.name + '.part';
    let ownedDir;
    set('downloading', progressReset);
    try {
      const text = await readText(await fetchAsset(checksum.url, signal), MAX_CHECKSUM, signal);
      if (Buffer.byteLength(text) !== checksum.size) throw new VerificationError('SHA-256 校验文件大小不符');
      const sha256 = parseChecksum(text, installer.name);
      if (installer.digest && installer.digest.slice(7).toLowerCase() !== sha256) {
        throw new VerificationError('GitHub digest 与 SHA-256 文件不一致');
      }
      const dir = updateDirectory(tempRoot, version, true);
      removeOwned(dir, part);
      removeOwned(dir, installer.name);
      const file = path.join(dir, installer.name);
      const fd = fs.openSync(file + '.part', 'wx', 0o600);
      ownedDir = dir;
      const hash = createHash('sha256');
      let receivedBytes = 0;
      let last = 0;
      let written;
      try {
        const response = await fetchAsset(installer.url, signal);
        const length = response.headers['content-length'];
        const totalBytes = /^[1-9]\d*$/.test(length) && Number.isSafeInteger(Number(length)) ? Number(length) : null;
        if (totalBytes !== null && totalBytes !== installer.size) {
          response.destroy();
          throw new VerificationError('响应长度与安装包声明大小不符');
        }
        for await (const chunk of response) {
          signal.throwIfAborted();
          receivedBytes += chunk.length;
          if (receivedBytes > installer.size) throw new VerificationError('下载超过安装包声明大小');
          for (let offset = 0; offset < chunk.length;) {
            const count = fs.writeSync(fd, chunk, offset, chunk.length - offset);
            if (!count) throw new Error('写入安装包失败');
            offset += count;
          }
          hash.update(chunk);
          const now = Date.now();
          if (now - last >= 120 || receivedBytes === installer.size) {
            last = now;
            set('downloading', { receivedBytes, totalBytes,
              percent: totalBytes ? Math.floor(100 * receivedBytes / totalBytes) : null });
          }
        }
        written = fs.fstatSync(fd, { bigint: true });
      } finally {
        fs.closeSync(fd);
      }
      signal.throwIfAborted();
      set('verifying');
      if (receivedBytes !== installer.size || hash.digest('hex') !== sha256 ||
          dir !== updateDirectory(tempRoot, version) || !sameFile(written, physical(file + '.part', false))) {
        throw new VerificationError('安装包大小或 SHA-256 校验失败');
      }
      fs.renameSync(file + '.part', file);
      ownedDir = null;
      verified = { file, sha256 };
      return set('ready_to_install');
    } catch (error) {
      if (ownedDir) {
        try {
          if (ownedDir === updateDirectory(tempRoot, version)) removeOwned(ownedDir, part);
        } catch (cleanup) {
          return set('download_failed', { error: '无法清理临时文件：' + cleanup.message });
        }
      }
      if (controller.signal.aborted) return set('available', progressReset);
      return set(error instanceof VerificationError ? 'verify_failed' : 'download_failed',
        { error: signal.aborted ? '下载超时' : error.message });
    } finally {
      controller = null;
    }
  }

  async function install() {
    if (!verified || !['ready_to_install', 'install_failed'].includes(state.status)) throw new Error('安装包尚未就绪');
    try {
      if (await isBackendBusy()) return set('ready_to_install', { error: '正在备份、恢复或同步，请等待完成后重试。' });
    } catch {
      return set('ready_to_install', { error: '无法确认后端任务状态，请稍后重试。' });
    }
    set('verifying', { percent: null, totalBytes: null });
    try {
      await recheck(tempRoot, release, verified);
    } catch (error) {
      verified = null;
      return set('verify_failed', { error: '安装前复验失败，请重新下载。' + error.message });
    }
    try {
      set('installing');
      await launch(verified.file, spawnImpl, verifyLaunchWaitMs);
    } catch (error) {
      return set('install_failed', { error: error.message });
    }
    quitApp();
    return getState();
  }

  return {
    getState, check: () => exclusive(check), download: () => exclusive(download), install: () => exclusive(install),
    cancel() {
      if (state.status === 'downloading') controller?.abort();
      return getState();
    },
    async openReleasePage() {
      if (!release || release.releaseUrl !== RELEASES + '/tag/v' + release.version) throw new Error('没有已验证的发布页');
      await openExternal(release.releaseUrl);
    },
  };
}

module.exports = { createWindowsUpdater, parseVersion, compareVersions, validateRelease, parseChecksum, trustedUrl };
