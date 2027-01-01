// 案卷双向数据同步引擎（方案 A：整库版本快照 + 附件 SHA-256 差量同步）
//
// 核心约束：
// 1. 默认 100% 离线零外联：sync-config.json 默认 enabled = false，未启用时不发起任何外部请求。
// 2. 独立状态落盘：同步配置与服务端修订号保存在 dataDir 下的独立私有 JSON 中，不污染 anjian.db，
//    也不改动上游 migrations (001..032) 或本地 migrations (001..009)。
// 3. 冲突绝不静默覆盖：当桌面端本地有未同步改动且服务器端 revision 已推进时，进入 conflict 状态，
//    展示双端摘要交由人工裁决，且每次覆盖前自动归档被覆盖方的数据库与差异附件。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import Database from 'better-sqlite3';
import { audit, db, getDbPath, replaceDatabaseFile } from '../db.js';
import { encryptSecret, decryptSecret, maskSecret, resolveMasterKey } from './secret-box.js';

const PACKAGE_VERSION = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;
const SHA256_RE = /^[a-f0-9]{64}$/u;
const UUID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
const MAX_BLOB_BYTES = 256 * 1024 * 1024; // 256 MB
const MAX_ARCHIVES = 10;
const MAX_HISTORY = 30;
const SNAPSHOT_TTL_MS = 15 * 60 * 1000;
const DEFAULT_DEBOUNCE_MS = 8000;
const MIN_DEBOUNCE_MS = 3000;
const MAX_DEBOUNCE_MS = 300000;
const FETCH_JSON_TIMEOUT_MS = 20000;
const FETCH_BLOB_TIMEOUT_MS = 120000;

export function syncError(status, code, message, extra = null) {
  return Object.assign(new Error(message), { status, code, ...(extra ? { extra } : {}) });
}

export function normalizeServerUrl(raw) {
  const text = String(raw ?? '').trim().replace(/\/+$/u, '');
  if (!text) throw syncError(400, 'invalid_server_url', '请填写服务器地址');
  let url;
  try {
    url = new URL(text);
  } catch {
    throw syncError(400, 'invalid_server_url', '服务器地址格式无效，须为完整 HTTP(S) 根地址');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw syncError(400, 'invalid_server_url', '服务器地址仅支持 http:// 或 https://');
  }
  if (url.username || url.password || (url.pathname && url.pathname !== '/') || url.search || url.hash) {
    throw syncError(400, 'invalid_server_url', '服务器地址只能是根地址（例如 https://legal.example.com），不能包含路径、参数或账号密码');
  }
  return url.origin;
}

export function validateRelPath(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > 512) {
    throw syncError(400, 'invalid_file_path', '附件路径无效');
  }
  const normalized = raw.replace(/\\/gu, '/');
  if (normalized.startsWith('/') || normalized.endsWith('/') || normalized.includes('//')) {
    throw syncError(400, 'invalid_file_path', '附件路径不能为绝对路径或包含空段');
  }
  if (/[:<>|?*"\x00-\x1f\x7f]/u.test(normalized)) {
    throw syncError(400, 'invalid_file_path', '附件路径包含非法字符');
  }
  const parts = normalized.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || /[ .]$/u.test(part)
      || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(part)) {
      throw syncError(400, 'invalid_file_path', '附件路径包含非法目录或文件名');
    }
  }
  return normalized;
}

function sha256Text(text) {
  return crypto.createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
}

function timingSafeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

async function hashFile(filePath) {
  const hash = crypto.createHash('sha256');
  let size = 0;
  const stream = fs.createReadStream(filePath);
  for await (const chunk of stream) {
    hash.update(chunk);
    size += chunk.length;
  }
  return { size, sha256: hash.digest('hex') };
}

function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, `.${path.basename(filePath)}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
  const payload = JSON.stringify(data, null, 2) + '\n';
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, payload, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, filePath);
  if (process.platform !== 'win32') {
    try { fs.chmodSync(filePath, 0o600); } catch { /* ignore */ }
  }
}

function readJsonOrNull(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function isInsideRoot(root, candidate) {
  const rel = path.relative(root, candidate);
  return rel !== '' && !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}

function ensureNoSymlinkPath(root, relPath) {
  const parts = validateRelPath(relPath).split('/');
  let cursor = path.resolve(root);
  if (fs.existsSync(cursor) && fs.lstatSync(cursor).isSymbolicLink()) {
    throw syncError(400, 'unsafe_files_root', '案件夹根目录不能是符号链接');
  }
  for (const part of parts) {
    cursor = path.join(cursor, part);
    if (fs.existsSync(cursor) && fs.lstatSync(cursor).isSymbolicLink()) {
      throw syncError(400, 'unsafe_symlink', '不允许同步符号链接路径');
    }
  }
  if (!isInsideRoot(path.resolve(root), cursor)) {
    throw syncError(400, 'unsafe_path', '目标文件路径越界');
  }
  return cursor;
}

function computeFilesDigest(files) {
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : Number(a.path > b.path)));
  const payload = sorted.map(f => `${f.path}\t${f.size}\t${f.sha256}`).join('\n');
  return sha256Text(payload);
}

export async function scanFilesInventory(filesRoot) {
  if (!filesRoot) return { files: [], digest: computeFilesDigest([]), total_bytes: 0 };
  const root = path.resolve(filesRoot);
  if (!fs.existsSync(root)) return { files: [], digest: computeFilesDigest([]), total_bytes: 0 };
  const rootStat = fs.lstatSync(root);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw syncError(400, 'unsafe_files_root', '案件夹目录无效或为符号链接');
  }
  const files = [];
  let totalBytes = 0;

  async function walk(dir, prefix) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.anjian-sync-tmp-')) continue;
      const full = path.join(dir, entry.name);
      const stat = fs.lstatSync(full);
      if (stat.isSymbolicLink()) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (stat.isDirectory()) {
        validateRelPath(rel);
        await walk(full, rel);
      } else if (stat.isFile()) {
        const cleanRel = validateRelPath(rel);
        const info = await hashFile(full);
        files.push({ path: cleanRel, size: info.size, sha256: info.sha256 });
        totalBytes += info.size;
      }
    }
  }

  await walk(root, '');
  files.sort((a, b) => (a.path < b.path ? -1 : Number(a.path > b.path)));
  return { files, digest: computeFilesDigest(files), total_bytes: totalBytes };
}

function removeEmptyParentDirs(root, filePath) {
  const resolvedRoot = path.resolve(root);
  let cursor = path.dirname(path.resolve(filePath));
  while (isInsideRoot(resolvedRoot, cursor)) {
    try {
      const entries = fs.readdirSync(cursor);
      if (entries.length > 0) break;
      fs.rmdirSync(cursor);
      cursor = path.dirname(cursor);
    } catch {
      break;
    }
  }
}

const ROLE_LABEL = { admin: '管理员', editor: '编辑人员', viewer: '只读人员' };
const STATUS_LABEL = { active: '在办', shelved: '搁置', closed: '已结' };

function countMap(database, sql) {
  const map = new Map();
  try {
    for (const row of database.prepare(sql).all()) map.set(row.case_id, row.c);
  } catch { /* table may not exist in older fixture */ }
  return map;
}

function digestMap(database, sql) {
  const map = new Map();
  try {
    for (const row of database.prepare(sql).all()) {
      const prev = map.get(row.case_id) || '';
      map.set(row.case_id, prev ? prev + '\n' + row.sig : row.sig);
    }
  } catch { /* table may not exist in older fixture */ }
  return map;
}

export function collectDbSummary(database = db) {
  const casesCount = database.prepare('SELECT COUNT(*) AS c FROM cases').get()?.c ?? 0;
  const activeCases = database.prepare("SELECT COUNT(*) AS c FROM cases WHERE status='active'").get()?.c ?? 0;
  const deadlinesCount = database.prepare('SELECT COUNT(*) AS c FROM deadlines').get()?.c ?? 0;
  const tasksCount = database.prepare('SELECT COUNT(*) AS c FROM tasks').get()?.c ?? 0;
  const attachmentsCount = database.prepare('SELECT COUNT(*) AS c FROM attachments').get()?.c ?? 0;
  const usersCount = database.prepare('SELECT COUNT(*) AS c FROM users WHERE active=1').get()?.c ?? 0;

  const caseNames = new Map();
  const deadlinesByCase = countMap(database, 'SELECT case_id, COUNT(*) AS c FROM deadlines GROUP BY case_id');
  const tasksByCase = countMap(database, 'SELECT case_id, COUNT(*) AS c FROM tasks GROUP BY case_id');
  const eventsByCase = countMap(database, 'SELECT case_id, COUNT(*) AS c FROM events GROUP BY case_id');
  const claimsSig = digestMap(database, 'SELECT case_id, sort_order || ":" || content AS sig FROM case_claims ORDER BY case_id, sort_order, id');
  const dispSig = digestMap(database, 'SELECT case_id, kind || ":" || sort_order || ":" || content AS sig FROM case_disposition_items ORDER BY case_id, kind, sort_order, id');
  const claimAmtSig = digestMap(database, 'SELECT case_id, currency || ":" || amount_fen || ":" || label AS sig FROM case_claim_amounts ORDER BY case_id, sort_order, id');
  const finAmtSig = digestMap(database, 'SELECT case_id, kind || ":" || currency || ":" || amount_fen || ":" || label AS sig FROM case_amount_items ORDER BY case_id, kind, sort_order, id');

  const caseRows = database.prepare(`
    SELECT id, name, case_no, cause, court, client, opponent, status, case_type, procedure, stage,
      risk_level, subsidiary, department, inhouse_lead, law_firm, external_counsel,
      attributed_at, accepted_at, closed_on, close_method, outcome_summary, note, currency,
      claim_amount_fen, award_amount_fen, settled_amount_fen, exposure_amount_fen,
      updated_at, version
    FROM cases
    ORDER BY id ASC
    LIMIT 2000
  `).all();

  const cases = caseRows.map(row => {
    caseNames.set(row.id, row.name || '');
    const dCount = deadlinesByCase.get(row.id) || 0;
    const tCount = tasksByCase.get(row.id) || 0;
    const eCount = eventsByCase.get(row.id) || 0;
    const contentHash = sha256Text(JSON.stringify([
      row.name, row.case_no, row.cause, row.court, row.client, row.opponent,
      row.status, row.case_type, row.procedure, row.stage, row.risk_level,
      row.subsidiary, row.department, row.inhouse_lead, row.law_firm, row.external_counsel,
      row.attributed_at, row.accepted_at, row.closed_on, row.close_method, row.outcome_summary,
      row.note, row.currency, row.claim_amount_fen, row.award_amount_fen, row.settled_amount_fen,
      row.exposure_amount_fen,
      claimsSig.get(row.id) || '', dispSig.get(row.id) || '',
      claimAmtSig.get(row.id) || '', finAmtSig.get(row.id) || '',
    ])).slice(0, 16);
    return {
      id: row.id,
      name: row.name || '',
      case_no: row.case_no || '',
      status: row.status || 'active',
      procedure: row.procedure || '',
      stage: row.stage || '',
      risk_level: row.risk_level || 'normal',
      inhouse_lead: row.inhouse_lead || '',
      updated_at: row.updated_at || null,
      version: row.version ?? 1,
      deadlines_count: dCount,
      tasks_count: tCount,
      events_count: eCount,
      content_hash: contentHash,
    };
  });

  const users = database.prepare(`
    SELECT id, username, display_name, role_key, active, data_scope, scope_subsidiary, scope_department, session_version
    FROM users
    ORDER BY username_normalized ASC, id ASC
    LIMIT 200
  `).all().map(u => ({
    id: u.id,
    username: u.username,
    display_name: u.display_name || u.username,
    role_key: u.role_key,
    active: Boolean(u.active),
    data_scope: u.data_scope || 'all',
    scope_subsidiary: u.scope_subsidiary || '',
    scope_department: u.scope_department || '',
    session_version: u.session_version ?? 1,
  }));

  const recentAudits = database.prepare(`
    SELECT id, at, COALESCE(actor_display_name, actor) AS actor_name, action, entity, entity_id, detail
    FROM audit_log
    WHERE action NOT IN ('login', 'logout', 'login_failed')
    ORDER BY id DESC
    LIMIT 8
  `).all().map(row => ({
    id: row.id,
    at: row.at,
    actor: row.actor_name || '系统',
    action: row.action,
    entity: row.entity,
    entity_id: row.entity_id,
    case_name: row.entity === 'case' && row.entity_id ? (caseNames.get(row.entity_id) || '') : '',
    detail: row.detail || '',
  }));
  const latestAudit = recentAudits[0] || null;
  return {
    app_version: PACKAGE_VERSION,
    cases_count: casesCount,
    active_cases: activeCases,
    deadlines_count: deadlinesCount,
    tasks_count: tasksCount,
    attachments_count: attachmentsCount,
    users_count: usersCount,
    cases,
    users,
    latest_audit_id: latestAudit?.id ?? 0,
    latest_audit_at: latestAudit?.at ?? null,
    latest_audit_actor: latestAudit?.actor ?? null,
    recent_audits: recentAudits,
  };
}

export function computeSyncDiff({ localSummary = {}, localFiles = [], remoteSummary = {}, remoteFiles = [] } = {}) {
  const localCases = Array.isArray(localSummary.cases) ? localSummary.cases : [];
  const remoteCases = Array.isArray(remoteSummary.cases) ? remoteSummary.cases : [];
  const localById = new Map(localCases.map(c => [c.id, c]));
  const remoteById = new Map(remoteCases.map(c => [c.id, c]));

  const onlyLocalCases = [];
  const onlyRemoteCases = [];
  const changedCases = [];
  let sameCases = 0;

  for (const lc of localCases) {
    const rc = remoteById.get(lc.id);
    if (!rc) {
      onlyLocalCases.push({
        id: lc.id, name: lc.name, case_no: lc.case_no, status: lc.status,
        procedure: lc.procedure, stage: lc.stage, updated_at: lc.updated_at,
      });
      continue;
    }
    const reasons = [];
    if (lc.name !== rc.name) reasons.push(`案名：桌面「${lc.name}」 vs 服务器「${rc.name}」`);
    if (lc.status !== rc.status) reasons.push(`状态：${STATUS_LABEL[lc.status] || lc.status} vs ${STATUS_LABEL[rc.status] || rc.status}`);
    if (lc.procedure !== rc.procedure || lc.stage !== rc.stage) {
      reasons.push(`程序阶段：${[lc.procedure, lc.stage].filter(Boolean).join('·') || '未填'} vs ${[rc.procedure, rc.stage].filter(Boolean).join('·') || '未填'}`);
    }
    if (lc.deadlines_count !== rc.deadlines_count) reasons.push(`期限数：${lc.deadlines_count} vs ${rc.deadlines_count}`);
    if (lc.tasks_count !== rc.tasks_count) reasons.push(`待办数：${lc.tasks_count} vs ${rc.tasks_count}`);
    if (lc.events_count !== rc.events_count) reasons.push(`事件数：${lc.events_count} vs ${rc.events_count}`);
    const hashDiff = lc.content_hash && rc.content_hash && lc.content_hash !== rc.content_hash;
    const verDiff = lc.version !== rc.version;
    if (reasons.length === 0 && (hashDiff || verDiff)) {
      reasons.push('案件字段、诉请/裁判项或备注内容存在差异');
    } else if (hashDiff && !reasons.some(r => r.startsWith('案名') || r.startsWith('状态') || r.startsWith('程序阶段'))) {
      reasons.push('案件详情或备注不同');
    }
    if (reasons.length > 0) {
      changedCases.push({
        id: lc.id,
        name: lc.name || rc.name,
        local_name: lc.name,
        remote_name: rc.name,
        case_no: lc.case_no || rc.case_no || '',
        local_updated_at: lc.updated_at,
        remote_updated_at: rc.updated_at,
        local_version: lc.version,
        remote_version: rc.version,
        reasons,
      });
    } else {
      sameCases += 1;
    }
  }
  for (const rc of remoteCases) {
    if (!localById.has(rc.id)) {
      onlyRemoteCases.push({
        id: rc.id, name: rc.name, case_no: rc.case_no, status: rc.status,
        procedure: rc.procedure, stage: rc.stage, updated_at: rc.updated_at,
      });
    }
  }

  const localFileMap = new Map((localFiles || []).map(f => [f.path, f]));
  const remoteFileMap = new Map((remoteFiles || []).map(f => [f.path, f]));
  const onlyLocalFiles = [];
  const onlyRemoteFiles = [];
  const changedFiles = [];
  let sameFiles = 0;

  for (const lf of localFiles || []) {
    const rf = remoteFileMap.get(lf.path);
    if (!rf) onlyLocalFiles.push({ path: lf.path, size: lf.size });
    else if (rf.sha256 !== lf.sha256 || rf.size !== lf.size) {
      changedFiles.push({ path: lf.path, local_size: lf.size, remote_size: rf.size });
    } else sameFiles += 1;
  }
  for (const rf of remoteFiles || []) {
    if (!localFileMap.has(rf.path)) onlyRemoteFiles.push({ path: rf.path, size: rf.size });
  }

  const localUsers = Array.isArray(localSummary.users) ? localSummary.users : [];
  const remoteUsers = Array.isArray(remoteSummary.users) ? remoteSummary.users : [];
  const localUserByKey = new Map(localUsers.map(u => [String(u.username || '').toLowerCase(), u]));
  const remoteUserByKey = new Map(remoteUsers.map(u => [String(u.username || '').toLowerCase(), u]));
  const onlyLocalUsers = [];
  const onlyRemoteUsers = [];
  const changedUsers = [];

  for (const lu of localUsers) {
    const key = String(lu.username || '').toLowerCase();
    const ru = remoteUserByKey.get(key);
    if (!ru) {
      onlyLocalUsers.push({ username: lu.username, display_name: lu.display_name, role_key: lu.role_key, active: lu.active });
      continue;
    }
    const reasons = [];
    if (lu.id && ru.id && lu.id !== ru.id) {
      reasons.push('同名账号但底层身份不同（覆盖后该账号密码将以所选端为准，另一端原会话需重新登录）');
    } else if (lu.session_version !== ru.session_version) {
      reasons.push('密码或安全状态已变更');
    }
    if (lu.role_key !== ru.role_key) {
      reasons.push(`角色：${ROLE_LABEL[lu.role_key] || lu.role_key} vs ${ROLE_LABEL[ru.role_key] || ru.role_key}`);
    }
    if (lu.active !== ru.active) {
      reasons.push(`状态：${lu.active ? '启用' : '停用'} vs ${ru.active ? '启用' : '停用'}`);
    }
    if (lu.data_scope !== ru.data_scope || lu.scope_subsidiary !== ru.scope_subsidiary || lu.scope_department !== ru.scope_department) {
      reasons.push('数据范围设置不同');
    }
    if (reasons.length > 0) {
      changedUsers.push({ username: lu.username, display_name: lu.display_name, role_key: lu.role_key, reasons });
    }
  }
  for (const ru of remoteUsers) {
    const key = String(ru.username || '').toLowerCase();
    if (!localUserByKey.has(key)) {
      onlyRemoteUsers.push({ username: ru.username, display_name: ru.display_name, role_key: ru.role_key, active: ru.active });
    }
  }

  return {
    cases: {
      only_local: onlyLocalCases,
      only_remote: onlyRemoteCases,
      changed: changedCases,
      same_count: sameCases,
    },
    files: {
      only_local: onlyLocalFiles,
      only_remote: onlyRemoteFiles,
      changed: changedFiles,
      same_count: sameFiles,
    },
    users: {
      has_diff: onlyLocalUsers.length > 0 || onlyRemoteUsers.length > 0 || changedUsers.length > 0,
      only_local: onlyLocalUsers,
      only_remote: onlyRemoteUsers,
      changed: changedUsers,
      local_count: localUsers.filter(u => u.active).length || (localSummary.users_count ?? 0),
      remote_count: remoteUsers.filter(u => u.active).length || (remoteSummary.users_count ?? 0),
    },
  };
}

export async function createCleanDbSnapshot(outputPath) {
  const target = path.resolve(outputPath);
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  const source = new Database(getDbPath(), { readonly: true, fileMustExist: true });
  try {
    await source.backup(target);
  } finally {
    source.close();
  }
  const snap = new Database(target, { fileMustExist: true });
  try {
    snap.pragma('trusted_schema = OFF');
    snap.pragma('foreign_keys = ON');
    snap.pragma('journal_mode = DELETE');
    snap.pragma('secure_delete = ON');
    snap.transaction(() => {
      snap.exec('DELETE FROM sessions; DELETE FROM user_sessions; DELETE FROM data_transfer_jobs;');
    }).immediate();
    if (snap.pragma('integrity_check', { simple: true }) !== 'ok' || snap.pragma('foreign_key_check').length > 0) {
      throw syncError(500, 'snapshot_integrity_failed', '数据库快照完整性校验失败');
    }
  } finally {
    snap.close();
  }
  const fd = fs.openSync(target, 'r+');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  const { size, sha256 } = await hashFile(target);
  return { path: target, size, sha256 };
}

function defaultServerState() {
  return {
    format: 1,
    revision: 0,
    initialized: false,
    updated_at: null,
    updated_by: null,
    source: null,
    last_files_digest: null,
    sync_tokens: [],
    history: [],
  };
}

function defaultDesktopConfig() {
  return {
    format: 1,
    enabled: false,
    auto_sync: true,
    debounce_ms: DEFAULT_DEBOUNCE_MS,
    server_url: '',
    token_encrypted: '',
    token_preview: '',
    device_id: crypto.randomUUID(),
    base_revision: 0,
    base_files_digest: null,
    local_dirty: false,
    local_dirty_at: null,
    local_dirty_actor: null,
    local_dirty_summary: '',
    last_sync_at: null,
    last_sync_direction: null,
    last_sync_result: null,
    last_error: null,
    conflict: null,
    history: [],
  };
}

export function createSyncService({
  env = process.env,
  isRemoteServer = false,
  fetchImpl = globalThis.fetch,
} = {}) {
  const dbPath = getDbPath();
  const dataDir = path.dirname(dbPath);
  const filesRoot = env.ANJIAN_FILES_ROOT ? path.resolve(env.ANJIAN_FILES_ROOT) : path.join(dataDir, 'files');
  const serverStatePath = path.join(dataDir, 'sync-server-state.json');
  const desktopConfigPath = path.join(dataDir, 'sync-config.json');
  const stagingRoot = path.join(dataDir, 'sync-staging');
  const blobsDir = path.join(stagingRoot, 'blobs');
  const snapshotsDir = path.join(stagingRoot, 'snapshots');
  const archiveRoot = path.join(dataDir, 'sync-archive');

  let busy = false;
  let closing = false;
  let activePromise = null;
  let debounceTimer = null;

  function loadServerState() {
    const raw = readJsonOrNull(serverStatePath);
    return raw ? { ...defaultServerState(), ...raw } : defaultServerState();
  }

  function saveServerState(state) {
    state.history = (state.history || []).slice(0, MAX_HISTORY);
    writeJsonAtomic(serverStatePath, state);
    return state;
  }

  function loadDesktopConfig() {
    const raw = readJsonOrNull(desktopConfigPath);
    return raw ? { ...defaultDesktopConfig(), ...raw } : defaultDesktopConfig();
  }

  function saveDesktopConfig(cfg) {
    cfg.history = (cfg.history || []).slice(0, MAX_HISTORY);
    writeJsonAtomic(desktopConfigPath, cfg);
    return cfg;
  }

  function decryptDesktopToken(cfg) {
    if (!cfg.token_encrypted) return '';
    try {
      return decryptSecret(cfg.token_encrypted, resolveMasterKey(env));
    } catch {
      return '';
    }
  }

  function pruneOldArchives() {
    if (!fs.existsSync(archiveRoot)) return;
    const dirs = fs.readdirSync(archiveRoot, { withFileTypes: true })
      .filter(d => d.isDirectory())
      .map(d => ({ name: d.name, full: path.join(archiveRoot, d.name) }))
      .sort((a, b) => (a.name < b.name ? 1 : -1)); // 最新在前
    for (const stale of dirs.slice(MAX_ARCHIVES)) {
      try { fs.rmSync(stale.full, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }

  function listArchives() {
    if (!fs.existsSync(archiveRoot)) return [];
    const dirs = fs.readdirSync(archiveRoot, { withFileTypes: true })
      .filter(d => d.isDirectory())
      .map(d => {
        const full = path.join(archiveRoot, d.name);
        const meta = readJsonOrNull(path.join(full, 'meta.json')) || {};
        return {
          id: d.name,
          path: full,
          reason: meta.reason || 'sync',
          created_at: meta.created_at || null,
          revision: meta.revision ?? null,
          cases_count: meta.cases_count ?? null,
          archived_files: meta.archived_files ?? 0,
        };
      })
      .sort((a, b) => (a.id < b.id ? 1 : -1));
    return dirs.slice(0, MAX_ARCHIVES);
  }

  function cleanupStaging() {
    const cutoff = Date.now() - SNAPSHOT_TTL_MS;
    for (const dir of [snapshotsDir, blobsDir]) {
      if (!fs.existsSync(dir)) continue;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        try {
          const stat = fs.lstatSync(full);
          if (stat.mtimeMs < cutoff) {
            fs.rmSync(full, { recursive: true, force: true });
          }
        } catch { /* ignore */ }
      }
    }
  }

  async function archiveBeforeOverwrite({ reason, revision = null, oldFilesToSave = [] }) {
    const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
    const dirName = `${stamp}-${reason}-${crypto.randomBytes(3).toString('hex')}`;
    const targetDir = path.join(archiveRoot, dirName);
    fs.mkdirSync(targetDir, { recursive: true, mode: 0o700 });
    const summary = collectDbSummary();
    await createCleanDbSnapshot(path.join(targetDir, 'anjian.db'));

    let archivedFiles = 0;
    for (const relPath of oldFilesToSave) {
      const src = ensureNoSymlinkPath(filesRoot, relPath);
      if (!fs.existsSync(src)) continue;
      const dst = path.join(targetDir, 'files', relPath);
      fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
      fs.copyFileSync(src, dst);
      archivedFiles += 1;
    }

    writeJsonAtomic(path.join(targetDir, 'meta.json'), {
      format: 1,
      reason,
      created_at: new Date().toISOString(),
      revision,
      cases_count: summary.cases_count,
      attachments_count: summary.attachments_count,
      archived_files: archivedFiles,
    });
    pruneOldArchives();
    return targetDir;
  }

  function applyFilesDiff({ currentInventory, targetFiles, sourcePathByHash }) {
    fs.mkdirSync(filesRoot, { recursive: true, mode: 0o700 });
    const currentByPath = new Map(currentInventory.files.map(f => [f.path, f]));
    const targetByPath = new Map(targetFiles.map(f => [f.path, f]));

    // 1) 写入新增或内容变化的附件（同目录原子临时文件 + rename）
    for (const target of targetFiles) {
      const existing = currentByPath.get(target.path);
      if (existing && existing.sha256 === target.sha256 && existing.size === target.size) {
        continue;
      }
      const sourcePath = sourcePathByHash.get(target.sha256);
      if (!sourcePath || !fs.existsSync(sourcePath)) {
        throw syncError(400, 'missing_blob', `缺少附件内容块：${target.path}`);
      }
      const dest = ensureNoSymlinkPath(filesRoot, target.path);
      fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
      const tmp = path.join(path.dirname(dest), `.anjian-sync-tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
      fs.copyFileSync(sourcePath, tmp);
      const fd = fs.openSync(tmp, 'r+');
      try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, dest);
    }

    // 2) 删除目标清单中不再存在的附件并清理空目录
    for (const existing of currentInventory.files) {
      if (targetByPath.has(existing.path)) continue;
      const dest = ensureNoSymlinkPath(filesRoot, existing.path);
      try { fs.unlinkSync(dest); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      removeEmptyParentDirs(filesRoot, dest);
    }
  }

  async function withLock(work) {
    if (closing) throw syncError(409, 'closing', '服务正在关闭');
    if (busy) throw syncError(409, 'sync_busy', '已有同步任务正在进行，请稍候');
    busy = true;
    const promise = Promise.resolve().then(work);
    activePromise = promise;
    try {
      return await promise;
    } finally {
      busy = false;
      activePromise = null;
    }
  }

  // ── 服务端：同步令牌管理 ──────────────────────────────────────────

  function createSyncToken(label, actor) {
    const cleanLabel = String(label || '桌面端设备').trim().slice(0, 60) || '桌面端设备';
    const rawToken = 'anjuan_sync_' + crypto.randomBytes(32).toString('hex');
    const tokenHash = sha256Text(rawToken);
    const id = crypto.randomUUID();
    const state = loadServerState();
    const record = {
      id,
      label: cleanLabel,
      token_hash: tokenHash,
      preview: maskSecret(rawToken),
      created_by: actor || 'admin',
      created_at: new Date().toISOString(),
      last_used_at: null,
    };
    state.sync_tokens = [record, ...(state.sync_tokens || [])].slice(0, 20);
    saveServerState(state);
    try { audit(actor || 'admin', 'sync_token_create', 'sync', null, `${cleanLabel} (${id})`); } catch { /* ignore */ }
    return {
      token: rawToken,
      record: { id: record.id, label: record.label, preview: record.preview, created_at: record.created_at, last_used_at: record.last_used_at },
    };
  }

  function listSyncTokens() {
    const state = loadServerState();
    return (state.sync_tokens || []).map(t => ({
      id: t.id,
      label: t.label,
      preview: t.preview || '…',
      created_by: t.created_by,
      created_at: t.created_at,
      last_used_at: t.last_used_at,
    }));
  }

  function revokeSyncToken(id, actor) {
    const state = loadServerState();
    const before = (state.sync_tokens || []).length;
    state.sync_tokens = (state.sync_tokens || []).filter(t => t.id !== id);
    if (state.sync_tokens.length === before) {
      throw syncError(404, 'sync_token_not_found', '未找到该同步令牌');
    }
    saveServerState(state);
    try { audit(actor || 'admin', 'sync_token_revoke', 'sync', null, id); } catch { /* ignore */ }
    return { ok: true };
  }

  function authenticateSyncToken(rawToken) {
    if (typeof rawToken !== 'string' || !rawToken.startsWith('anjuan_sync_') || rawToken.length < 32) {
      return null;
    }
    const candidateHash = sha256Text(rawToken);
    const state = loadServerState();
    const matched = (state.sync_tokens || []).find(t => timingSafeHexEqual(t.token_hash, candidateHash));
    if (!matched) return null;
    matched.last_used_at = new Date().toISOString();
    saveServerState(state);
    return { id: matched.id, label: matched.label };
  }

  // ── 服务端：状态检测 / Blob 接收 / Push / Pull 快照 ───────────────

  async function getServerProtocolStatus() {
    cleanupStaging();
    const state = loadServerState();
    const inventory = await scanFilesInventory(filesRoot);
    const summary = collectDbSummary();

    // 若服务器端手工变动了案件夹文件，自动递增服务端 revision，避免静默覆盖手工文件。
    if (state.initialized && state.last_files_digest && state.last_files_digest !== inventory.digest) {
      state.revision += 1;
      state.source = 'server';
      state.updated_at = new Date().toISOString();
      state.updated_by = '服务器文件系统';
      state.last_files_digest = inventory.digest;
      saveServerState(state);
    }

    return {
      ok: true,
      app_version: PACKAGE_VERSION,
      revision: state.revision,
      initialized: state.initialized,
      updated_at: state.updated_at || summary.latest_audit_at,
      updated_by: state.updated_by || summary.latest_audit_actor || '系统',
      source: state.source || 'server',
      files_digest: inventory.digest,
      files: inventory.files,
      summary,
    };
  }

  async function checkAvailableBlobs(hashes) {
    if (!Array.isArray(hashes) || hashes.length > 5000) {
      throw syncError(400, 'invalid_hashes', '哈希清单格式不正确');
    }
    const inventory = await scanFilesInventory(filesRoot);
    const existingHashes = new Set(inventory.files.map(f => f.sha256));
    const present = [];
    for (const h of hashes) {
      if (typeof h !== 'string' || !SHA256_RE.test(h)) continue;
      if (existingHashes.has(h) || fs.existsSync(path.join(blobsDir, h))) {
        present.push(h);
      }
    }
    return { present };
  }

  async function receiveBlob(sha256, readableStream) {
    if (!SHA256_RE.test(String(sha256 || ''))) {
      throw syncError(400, 'invalid_sha256', 'SHA-256 格式无效');
    }
    fs.mkdirSync(blobsDir, { recursive: true, mode: 0o700 });
    const finalPath = path.join(blobsDir, sha256);
    if (fs.existsSync(finalPath)) {
      // 消耗掉请求体以避免连接重置
      for await (const _chunk of readableStream) { /* drain */ }
      return { ok: true, sha256, deduplicated: true };
    }
    const tmpPath = path.join(blobsDir, `.tmp-${sha256}-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
    const hash = crypto.createHash('sha256');
    let bytes = 0;
    const out = fs.createWriteStream(tmpPath, { mode: 0o600 });
    try {
      for await (const chunk of readableStream) {
        bytes += chunk.length;
        if (bytes > MAX_BLOB_BYTES) {
          throw syncError(413, 'blob_too_large', '单个文件超过 256MB 同步上限');
        }
        hash.update(chunk);
        if (!out.write(chunk)) {
          await new Promise(resolve => out.once('drain', resolve));
        }
      }
      await new Promise((resolve, reject) => {
        out.end(err => (err ? reject(err) : resolve()));
      });
      const actual = hash.digest('hex');
      if (actual !== sha256) {
        throw syncError(400, 'checksum_mismatch', '上传文件校验和不一致');
      }
      fs.renameSync(tmpPath, finalPath);
      return { ok: true, sha256, size: bytes };
    } catch (error) {
      out.destroy();
      try { fs.rmSync(tmpPath, { force: true }); } catch { /* ignore */ }
      throw error;
    }
  }

  async function applyServerPush({ baseRevision = 0, force = false, manifest, actorLabel = '桌面端' }) {
    return withLock(async () => {
      if (!manifest || typeof manifest !== 'object') {
        throw syncError(400, 'invalid_manifest', '缺少同步清单');
      }
      const dbSha = String(manifest.db_sha256 || '');
      if (!SHA256_RE.test(dbSha)) {
        throw syncError(400, 'invalid_manifest', '数据库快照校验和无效');
      }
      if (!Array.isArray(manifest.files) || manifest.files.length > 20000) {
        throw syncError(400, 'invalid_manifest', '附件清单格式无效');
      }

      const targetFiles = [];
      const seenPaths = new Set();
      for (const item of manifest.files) {
        const cleanPath = validateRelPath(item?.path);
        const key = cleanPath.toLowerCase();
        if (seenPaths.has(key)) throw syncError(400, 'duplicate_file_path', '附件清单中存在重复路径');
        seenPaths.add(key);
        if (!SHA256_RE.test(String(item?.sha256 || '')) || !Number.isSafeInteger(item?.size) || item.size < 0) {
          throw syncError(400, 'invalid_manifest', `附件元数据无效：${cleanPath}`);
        }
        targetFiles.push({ path: cleanPath, size: item.size, sha256: item.sha256 });
      }

      const state = loadServerState();
      const currentInventory = await scanFilesInventory(filesRoot);
      const currentSummary = collectDbSummary();

      if (state.initialized && state.last_files_digest && state.last_files_digest !== currentInventory.digest) {
        state.revision += 1;
        state.source = 'server';
        state.updated_at = new Date().toISOString();
        state.updated_by = '服务器文件系统';
        state.last_files_digest = currentInventory.digest;
        saveServerState(state);
      }

      // 冲突判定：
      // 1) 未初始化但服务端已有真实案件且非强制覆盖 -> 冲突（保护服务端已有数据）
      // 2) 已初始化且 baseRevision !== state.revision 且非强制覆盖 -> 冲突（服务端期间被编辑过）
      if (!force) {
        const uninitializedHasData = !state.initialized && currentSummary.cases_count > 0;
        const revisionDiverged = state.initialized && Number(baseRevision) !== state.revision;
        if (uninitializedHasData || revisionDiverged) {
          throw syncError(409, 'sync_conflict', '服务器端数据已发生变化，请先确认冲突处理方式', {
            server: {
              revision: state.revision,
              initialized: state.initialized,
              updated_at: state.updated_at || currentSummary.latest_audit_at,
              updated_by: state.updated_by || currentSummary.latest_audit_actor || '系统',
              source: state.source || 'server',
              files: currentInventory.files,
              summary: currentSummary,
            },
          });
        }
      }

      // 校验数据库快照与所有目标附件的 Blob 均就位
      const stagedDbPath = path.join(blobsDir, dbSha);
      if (!fs.existsSync(stagedDbPath)) {
        throw syncError(400, 'missing_db_blob', '缺少数据库快照内容块，请重新上传');
      }
      const existingByHash = new Map();
      for (const f of currentInventory.files) {
        existingByHash.set(f.sha256, ensureNoSymlinkPath(filesRoot, f.path));
      }
      const sourcePathByHash = new Map();
      for (const target of targetFiles) {
        const blobPath = path.join(blobsDir, target.sha256);
        if (fs.existsSync(blobPath)) {
          sourcePathByHash.set(target.sha256, blobPath);
        } else if (existingByHash.has(target.sha256)) {
          sourcePathByHash.set(target.sha256, existingByHash.get(target.sha256));
        } else {
          throw syncError(400, 'missing_blob', `服务器缺少附件内容块：${target.path}`);
        }
      }

      // 计算本次会被修改或删除的旧附件，随旧数据库一起自动归档
      const targetByPath = new Map(targetFiles.map(f => [f.path, f]));
      const oldFilesToSave = currentInventory.files
        .filter(f => {
          const next = targetByPath.get(f.path);
          return !next || next.sha256 !== f.sha256;
        })
        .map(f => f.path);

      const archivePath = await archiveBeforeOverwrite({
        reason: force ? 'conflict-desktop-wins' : 'before-desktop-push',
        revision: state.revision,
        oldFilesToSave,
      });

      // 先验证并热替换数据库（若新库不合法会提前抛错，不动现有附件），再同步案件夹差异文件
      replaceDatabaseFile(stagedDbPath);
      applyFilesDiff({ currentInventory, targetFiles, sourcePathByHash });

      const nextInventory = await scanFilesInventory(filesRoot);
      const nextRevision = Math.max(state.revision, Number(baseRevision) || 0) + 1;
      const now = new Date().toISOString();
      state.revision = nextRevision;
      state.initialized = true;
      state.updated_at = now;
      state.updated_by = actorLabel;
      state.source = 'desktop';
      state.last_files_digest = nextInventory.digest;
      state.history = [{
        at: now,
        direction: 'receive_push',
        revision: nextRevision,
        force: Boolean(force),
        actor: actorLabel,
        files_count: nextInventory.files.length,
        archive_path: archivePath,
      }, ...(state.history || [])];
      saveServerState(state);

      // 清理已消费的数据库快照 blob
      try { fs.rmSync(stagedDbPath, { force: true }); } catch { /* ignore */ }
      try { audit('system', 'sync_receive_push', 'sync', null, `rev=${nextRevision} by=${actorLabel}${force ? ' force' : ''}`); } catch { /* ignore */ }

      return {
        ok: true,
        revision: nextRevision,
        updated_at: now,
        files_digest: nextInventory.digest,
        archive_path: archivePath,
        summary: collectDbSummary(),
      };
    });
  }

  async function createServerPullSnapshot() {
    return withLock(async () => {
      cleanupStaging();
      const state = loadServerState();
      const inventory = await scanFilesInventory(filesRoot);
      if (state.initialized && state.last_files_digest && state.last_files_digest !== inventory.digest) {
        state.revision += 1;
        state.source = 'server';
        state.updated_at = new Date().toISOString();
        state.updated_by = '服务器文件系统';
        state.last_files_digest = inventory.digest;
        saveServerState(state);
      }
      const snapshotId = crypto.randomUUID();
      const snapDir = path.join(snapshotsDir, snapshotId);
      const snap = await createCleanDbSnapshot(path.join(snapDir, 'anjian.db'));
      return {
        ok: true,
        snapshot_id: snapshotId,
        revision: state.revision,
        initialized: state.initialized,
        db_sha256: snap.sha256,
        db_size: snap.size,
        files_digest: inventory.digest,
        files: inventory.files,
        summary: collectDbSummary(),
      };
    });
  }

  function resolveSnapshotDbPath(snapshotId) {
    if (!UUID_RE.test(String(snapshotId || ''))) {
      throw syncError(400, 'invalid_snapshot_id', '快照编号无效');
    }
    const target = path.join(snapshotsDir, snapshotId, 'anjian.db');
    if (!fs.existsSync(target) || fs.lstatSync(target).isSymbolicLink()) {
      throw syncError(404, 'snapshot_not_found', '快照已过期或不存在');
    }
    return target;
  }

  function resolveFileForDownload(relPath) {
    const clean = validateRelPath(relPath);
    const full = ensureNoSymlinkPath(filesRoot, clean);
    if (!fs.existsSync(full) || !fs.lstatSync(full).isFile()) {
      throw syncError(404, 'file_not_found', '未找到指定附件');
    }
    return { full, relPath: clean };
  }

  // ── 本地写操作追踪与防抖自动同步 ──────────────────────────────────

  function scheduleAutoSync() {
    if (closing || isRemoteServer) return;
    const cfg = loadDesktopConfig();
    if (!cfg.enabled || !cfg.auto_sync || cfg.conflict || !cfg.server_url || !cfg.token_encrypted) {
      return;
    }
    clearTimeout(debounceTimer);
    const delay = Math.min(MAX_DEBOUNCE_MS, Math.max(MIN_DEBOUNCE_MS, Number(cfg.debounce_ms) || DEFAULT_DEBOUNCE_MS));
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      if (closing || busy) return;
      syncNow({ trigger: 'auto' }).catch(error => {
        console.warn('[sync] auto sync failed:', error?.message || error);
      });
    }, delay);
    debounceTimer.unref?.();
  }

  function markLocalMutation({ actor = '用户', summary = '' } = {}) {
    if (busy) return; // 同步内部自身替换期间不重复打脏标
    const now = new Date().toISOString();

    // 若本实例作为服务端运行（或已有同步令牌），推进服务端版本号，让桌面端可准确检测服务端偶发编辑
    const srv = loadServerState();
    if (isRemoteServer || srv.initialized || (srv.sync_tokens && srv.sync_tokens.length > 0)) {
      srv.revision += 1;
      srv.initialized = true;
      srv.source = 'server';
      srv.updated_at = now;
      srv.updated_by = actor;
      saveServerState(srv);
    }

    // 桌面端侧：标记本地存在未同步变更，并按配置触发防抖自动同步
    const cfg = loadDesktopConfig();
    if (!isRemoteServer) {
      cfg.local_dirty = true;
      cfg.local_dirty_at = now;
      cfg.local_dirty_actor = actor;
      cfg.local_dirty_summary = String(summary || '').slice(0, 120);
      saveDesktopConfig(cfg);
      if (cfg.enabled && cfg.auto_sync && !cfg.conflict) {
        scheduleAutoSync();
      }
    }
  }

  // ── 桌面端：远端 HTTP 调用封装 ────────────────────────────────────

  async function remoteFetch(serverUrl, token, route, { method = 'GET', body, rawStream, contentType, timeoutMs } = {}) {
    const url = `${serverUrl}${route}`;
    const headers = {
      ...(token ? { 'X-Anjuan-Sync-Token': token } : {}),
    };
    const init = {
      method,
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs || (rawStream ? FETCH_BLOB_TIMEOUT_MS : FETCH_JSON_TIMEOUT_MS)),
    };
    if (rawStream) {
      headers['Content-Type'] = contentType || 'application/octet-stream';
      init.body = rawStream;
      init.duplex = 'half';
    } else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    let res;
    try {
      res = await fetchImpl(url, init);
    } catch (error) {
      throw syncError(502, 'remote_unreachable', `无法连接同步服务器（${error.message || '网络异常'}）`);
    }
    return res;
  }

  async function remoteJson(serverUrl, token, route, options = {}) {
    const res = await remoteFetch(serverUrl, token, route, options);
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    if (!res.ok) {
      throw syncError(res.status, data?.code || 'remote_error', data?.error || `服务器返回状态 ${res.status}`, data?.extra || data);
    }
    return data;
  }

  async function downloadStreamToFile(serverUrl, token, route, destPath, expectedSha256) {
    const res = await remoteFetch(serverUrl, token, route, { method: 'GET', timeoutMs: FETCH_BLOB_TIMEOUT_MS });
    if (!res.ok) {
      let msg = `下载失败（HTTP ${res.status}）`;
      try { const err = await res.json(); if (err?.error) msg = err.error; } catch { /* ignore */ }
      throw syncError(res.status, 'download_failed', msg);
    }
    fs.mkdirSync(path.dirname(destPath), { recursive: true, mode: 0o700 });
    const tmpPath = `${destPath}.dl-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    const hash = crypto.createHash('sha256');
    let bytes = 0;
    const out = fs.createWriteStream(tmpPath, { mode: 0o600 });
    try {
      const nodeStream = Readable.fromWeb(res.body);
      for await (const chunk of nodeStream) {
        bytes += chunk.length;
        if (bytes > MAX_BLOB_BYTES) throw syncError(413, 'blob_too_large', '下载文件超过大小限制');
        hash.update(chunk);
        if (!out.write(chunk)) await new Promise(resolve => out.once('drain', resolve));
      }
      await new Promise((resolve, reject) => out.end(err => (err ? reject(err) : resolve())));
      const actual = hash.digest('hex');
      if (expectedSha256 && actual !== expectedSha256) {
        throw syncError(502, 'checksum_mismatch', '下载文件校验和不一致，已中止替换');
      }
      fs.renameSync(tmpPath, destPath);
      return { size: bytes, sha256: actual };
    } catch (error) {
      out.destroy();
      try { fs.rmSync(tmpPath, { force: true }); } catch { /* ignore */ }
      throw error;
    }
  }

  // ── 桌面端：配对 / 配置 / 立即同步 / 冲突裁决 ────────────────────

  async function pairWithServer({ serverUrl, username, password, label, actor }) {
    const normalized = normalizeServerUrl(serverUrl);
    if (!username || !password) {
      throw syncError(400, 'missing_credentials', '请填写服务器管理员账号和密码');
    }
    const result = await remoteJson(normalized, null, '/api/sync/pair', {
      method: 'POST',
      body: { username: String(username).trim(), password: String(password), label: String(label || '桌面端').trim() },
    });
    if (!result?.token || !result.token.startsWith('anjuan_sync_')) {
      throw syncError(502, 'pair_failed', '服务器未返回有效同步令牌');
    }
    const cfg = loadDesktopConfig();
    const prevUrl = cfg.server_url;
    cfg.server_url = normalized;
    cfg.token_encrypted = encryptSecret(result.token, resolveMasterKey(env));
    cfg.token_preview = maskSecret(result.token);
    cfg.enabled = true;
    cfg.last_error = null;
    // 若配对到新服务器地址，重置基线以便首次同步按安全检测走
    if (cfg.base_revision && prevUrl && prevUrl !== normalized) {
      cfg.base_revision = 0;
      cfg.conflict = null;
    }
    saveDesktopConfig(cfg);
    try { audit(actor || 'admin', 'sync_pair', 'sync', null, normalized); } catch { /* ignore */ }
    return getUiState();
  }

  function saveDesktopSettings({ enabled, auto_sync, debounce_ms, server_url, sync_token, actor }) {
    const cfg = loadDesktopConfig();
    const prevUrl = cfg.server_url;
    if (server_url !== undefined) {
      cfg.server_url = String(server_url).trim() ? normalizeServerUrl(server_url) : '';
      if (cfg.server_url && prevUrl && cfg.server_url !== prevUrl) {
        cfg.base_revision = 0;
        cfg.conflict = null;
      }
    }
    if (typeof sync_token === 'string' && sync_token.trim()) {
      const cleanToken = sync_token.trim();
      if (!cleanToken.startsWith('anjuan_sync_') || cleanToken.length < 32) {
        throw syncError(400, 'invalid_sync_token', '同步令牌格式不正确（须以 anjuan_sync_ 开头）');
      }
      cfg.token_encrypted = encryptSecret(cleanToken, resolveMasterKey(env));
      cfg.token_preview = maskSecret(cleanToken);
    }
    if (auto_sync !== undefined) cfg.auto_sync = Boolean(auto_sync);
    if (debounce_ms !== undefined) {
      const ms = Number(debounce_ms);
      if (!Number.isFinite(ms) || ms < MIN_DEBOUNCE_MS || ms > MAX_DEBOUNCE_MS) {
        throw syncError(400, 'invalid_debounce', '自动同步防抖时间须在 3 秒到 300 秒之间');
      }
      cfg.debounce_ms = Math.round(ms);
    }
    if (enabled !== undefined) {
      const nextEnabled = Boolean(enabled);
      if (nextEnabled && (!cfg.server_url || !cfg.token_encrypted)) {
        throw syncError(400, 'sync_not_configured', '启用同步前请先配置服务器地址并完成配对或填写同步令牌');
      }
      cfg.enabled = nextEnabled;
      if (!nextEnabled) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
    }
    cfg.last_error = null;
    saveDesktopConfig(cfg);
    try { audit(actor || 'admin', 'sync_config_update', 'sync', null, `enabled=${cfg.enabled} auto=${cfg.auto_sync}`); } catch { /* ignore */ }
    if (cfg.enabled && cfg.auto_sync && cfg.local_dirty && !cfg.conflict) {
      scheduleAutoSync();
    }
    return getUiState();
  }

  async function executePush({ cfg, token, localInventory, force = false, trigger = 'manual', actor = '管理员' }) {
    // 1) 生成本地一致性 DB 快照
    const tmpDir = path.join(stagingRoot, 'push-' + crypto.randomUUID());
    fs.mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
    try {
      const dbSnap = await createCleanDbSnapshot(path.join(tmpDir, 'anjian.db'));

      // 2) 批量询问服务器哪些附件哈希已存在（实现同哈希秒传，0 字节重传）
      const allHashes = [...new Set([dbSnap.sha256, ...localInventory.files.map(f => f.sha256)])];
      const checkRes = await remoteJson(cfg.server_url, token, '/api/sync/blobs/check', {
        method: 'POST',
        body: { hashes: allHashes },
      });
      const presentSet = new Set(checkRes.present || []);

      // 3) 仅流式上传缺失的附件
      let uploadedFiles = 0;
      const uploadedHashes = new Set();
      for (const file of localInventory.files) {
        if (presentSet.has(file.sha256) || uploadedHashes.has(file.sha256)) continue;
        const full = ensureNoSymlinkPath(filesRoot, file.path);
        const res = await remoteFetch(cfg.server_url, token, `/api/sync/blobs/${file.sha256}`, {
          method: 'PUT',
          rawStream: Readable.toWeb(fs.createReadStream(full)),
        });
        if (!res.ok) {
          let msg = `上传附件失败：${file.path}`;
          try { const err = await res.json(); if (err?.error) msg = err.error; } catch { /* ignore */ }
          throw syncError(res.status, 'upload_blob_failed', msg);
        }
        uploadedHashes.add(file.sha256);
        uploadedFiles += 1;
      }

      // 4) 流式上传数据库快照
      if (!presentSet.has(dbSnap.sha256)) {
        const res = await remoteFetch(cfg.server_url, token, `/api/sync/blobs/${dbSnap.sha256}`, {
          method: 'PUT',
          rawStream: Readable.toWeb(fs.createReadStream(dbSnap.path)),
        });
        if (!res.ok) {
          let msg = '上传数据库快照失败';
          try { const err = await res.json(); if (err?.error) msg = err.error; } catch { /* ignore */ }
          throw syncError(res.status, 'upload_db_failed', msg);
        }
      }

      // 5) 原子提交推送
      const pushRes = await remoteJson(cfg.server_url, token, '/api/sync/push', {
        method: 'POST',
        body: {
          base_revision: cfg.base_revision,
          force,
          actor_label: actor,
          manifest: {
            db_sha256: dbSnap.sha256,
            db_size: dbSnap.size,
            files: localInventory.files,
            device_id: cfg.device_id,
          },
        },
      });

      const now = new Date().toISOString();
      cfg.base_revision = pushRes.revision;
      cfg.base_files_digest = localInventory.digest;
      cfg.local_dirty = false;
      cfg.local_dirty_at = null;
      cfg.local_dirty_summary = '';
      cfg.conflict = null;
      cfg.last_sync_at = now;
      cfg.last_sync_direction = 'push';
      cfg.last_sync_result = 'ok';
      cfg.last_error = null;
      cfg.history = [{
        at: now,
        trigger,
        direction: force ? 'resolve_use_desktop' : 'push',
        revision: pushRes.revision,
        uploaded_files: uploadedFiles,
        total_files: localInventory.files.length,
        server_archive: pushRes.archive_path || null,
      }, ...(cfg.history || [])];
      saveDesktopConfig(cfg);
      return {
        status: 'pushed',
        direction: 'push',
        revision: pushRes.revision,
        uploaded_files: uploadedFiles,
        total_files: localInventory.files.length,
        server_archive: pushRes.archive_path || null,
      };
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }

  async function executePull({ cfg, token, localInventory, force = false, trigger = 'manual' }) {
    const tmpDir = path.join(stagingRoot, 'pull-' + crypto.randomUUID());
    fs.mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
    try {
      const snap = await remoteJson(cfg.server_url, token, '/api/sync/snapshot', { method: 'POST', body: {} });
      const downloadedDb = path.join(tmpDir, 'anjian.db');
      await downloadStreamToFile(cfg.server_url, token, `/api/sync/snapshots/${snap.snapshot_id}/db`, downloadedDb, snap.db_sha256);

      // 计算附件差量：仅下载本地不存在相同哈希的附件
      const localByHash = new Map();
      for (const f of localInventory.files) {
        localByHash.set(f.sha256, ensureNoSymlinkPath(filesRoot, f.path));
      }
      const sourcePathByHash = new Map();
      let downloadedFiles = 0;
      for (const remoteFile of snap.files || []) {
        const cleanPath = validateRelPath(remoteFile.path);
        if (localByHash.has(remoteFile.sha256)) {
          sourcePathByHash.set(remoteFile.sha256, localByHash.get(remoteFile.sha256));
          continue;
        }
        if (sourcePathByHash.has(remoteFile.sha256)) continue;
        const dlPath = path.join(tmpDir, 'blobs', remoteFile.sha256);
        const query = `?path=${encodeURIComponent(cleanPath)}`;
        await downloadStreamToFile(cfg.server_url, token, `/api/sync/files${query}`, dlPath, remoteFile.sha256);
        sourcePathByHash.set(remoteFile.sha256, dlPath);
        downloadedFiles += 1;
      }

      // 归档本机旧库和将被覆盖/删除的本地旧附件
      const targetByPath = new Map((snap.files || []).map(f => [validateRelPath(f.path), f]));
      const oldFilesToSave = localInventory.files
        .filter(f => {
          const next = targetByPath.get(f.path);
          return !next || next.sha256 !== f.sha256;
        })
        .map(f => f.path);

      const archivePath = await archiveBeforeOverwrite({
        reason: force ? 'conflict-server-wins' : 'before-server-pull',
        revision: cfg.base_revision,
        oldFilesToSave,
      });

      // 先校验并热替换本地数据库，再同步案件夹差异文件
      replaceDatabaseFile(downloadedDb);
      applyFilesDiff({
        currentInventory: localInventory,
        targetFiles: (snap.files || []).map(f => ({ path: validateRelPath(f.path), size: f.size, sha256: f.sha256 })),
        sourcePathByHash,
      });

      const nextInventory = await scanFilesInventory(filesRoot);
      const now = new Date().toISOString();
      cfg.base_revision = snap.revision;
      cfg.base_files_digest = nextInventory.digest;
      cfg.local_dirty = false;
      cfg.local_dirty_at = null;
      cfg.local_dirty_summary = '';
      cfg.conflict = null;
      cfg.last_sync_at = now;
      cfg.last_sync_direction = 'pull';
      cfg.last_sync_result = 'ok';
      cfg.last_error = null;
      cfg.history = [{
        at: now,
        trigger,
        direction: force ? 'resolve_use_server' : 'pull',
        revision: snap.revision,
        downloaded_files: downloadedFiles,
        total_files: nextInventory.files.length,
        local_archive: archivePath,
      }, ...(cfg.history || [])];
      saveDesktopConfig(cfg);
      return {
        status: 'pulled',
        direction: 'pull',
        revision: snap.revision,
        downloaded_files: downloadedFiles,
        total_files: nextInventory.files.length,
        local_archive: archivePath,
      };
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }

  async function syncNow({ trigger = 'manual', resolution = null, actor = '管理员' } = {}) {
    return withLock(async () => {
      clearTimeout(debounceTimer);
      debounceTimer = null;
      const cfg = loadDesktopConfig();
      if (!cfg.enabled && trigger === 'auto') {
        return { status: 'disabled' };
      }
      if (!cfg.server_url || !cfg.token_encrypted) {
        throw syncError(400, 'sync_not_configured', '尚未配置服务器地址或同步令牌');
      }
      const token = decryptDesktopToken(cfg);
      if (!token) {
        throw syncError(400, 'sync_token_unreadable', '同步令牌解密失败，请重新配对或填写令牌');
      }

      try {
        const localInventory = await scanFilesInventory(filesRoot);
        const localSummary = collectDbSummary();

        // 若用户在桌面文件管理器中手工改动了案件夹，补标本地有变更
        if (cfg.base_files_digest && cfg.base_files_digest !== localInventory.digest && !cfg.local_dirty) {
          cfg.local_dirty = true;
          cfg.local_dirty_at = new Date().toISOString();
          cfg.local_dirty_actor = '本机文件系统';
          cfg.local_dirty_summary = '案件夹文件发生变更';
          saveDesktopConfig(cfg);
        }

        // 明确人工裁决分支
        if (resolution === 'use_desktop') {
          return await executePush({ cfg, token, localInventory, force: true, trigger: 'resolve', actor });
        }
        if (resolution === 'use_server') {
          return await executePull({ cfg, token, localInventory, force: true, trigger: 'resolve' });
        }

        const remote = await remoteJson(cfg.server_url, token, '/api/sync/status', { method: 'GET' });
        const remoteCases = remote.summary?.cases_count ?? 0;
        const localCases = localSummary.cases_count ?? 0;

        // 决策 1：全新空服务器（未初始化且无案件）-> 直接将桌面端数据初始化推送至服务器
        if (!remote.initialized && remoteCases === 0) {
          return await executePush({ cfg, token, localInventory, force: false, trigger, actor });
        }

        // 决策 2：未初始化但服务器已有案件、桌面端也有案件 -> 首次冲突，交由人工裁决
        if (!remote.initialized && remoteCases > 0 && localCases > 0) {
          const conflict = buildConflictObject({ cfg, localSummary, localInventory, remote });
          cfg.conflict = conflict;
          cfg.last_sync_result = 'conflict';
          cfg.last_error = '桌面端与服务器端均已有数据，请人工选择以哪一端为准';
          saveDesktopConfig(cfg);
          return { status: 'conflict', conflict };
        }

        // 决策 3：未初始化但桌面端为空、服务器已有数据 -> 拉取服务器数据
        if (!remote.initialized && remoteCases > 0 && localCases === 0) {
          return await executePull({ cfg, token, localInventory, force: false, trigger });
        }

        // 以下均为服务器已初始化场景
        const serverAdvanced = remote.revision > cfg.base_revision;
        const localChanged = Boolean(cfg.local_dirty) || cfg.base_revision === 0;

        // 决策 4：新桌面端（base_revision === 0）且本机无业务案件 -> 直接拉取服务端最新数据
        if (cfg.base_revision === 0 && localCases === 0 && localInventory.files.length === 0) {
          return await executePull({ cfg, token, localInventory, force: false, trigger });
        }

        // 决策 5：双端均有改动 -> 冲突！停止自动同步并保留完整对比信息等待人工裁决
        if (serverAdvanced && localChanged) {
          const conflict = buildConflictObject({ cfg, localSummary, localInventory, remote });
          cfg.conflict = conflict;
          cfg.last_sync_result = 'conflict';
          cfg.last_error = '桌面端与服务器端均有未同步的修改，请人工选择保留版本（另一端将自动归档备份）';
          saveDesktopConfig(cfg);
          return { status: 'conflict', conflict };
        }

        // 决策 6：仅服务器更新（例如手机/网页端偶发编辑过）-> 拉取服务器最新数据到桌面端
        if (serverAdvanced && !localChanged) {
          return await executePull({ cfg, token, localInventory, force: false, trigger });
        }

        // 决策 7：仅桌面端有改动（99% 日常场景）-> 推送桌面端快照与差量附件至服务器
        if (!serverAdvanced && localChanged) {
          try {
            return await executePush({ cfg, token, localInventory, force: false, trigger, actor });
          } catch (error) {
            if (error.status === 409 && error.code === 'sync_conflict') {
              const latestRemote = error.extra?.server || remote;
              const conflict = buildConflictObject({ cfg, localSummary, localInventory, remote: latestRemote });
              cfg.conflict = conflict;
              cfg.last_sync_result = 'conflict';
              cfg.last_error = '推送期间服务器端出现并发修改，请人工确认覆盖方向';
              saveDesktopConfig(cfg);
              return { status: 'conflict', conflict };
            }
            throw error;
          }
        }

        // 决策 8：两边均无变化 -> 已是最新
        const now = new Date().toISOString();
        cfg.last_sync_at = now;
        cfg.last_sync_direction = 'none';
        cfg.last_sync_result = 'up_to_date';
        cfg.last_error = null;
        cfg.conflict = null;
        saveDesktopConfig(cfg);
        return { status: 'up_to_date', revision: remote.revision };
      } catch (error) {
        const latest = loadDesktopConfig();
        latest.last_error = error.message || '同步失败';
        latest.last_sync_result = 'error';
        saveDesktopConfig(latest);
        throw error;
      }
    });
  }

  function buildConflictObject({ cfg, localSummary, localInventory, remote }) {
    const remoteFiles = Array.isArray(remote.files) ? remote.files : [];
    const diff = computeSyncDiff({
      localSummary,
      localFiles: localInventory.files || [],
      remoteSummary: remote.summary || {},
      remoteFiles,
    });
    return {
      detected_at: new Date().toISOString(),
      diff,
      local: {
        base_revision: cfg.base_revision,
        updated_at: cfg.local_dirty_at || localSummary.latest_audit_at,
        updated_by: cfg.local_dirty_actor || localSummary.latest_audit_actor || '桌面端',
        summary_text: cfg.local_dirty_summary || '',
        cases_count: localSummary.cases_count,
        active_cases: localSummary.active_cases,
        users_count: localSummary.users_count ?? 0,
        files_count: localInventory.files.length,
        recent_audits: localSummary.recent_audits || [],
      },
      remote: {
        revision: remote.revision ?? 0,
        initialized: Boolean(remote.initialized),
        updated_at: remote.updated_at || remote.summary?.latest_audit_at || null,
        updated_by: remote.updated_by || remote.summary?.latest_audit_actor || '服务器端',
        cases_count: remote.summary?.cases_count ?? 0,
        active_cases: remote.summary?.active_cases ?? 0,
        users_count: remote.summary?.users_count ?? 0,
        files_count: Array.isArray(remote.files) ? remote.files.length : (remote.summary?.attachments_count ?? 0),
        recent_audits: remote.summary?.recent_audits || [],
      },
    };
  }

  function getUiState() {
    const cfg = loadDesktopConfig();
    const srv = loadServerState();
    return {
      mode: isRemoteServer ? 'server' : 'desktop',
      busy,
      desktop: {
        enabled: Boolean(cfg.enabled),
        auto_sync: Boolean(cfg.auto_sync),
        debounce_ms: cfg.debounce_ms || DEFAULT_DEBOUNCE_MS,
        server_url: cfg.server_url || '',
        has_token: Boolean(cfg.token_encrypted),
        token_preview: cfg.token_preview || '',
        base_revision: cfg.base_revision || 0,
        local_dirty: Boolean(cfg.local_dirty),
        local_dirty_at: cfg.local_dirty_at || null,
        local_dirty_actor: cfg.local_dirty_actor || null,
        local_dirty_summary: cfg.local_dirty_summary || '',
        last_sync_at: cfg.last_sync_at || null,
        last_sync_direction: cfg.last_sync_direction || null,
        last_sync_result: cfg.last_sync_result || null,
        last_error: cfg.last_error || null,
        conflict: cfg.conflict || null,
        history: (cfg.history || []).slice(0, 15),
      },
      server: {
        revision: srv.revision || 0,
        initialized: Boolean(srv.initialized),
        updated_at: srv.updated_at || null,
        updated_by: srv.updated_by || null,
        source: srv.source || null,
        tokens: listSyncTokens(),
        history: (srv.history || []).slice(0, 15),
      },
      archives: listArchives(),
    };
  }

  async function stop() {
    closing = true;
    clearTimeout(debounceTimer);
    debounceTimer = null;
    if (!activePromise) return;
    let timer;
    try {
      await Promise.race([activePromise, new Promise(resolve => { timer = setTimeout(resolve, 4000); })]);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    isBusy: () => busy,
    getUiState,
    // 服务端能力
    createSyncToken,
    listSyncTokens,
    revokeSyncToken,
    authenticateSyncToken,
    getServerProtocolStatus,
    checkAvailableBlobs,
    receiveBlob,
    applyServerPush,
    createServerPullSnapshot,
    resolveSnapshotDbPath,
    resolveFileForDownload,
    // 桌面端与写追踪能力
    markLocalMutation,
    pairWithServer,
    saveDesktopSettings,
    syncNow,
    stop,
  };
}
