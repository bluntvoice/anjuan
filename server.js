import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDbPath } from './src/db.js';
import { createLanShare } from './src/lib/lan-share.js';
import { createLanShareRouter } from './src/routes/lan-share.js';
import { apiAuth, pageAuth, internalAuth, phase1BusinessGate, requestBoundary } from './src/middleware/auth.js';
import { errorHandler } from './src/middleware/errors.js';
import authRouter, { bootstrapAuthority } from './src/routes/auth.js';
import usersRouter from './src/routes/users.js';
import { createCasesRouter } from './src/routes/cases.js';
import recordsRouter from './src/routes/records.js';
import viewsRouter from './src/routes/views.js';
import feesRouter from './src/routes/fees.js';
import sharesRouter from './src/routes/shares.js';
import filesRouter, { createFilesRouter } from './src/routes/files.js';
import phase2Router from './src/routes/phase2.js';
import { installCaseWriteGuards } from './src/lib/phase2-access.js';
import contactsRouter from './src/routes/contacts.js';
import peopleRouter from './src/routes/people.js';
import changesRouter from './src/routes/changes.js';
import legalragRouter from './src/routes/legalrag.js';
import { createSettingsRouter } from './src/routes/settings.js';
import internalRouter from './src/routes/internal.js';
import { startLegalRagBridge } from './src/lib/legalrag-bridge.js';
import { backfillCandidateFacts } from './src/lib/candidate-facts.js';
import { backfillRecommendationMemory } from './src/lib/recommendations.js';
import { resolveTrustProxy } from './src/lib/trust-proxy.js';
import { resolveStartupConfig } from './src/lib/startup-config.js';
import { createAccountReminderWorker } from './src/lib/account-reminder-worker.js';
import { createDataTransferRouter } from './src/routes/data-transfer.js';
import { createSyncService } from './src/lib/sync-service.js';
import { createSyncProtocolRouter, createSyncAdminRouter, createSyncWriteTracker } from './src/routes/sync.js';
import { createAccountRemindersRouter } from './src/routes/account-reminders.js';
import { createReminderWorker } from './src/lib/reminder-worker.js';
import { createRemindersRouter } from './src/routes/reminders.js';
import { createImHub } from './src/lib/im/hub.js';
import { createImRouter } from './src/routes/im.js';
import { registerChannel } from './src/lib/reminder-channels/index.js';
import { createWecomChannel } from './src/lib/reminder-channels/wecom.js';

const startupConfig = resolveStartupConfig(process.env, { identityMode: true });
const desktopPortReport = process.connected && process.env.PORT === '0' && !process.env.ANJIAN_PREVIEW_NONCE;
if (process.connected) {
  if (desktopPortReport) process.once('disconnect', () => { gracefulShutdown('IPC disconnect').catch(() => process.exit(1)); });
  process.on('message', message => {
    if (message?.type === 'anjuan:busy-query') {
      const transferActive = Boolean(dataTransfer?.active());
      const syncBusy = Boolean(syncService?.isBusy());
      process.send({ type: 'anjuan:busy-reply', id: message.id, busy: transferActive || syncBusy, transferActive, syncBusy });
      return;
    }
    if (message?.type === 'anjuan:bootstrap-revoke') { bootstrapAuthority.revoke(); return; }
    if (message?.type === 'anjuan:shutdown') {
      gracefulShutdown('IPC').catch(() => process.exit(1));
      return;
    }
    if (message?.type !== 'anjuan:bootstrap-capability') return;
    try {
      bootstrapAuthority.configure({ key: message.key, legacy: message.legacy || null });
      process.send?.({ type: 'anjuan:bootstrap-ready', ok: true });
    } catch {
      process.send?.({ type: 'anjuan:bootstrap-ready', ok: false });
    }
  });
}

// migration 011 的语义 backfill 必须与运行时使用同一套规范化/状态指纹代码；
// 两函数均幂等，并在任何 bridge tick 或 HTTP 请求之前完成。
if (startupConfig.unsafeNoAuth) {
  backfillCandidateFacts();
  backfillRecommendationMemory();
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', resolveTrustProxy(process.env.ANJIAN_TRUST_PROXY));
const remote = startupConfig.publicOrigins.length > 0;
const lanShare = startupConfig.unsafeNoAuth ? null : createLanShare({
  app, file: path.join(path.dirname(getDbPath()), 'lan-share-config.json'),
  mode: remote ? 'remote-server' : desktopPortReport || process.versions.electron ? 'desktop' : 'standalone-lan',
  preview: Boolean(process.env.ANJIAN_PREVIEW_NONCE), test: startupConfig.nodeEnv === 'test',
});
// Only the second listener has already checked the socket, Host, Origin and private routes.
const boundary = (req, res, next) => lanShare?.owns(req) ? next() : requestBoundary(req, res, next, startupConfig);
if (remote) app.use(boundary);
// 四类逐项文本合计可达 400 × 1000 个四字节码点，只有建案与单案编辑需要额外容量。
if (!startupConfig.unsafeNoAuth) {
  const caseJson = express.json({ limit: '2mb', inflate: false });
  app.post('/api/cases', caseJson);
  app.patch(/^\/api\/cases\/\d+\/?$/, caseJson);
}
app.use(express.json({ limit: '1mb', inflate: false }));

app.get('/healthz', (req, res) => res.json({ ok: true }));

const settingsRouter = createSettingsRouter();
const dataTransfer = startupConfig.unsafeNoAuth ? null : createDataTransferRouter();
const syncService = startupConfig.unsafeNoAuth ? null : createSyncService({ env: process.env, isRemoteServer: remote });
const reminderWorker = (startupConfig.unsafeNoAuth ? createReminderWorker : createAccountReminderWorker)({
  pollSeconds: startupConfig.reminders.pollSeconds,
  catchupMinutes: startupConfig.reminders.catchupMinutes,
  shouldScan: () => !dataTransfer?.active() && !syncService?.isBusy(),
});
const imHub = createImHub({ env: process.env });
registerChannel(createWecomChannel({ hub: imHub }));
const imRouter = createImRouter(imHub);
const remindersRouter = startupConfig.unsafeNoAuth ? createRemindersRouter(reminderWorker) : createAccountRemindersRouter(reminderWorker);

if (!remote) app.use(['/api', '/internal'], boundary);
if (syncService) app.use('/api', createSyncWriteTracker(syncService), createSyncProtocolRouter(syncService));
if (lanShare) app.use('/api/lan-share', createLanShareRouter(lanShare));
app.use('/api', authRouter, usersRouter);
if (startupConfig.unsafeNoAuth) {
  app.use('/api', apiAuth,
    createCasesRouter(), recordsRouter, viewsRouter, feesRouter, sharesRouter,
    filesRouter, contactsRouter, peopleRouter, legalragRouter, settingsRouter, changesRouter, remindersRouter, imRouter);
} else {
  installCaseWriteGuards();
  app.use('/api', apiAuth, (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  }, createCasesRouter(null, { phase2: true }), createFilesRouter({ phase2: true }), phase2Router, remindersRouter, dataTransfer.router, createSyncAdminRouter(syncService), phase1BusinessGate);
}
app.use('/internal', internalAuth, internalRouter);
app.use(pageAuth, express.static(path.join(__dirname, 'public')));

app.use('/api', (req, res) => res.status(404).json({ error: 'not found' }));
app.use(errorHandler);

const port = process.env.PORT || 3000;
const host = startupConfig.host;
if (startupConfig.unsafeNoAuth) {
  console.warn('⚠ ANJIAN_UNSAFE_NO_AUTH=1：当前实例无鉴权，仅允许本机回环开发/测试，严禁承载真实数据');
}

const httpServer = app.listen(port, host, () => {
  const { address, port: actualPort } = httpServer.address();
  void lanShare?.start(actualPort);
  const endpoint = (address.includes(':') ? '[' + address + ']' : address) + ':' + actualPort;
  console.log('anjian listening on :' + actualPort + ' (' + endpoint + ')' +
    (remote ? ' remote origins=' + startupConfig.publicOrigins.length : ''));
  if (desktopPortReport && process.connected) process.send({ type: 'anjuan:listening', address, port: actualPort }, error => {
    if (error) gracefulShutdown('IPC listener report').catch(() => process.exit(1));
  });
  if (startupConfig.unsafeNoAuth) {
    if (startLegalRagBridge()) console.log('anjian LegalRAG bridge started');
    imHub.start().catch((error) => console.error('im hub start failed:', error.message));
  }
  reminderWorker.start();
});

let shuttingDown = false;
async function gracefulShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  await lanShare?.shutdown();
  console.log(`anjian received ${signal}, shutting down...`);
  try {
    await reminderWorker.stop();
    await dataTransfer?.stop();
    await syncService?.stop();
  } catch (error) {
    console.error('reminder worker stop failed during shutdown:', error.message);
  }
  try { await imHub.stop(); } catch (error) { console.error('im hub stop failed during shutdown:', error.message); }
  httpServer.close(() => process.exit(0));
  // httpServer.close() 等待现有连接排空；给一个兜底上限，避免一个挂住的
  // keep-alive/SSE 连接让进程永远不退出。
  setTimeout(() => process.exit(0), 5000).unref?.();
}
process.on('SIGTERM', () => { gracefulShutdown('SIGTERM').catch(() => process.exit(1)); });
process.on('SIGINT', () => { gracefulShutdown('SIGINT').catch(() => process.exit(1)); });
