// 双向数据同步 HTTP 路由与业务写操作追踪中间件
import crypto from 'node:crypto';
import fs from 'node:fs';
import { Router } from 'express';
import { identity } from '../lib/identity.js';
import { loginLimiter, recordLoginFail, clearLoginFail } from '../middleware/auth.js';
import { fields } from './auth.js';

function respondSyncError(res, error, next) {
  if (Number.isInteger(error?.status) && error.status >= 400 && error.status < 600) {
    return res.status(error.status).json({
      error: error.message || '同步请求失败',
      code: error.code || 'sync_error',
      ...(error.extra ? { extra: error.extra } : {}),
    });
  }
  return next(error);
}

function asyncRoute(fn) {
  return (req, res, next) => {
    Promise.resolve()
      .then(() => fn(req, res))
      .catch(error => respondSyncError(res, error, next));
  };
}

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role_key !== 'admin') {
    return res.status(403).json({ code: 'sync_forbidden', error: '此操作仅限管理员' });
  }
  return next();
}

/**
 * 同步协议路由（挂载于 apiAuth 之前）：
 * - POST /api/sync/pair：凭管理员账号密码一次性配对换取同步令牌
 * - 其余协议接口使用 X-Anjuan-Sync-Token 请求头认证
 */
export function createSyncProtocolRouter(syncService) {
  const r = Router();

  function syncTokenAuth(req, res, next) {
    const raw = req.get('X-Anjuan-Sync-Token');
    const verified = syncService.authenticateSyncToken(raw);
    if (!verified) {
      return res.status(401).json({ code: 'sync_unauthorized', error: '同步令牌无效或已吊销' });
    }
    req.syncClient = verified;
    return next();
  }

  r.post('/sync/pair', loginLimiter, asyncRoute((req, res) => {
    const input = fields(req.body, ['username', 'password', 'label']);
    const requestId = crypto.randomUUID();
    const found = identity.login(input.username, input.password, requestId);
    if (!found) {
      recordLoginFail(req._loginKey);
      identity.recordLoginFailure(requestId, req.ip);
      return res.status(401).json({ code: 'invalid_credentials', error: '服务器管理员账号或密码不正确' });
    }
    // 配对不保留常规 Web 会话，避免触发单点互斥登录挤占管理员浏览器会话
    try { identity.logout(found.token, { requestId }); } catch { /* ignore */ }
    clearLoginFail(req._loginKey);
    if (found.user.role_key !== 'admin') {
      return res.status(403).json({ code: 'sync_admin_required', error: '仅服务器管理员账号允许建立双向同步配对' });
    }
    const created = syncService.createSyncToken(input.label || '桌面端设备', found.user.id);
    return res.status(201).json({ ok: true, token: created.token, record: created.record });
  }));

  r.get('/sync/status', syncTokenAuth, asyncRoute(async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(await syncService.getServerProtocolStatus());
  }));

  r.post('/sync/blobs/check', syncTokenAuth, asyncRoute(async (req, res) => {
    const input = fields(req.body, ['hashes']);
    res.json(await syncService.checkAvailableBlobs(input.hashes));
  }));

  r.put('/sync/blobs/:sha256', syncTokenAuth, asyncRoute(async (req, res) => {
    const result = await syncService.receiveBlob(req.params.sha256, req);
    res.json(result);
  }));

  r.post('/sync/push', syncTokenAuth, asyncRoute(async (req, res) => {
    const input = fields(req.body, ['base_revision', 'force', 'manifest', 'actor_label']);
    const result = await syncService.applyServerPush({
      baseRevision: input.base_revision ?? 0,
      force: Boolean(input.force),
      manifest: input.manifest,
      actorLabel: String(input.actor_label || req.syncClient?.label || '桌面端'),
    });
    res.json(result);
  }));

  r.post('/sync/snapshot', syncTokenAuth, asyncRoute(async (_req, res) => {
    res.json(await syncService.createServerPullSnapshot());
  }));

  r.get('/sync/snapshots/:id/db', syncTokenAuth, asyncRoute((req, res) => {
    const filePath = syncService.resolveSnapshotDbPath(req.params.id);
    const stat = fs.statSync(filePath);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', String(stat.size));
    res.setHeader('Cache-Control', 'no-store');
    fs.createReadStream(filePath).pipe(res);
  }));

  r.get('/sync/files', syncTokenAuth, asyncRoute((req, res) => {
    const { full } = syncService.resolveFileForDownload(String(req.query.path || ''));
    const stat = fs.statSync(full);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', String(stat.size));
    res.setHeader('Cache-Control', 'no-store');
    fs.createReadStream(full).pipe(res);
  }));

  return r;
}

/**
 * 本地管理界面路由（挂载于 apiAuth 之后，仅限管理员）：
 */
export function createSyncAdminRouter(syncService) {
  const r = Router();

  r.get('/sync/state', requireAdmin, asyncRoute((_req, res) => {
    res.json(syncService.getUiState());
  }));

  r.put('/sync/config', requireAdmin, asyncRoute((req, res) => {
    const input = fields(req.body, ['enabled', 'auto_sync', 'debounce_ms', 'server_url', 'sync_token']);
    res.json(syncService.saveDesktopSettings({ ...input, actor: req.user.id }));
  }));

  r.post('/sync/connect', requireAdmin, asyncRoute(async (req, res) => {
    const input = fields(req.body, ['server_url', 'username', 'password', 'label']);
    const state = await syncService.pairWithServer({
      serverUrl: input.server_url,
      username: input.username,
      password: input.password,
      label: input.label,
      actor: req.user.id,
    });
    res.json(state);
  }));

  r.post('/sync/now', requireAdmin, asyncRoute(async (req, res) => {
    const result = await syncService.syncNow({
      trigger: 'manual',
      actor: req.user.display_name || req.user.username || '管理员',
    });
    res.json({ result, state: syncService.getUiState() });
  }));

  r.post('/sync/resolve', requireAdmin, asyncRoute(async (req, res) => {
    const input = fields(req.body, ['resolution']);
    if (!['use_desktop', 'use_server'].includes(input.resolution)) {
      return res.status(400).json({ code: 'invalid_resolution', error: '请选择有效的冲突处理方向' });
    }
    const result = await syncService.syncNow({
      trigger: 'resolve',
      resolution: input.resolution,
      actor: req.user.display_name || req.user.username || '管理员',
    });
    res.json({ result, state: syncService.getUiState() });
  }));

  r.post('/sync/tokens', requireAdmin, asyncRoute((req, res) => {
    const input = fields(req.body || {}, ['label']);
    const created = syncService.createSyncToken(input.label, req.user.id);
    res.status(201).json({ ...created, state: syncService.getUiState() });
  }));

  r.delete('/sync/tokens/:id', requireAdmin, asyncRoute((req, res) => {
    syncService.revokeSyncToken(req.params.id, req.user.id);
    res.json({ ok: true, state: syncService.getUiState() });
  }));

  return r;
}

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const IGNORED_PREFIXES = [
  '/login',
  '/logout',
  '/bootstrap/',
  '/sync/',
  '/lan-share',
  '/data-transfers',
  '/notifications',
  '/fx-rates/refresh',
];

/**
 * 业务写操作自动追踪中间件：
 * 任意业务写 API 成功（2xx）后自动通知 syncService 标记本地变更或推进服务端修订号。
 */
export function createSyncWriteTracker(syncService) {
  return (req, res, next) => {
    if (!WRITE_METHODS.has(req.method)) return next();
    const reqPath = req.path || '';
    // Express routes are case-insensitive and allow a trailing slash. This POST only reads release metadata.
    if (req.method === 'POST' && /^\/app\/update-check\/?$/i.test(reqPath)) return next();
    const normalized = reqPath.toLowerCase();
    if (IGNORED_PREFIXES.some(prefix => normalized.startsWith(prefix))) {
      return next();
    }
    res.on('finish', () => {
      if (res.statusCode >= 200 && res.statusCode < 300) {
        const actor = req.user?.display_name || req.user?.username || req.actor || '用户';
        syncService.markLocalMutation({
          actor,
          summary: `${req.method} ${reqPath}`,
        });
      }
    });
    return next();
  };
}
