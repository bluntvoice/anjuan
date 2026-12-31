import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import { isIPv4 } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { identityError } from './identity-error.js';
import { writeWindowsPrivateTempFile } from './private-key-file.js';

const defaults = { enabled: false, port: 3800 };
const virtualName = /vEthernet|WSL|Docker|Hyper-V|VMware|VirtualBox|Tailscale|Clash|Meta|utun|tun|tap|Loopback|ZeroTier/i;
const validPort = port => Number.isInteger(port) && port >= 1024 && port <= 65535;

function privateV4(ip) {
  if (!isIPv4(ip)) return false;
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export function isPrivateLanIp(ip) {
  if (ip === '::1') return true;
  if (typeof ip !== 'string') return false;
  const address = ip.replace(/^::ffff:/i, '');
  return privateV4(address) || (isIPv4(address) && address.startsWith('127.'));
}

export function listLanAddresses(osInterfaces = os.networkInterfaces(), port = defaults.port) {
  const rows = [];
  for (const [interfaceName, entries] of Object.entries(osInterfaces)) {
    for (const { address, family, internal } of entries || []) {
      if (internal || (family !== 'IPv4' && family !== 4) || !privateV4(address)) continue;
      rows.push({ address, interfaceName, url: 'http://' + address + ':' + port,
        virtual: virtualName.test(interfaceName), recommended: false });
    }
  }
  rows.sort((a, b) => Number(a.virtual) - Number(b.virtual));
  if (rows.length && !rows[0].virtual) rows[0].recommended = true;
  return rows;
}

function addresses(port) {
  try { return listLanAddresses(os.networkInterfaces(), port); }
  catch { return []; } // Network adapter enumeration may fail during a network change.
}

export function lanBoundary(req, port) {
  if (!isPrivateLanIp(req.socket.remoteAddress)) return false;
  const { host, origin } = req.headers;
  if (req.headersDistinct.host?.length !== 1 || req.headersDistinct['sec-fetch-site']?.length > 1 ||
      req.headers['sec-fetch-site']?.toLowerCase() === 'cross-site' ||
      (origin !== undefined && origin !== 'http://' + host)) return false;
  // Reject absolute-form targets and private routes before Express parses the body.
  if (!req.url.startsWith('/') || req.url.startsWith('//')) return false;
  if (/^\/(?:internal|api\/bootstrap)(?:\/|\?|$)/i.test(req.url)) return false;
  return host === '127.0.0.1:' + port || addresses(port).some(row => host === row.address + ':' + port);
}

function saveConfig(file, config) {
  const temp = path.join(path.dirname(file), '.lan-' + randomUUID() + '.tmp');
  const bytes = Buffer.from(JSON.stringify(config) + '\n');
  if (process.platform === 'win32') writeWindowsPrivateTempFile(temp, bytes);
  else fs.writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600, flush: true });
  try { fs.renameSync(temp, file); }
  finally { if (fs.existsSync(temp)) fs.unlinkSync(temp); }
}

export function createLanShare({ app, file, mode, preview, test }) {
  const remote = mode === 'remote-server';
  const disabled = preview ? '预览模式禁止开启局域网共享。' : remote
    ? '已配置远程服务，不另开监听。以下为本机地址与端口，仅供参考，请按配置的访问域名登录。' : '';
  let config = defaults;
  let mainPort, listener, error = '', applying = false, shuttingDown = false;
  const draining = new Set();

  function state() {
    const port = remote ? mainPort : config.port;
    const actual = listener?.address()?.port ?? port;
    return { supported: !disabled, mode, disabled_reason: disabled, enabled: config.enabled,
      running: Boolean(listener?.listening), port, actual_port: actual, error, addresses: addresses(actual) };
  }

  function stop() {
    const old = listener;
    listener = null;
    if (!old) return;
    // Release the port now, but allow a PUT received on this listener to send its response.
    const done = new Promise(resolve => old.close(resolve));
    old.closeIdleConnections?.();
    const timer = setTimeout(() => old.closeAllConnections?.(), 750);
    draining.add(done);
    done.then(() => { clearTimeout(timer); draining.delete(done); });
  }

  async function reconcile() {
    error = '';
    const { enabled, port } = config;
    if (enabled && listener?.address()?.port === port) return;
    stop();
    if (!enabled || disabled || shuttingDown) return;
    // Windows may allow an overlapping loopback and wildcard bind.
    if (port === mainPort) {
      error = '端口 ' + port + ' 已被本机主服务占用，请更换端口后重试。';
      return;
    }
    const server = http.createServer(function lanHandler(req, res) {
      if (server !== listener || !lanBoundary(req, port)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ code: 'request_origin_invalid', error: '局域网访问被拒绝' }));
        return;
      }
      for (const key of ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto']) delete req.headers[key];
      app(req, res);
    });
    listener = server;
    try {
      server.listen(port, '0.0.0.0');
      await once(server, 'listening');
      server.on('error', () => {
        if (listener !== server) return;
        error = '局域网监听异常，请检查网络后重新应用。';
        stop();
      });
    } catch (cause) {
      if (listener === server) listener = null;
      error = cause.code === 'EADDRINUSE' ? '端口 ' + port + ' 已被占用，请更换端口后重试。'
        : '无法监听端口 ' + port + '，请检查端口和系统权限。';
    }
  }

  async function start(port) {
    mainPort = port;
    if (disabled) return;
    try {
      if (!fs.lstatSync(file).isFile()) throw new Error('invalid file');
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (typeof saved.enabled !== 'boolean' || !validPort(saved.port)) throw new Error('invalid config');
      config = { enabled: saved.enabled, port: saved.port };
    } catch (cause) {
      if (cause.code !== 'ENOENT') error = '无法读取局域网配置，已保持关闭，请重新保存。';
      return;
    }
    if (!test && config.enabled) {
      applying = true;
      try { await reconcile(); } finally { applying = false; }
    }
  }

  async function apply({ enabled, port = config.port }, expected, commit) {
    if (disabled) throw identityError(403, 'lan_share_disabled', disabled);
    if (typeof enabled !== 'boolean' || !validPort(port)) {
      throw identityError(400, 'lan_share_invalid', '开关须为布尔值，端口须为 1024–65535 的整数。');
    }
    if (applying || shuttingDown || (expected !== undefined && expected !== tag())) {
      throw identityError(409, 'lan_share_conflict', '共享配置正在变更或已更新，请刷新后重试。');
    }
    applying = true;
    try {
      const next = { enabled, port };
      commit(() => saveConfig(file, next));
      config = next;
      await reconcile();
      return state();
    } finally { applying = false; }
  }

  function tag() { return '"lan-' + Number(config.enabled) + '-' + config.port + '"'; }
  async function shutdown() {
    shuttingDown = true;
    stop();
    await Promise.all(draining);
  }
  return { start, state, tag, apply, shutdown, owns: req => Boolean(listener && req.socket.server === listener) };
}
