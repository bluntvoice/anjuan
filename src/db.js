import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runLocalMigrations } from './lib/local-migrations.js';
import dataPaths from './lib/windows-data-paths.cjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rawDbPath = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'anjian.db');
const dbPath = rawDbPath === ':memory:' ? ':memory:' : path.resolve(rawDbPath);
dataPaths.assertDatabasePath(dbPath);
const legacyDatabase = dbPath !== ':memory:' && fs.existsSync(dbPath) && fs.statSync(dbPath).size > 0;
if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });

const migDir = path.join(__dirname, 'migrations');
const rulesDir = path.join(__dirname, '..', 'rules');

// 每个 migration 文件是一个原子单元：DDL/DML 与 user_version 要么一起提交，要么一起回滚。
// migration SQL 不得自带 BEGIN/COMMIT；SQLite 的 DDL 可纳入 better-sqlite3 transaction。
export function runMigrations(targetDb, migrationDir = migDir) {
  const files = fs.readdirSync(migrationDir).filter((f) => f.endsWith('.sql')).sort();
  let version = targetDb.pragma('user_version', { simple: true });
  const apply = targetDb.transaction((sql, number) => {
    targetDb.exec(sql);
    targetDb.pragma(`user_version = ${number}`);
  });

  for (const f of files) {
    const number = parseInt(f.slice(0, 3), 10);
    if (number > version) {
      apply(fs.readFileSync(path.join(migrationDir, f), 'utf8'), number);
      version = number;
    }
  }
}

export const HOLIDAY_YEARS = new Set();
const holidayDocs = [];

function loadHolidaysInto(targetDb) {
  HOLIDAY_YEARS.clear();
  holidayDocs.length = 0;
  const upsertHoliday = targetDb.prepare('INSERT OR REPLACE INTO holidays (date, kind) VALUES (?, ?)');
  // 规则文件是 holidays 表的唯一来源；清掉旧装载结果，避免某年从 verified
  // 变成 pending 后，旧行继续让引擎误以为该年有覆盖。
  targetDb.prepare('DELETE FROM holidays').run();
  for (const f of fs.readdirSync(rulesDir).filter((x) => /^holidays-\d{4}\.json$/.test(x))) {
    const doc = JSON.parse(fs.readFileSync(path.join(rulesDir, f), 'utf8'));
    if (doc?.verified?.status !== 'verified') {
      console.warn(`跳过节假日文件 ${f}：verified.status=${doc?.verified?.status ?? 'missing'}`);
      continue;
    }
    if (Number.isInteger(doc.year)) HOLIDAY_YEARS.add(doc.year);
    holidayDocs.push(doc);
  }
  for (const doc of holidayDocs) {
    const load = targetDb.transaction((days) => {
      for (const d of days) upsertHoliday.run(d.date, d.kind);
    });
    load(doc.days || []);
  }
}

function openActiveDatabase({ isLegacy = false } = {}) {
  const handle = new Database(dbPath);
  handle.pragma('journal_mode = WAL');
  handle.pragma('foreign_keys = ON');
  runMigrations(handle);
  runLocalMigrations(handle, { legacyDatabase: isLegacy });
  loadHolidaysInto(handle);
  return handle;
}

let activeDb = openActiveDatabase({ isLegacy: legacyDatabase });
let dbGeneration = 1;

function prepareWrapped(sql) {
  let gen = dbGeneration;
  let stmt = activeDb.prepare(sql);
  const modifiers = [];
  let boundArgs = null;

  function current() {
    if (gen !== dbGeneration) {
      stmt = activeDb.prepare(sql);
      for (const [name, args] of modifiers) stmt[name](...args);
      if (boundArgs) stmt.bind(...boundArgs);
      gen = dbGeneration;
    }
    return stmt;
  }

  const wrapper = new Proxy({}, {
    get(_target, prop) {
      if (prop === 'pluck' || prop === 'expand' || prop === 'raw' || prop === 'safeIntegers') {
        return (...args) => {
          modifiers.push([prop, args]);
          current()[prop](...args);
          return wrapper;
        };
      }
      if (prop === 'bind') {
        return (...args) => {
          boundArgs = args;
          current().bind(...args);
          return wrapper;
        };
      }
      const targetStmt = current();
      const value = targetStmt[prop];
      return typeof value === 'function' ? value.bind(targetStmt) : value;
    },
  });
  return wrapper;
}

export const db = new Proxy({}, {
  get(_target, prop) {
    if (prop === 'prepare') return prepareWrapped;
    const value = activeDb[prop];
    return typeof value === 'function' ? value.bind(activeDb) : value;
  },
});

export function getDbPath() {
  return dbPath;
}

export function getDbGeneration() {
  return dbGeneration;
}

function unlinkIfExists(file) {
  try { fs.unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function expectedLocalMigrationRows(targetDb) {
  return targetDb.prepare('SELECT id, checksum FROM local_schema_migrations ORDER BY id').all();
}

/**
 * 安全原子热替换底层 SQLite 数据库文件（供双向同步 Pull / Push 使用）。
 * 1) 校验源库 schema、本地迁移、完整性、外键与有效管理员；
 * 2) 暂存当前端仍有效的 user_sessions，避免替换后正在操作的管理员/用户意外掉线；
 * 3) 关闭当前连接释放文件锁，原子替换 anjian.db 并清理旧 WAL/SHM；
 * 4) 重新打开数据库、重载节假日表、按账号活性与 session_version 恢复合法会话，并递增 dbGeneration。
 */
export function replaceDatabaseFile(sourceFilePath) {
  if (dbPath === ':memory:') {
    throw Object.assign(new Error('memory_db_unsupported'), { code: 'memory_db_unsupported' });
  }
  const source = path.resolve(sourceFilePath);
  const stat = fs.lstatSync(source);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw Object.assign(new Error('invalid_db_source'), { code: 'invalid_db_source' });
  }

  const expectedMigrations = expectedLocalMigrationRows(activeDb);
  const probe = new Database(source, { readonly: true, fileMustExist: true });
  try {
    probe.pragma('trusted_schema = OFF');
    if (probe.pragma('user_version', { simple: true }) !== 32) {
      throw Object.assign(new Error('incompatible_schema'), { code: 'incompatible_schema' });
    }
    const candidateMigrations = expectedLocalMigrationRows(probe);
    if (JSON.stringify(candidateMigrations) !== JSON.stringify(expectedMigrations)) {
      throw Object.assign(new Error('incompatible_schema'), { code: 'incompatible_schema' });
    }
    if (probe.pragma('integrity_check', { simple: true }) !== 'ok' || probe.pragma('foreign_key_check').length > 0) {
      throw Object.assign(new Error('database_integrity'), { code: 'database_integrity' });
    }
    const initialized = probe.prepare('SELECT initialized FROM identity_state WHERE id=1').get()?.initialized;
    const hasAdmin = probe.prepare("SELECT 1 FROM users WHERE role_key='admin' AND active=1").get();
    if (!initialized || !hasAdmin) {
      throw Object.assign(new Error('database_identity'), { code: 'database_identity' });
    }
  } finally {
    probe.close();
  }

  // 读取当前仍未过期的登录会话，替换完成后仅恢复在新库中仍 active=1 且 session_version 匹配的会话。
  const now = Date.now();
  let preservedSessions = [];
  try {
    preservedSessions = activeDb.prepare(
      'SELECT token_hash, user_id, session_version, created_at, expires_at, last_seen FROM user_sessions WHERE expires_at > ?'
    ).all(now);
  } catch {
    preservedSessions = [];
  }

  const rollbackBackup = `${dbPath}.sync-rollback-${process.pid}-${Date.now()}`;
  const stagedCopy = `${dbPath}.sync-next-${process.pid}-${Date.now()}`;

  // 先在当前目录复制一份临时新库并同步落盘，保证接下来的 rename 在同一文件系统内完成。
  fs.copyFileSync(source, stagedCopy);
  const stagedFd = fs.openSync(stagedCopy, 'r+');
  try { fs.fsyncSync(stagedFd); } finally { fs.closeSync(stagedFd); }

  let oldMoved = false;
  try {
    activeDb.close();
    if (fs.existsSync(dbPath)) {
      fs.renameSync(dbPath, rollbackBackup);
      oldMoved = true;
    }
    unlinkIfExists(dbPath + '-wal');
    unlinkIfExists(dbPath + '-shm');
    fs.renameSync(stagedCopy, dbPath);

    const nextDb = openActiveDatabase({ isLegacy: false });
    if (preservedSessions.length > 0) {
      const checkUser = nextDb.prepare('SELECT active, session_version FROM users WHERE id = ?');
      const insertSession = nextDb.prepare(`INSERT OR IGNORE INTO user_sessions
        (token_hash, user_id, session_version, created_at, expires_at, last_seen)
        VALUES (?, ?, ?, ?, ?, ?)`);
      nextDb.transaction(() => {
        for (const sess of preservedSessions) {
          const user = checkUser.get(sess.user_id);
          if (user && user.active === 1 && user.session_version === sess.session_version) {
            insertSession.run(sess.token_hash, sess.user_id, sess.session_version, sess.created_at, sess.expires_at, sess.last_seen);
          }
        }
      }).immediate();
    }
    activeDb = nextDb;
    dbGeneration += 1;
    unlinkIfExists(rollbackBackup);
    return { generation: dbGeneration, preservedSessions: preservedSessions.length };
  } catch (error) {
    unlinkIfExists(stagedCopy);
    if (oldMoved) {
      try {
        unlinkIfExists(dbPath);
        unlinkIfExists(dbPath + '-wal');
        unlinkIfExists(dbPath + '-shm');
        fs.renameSync(rollbackBackup, dbPath);
      } catch { /* best-effort rollback */ }
    }
    if (!activeDb?.open) {
      activeDb = openActiveDatabase({ isLegacy: false });
      dbGeneration += 1;
    }
    throw error;
  }
}

export function holidayYearInfo(year) {
  const doc = holidayDocs.find((item) => item.year === Number(year));
  return doc ? { source: doc.source, source_urls: doc.source_urls } : null;
}

let nestedTransactionSequence = 0;
let auditIdentity = null;

export function withImmediateTransaction(work) {
  if (db.inTransaction) {
    const savepoint = `anjian_nested_${++nestedTransactionSequence}`;
    db.exec(`SAVEPOINT ${savepoint}`);
    try {
      const result = work();
      db.exec(`RELEASE SAVEPOINT ${savepoint}`);
      return result;
    } catch (error) {
      try {
        db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
        db.exec(`RELEASE SAVEPOINT ${savepoint}`);
      } catch { /* Preserve the original application error. */ }
      throw error;
    }
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* BEGIN itself may have failed. */ }
    throw error;
  }
}

// 变更记录上下文：触发器在同一事务内读取 actor/origin/rule_id。
export function setChangeContext({ actor = 'system', origin = 'local', rule_id = null } = {}) {
  db.prepare(`INSERT INTO change_context (id, actor, origin, rule_id) VALUES (1, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET actor = excluded.actor, origin = excluded.origin, rule_id = excluded.rule_id`)
    .run(actor, origin, rule_id);
}

export function clearChangeContext() {
  db.prepare("UPDATE change_context SET actor = NULL, origin = 'local', rule_id = NULL WHERE id = 1").run();
}

export function setChangeRuleId(ruleId) {
  db.prepare('UPDATE change_context SET rule_id = ? WHERE id = 1').run(ruleId ?? null);
}

export function withChangeContext(options, work) {
  return withImmediateTransaction(() => {
    const previous = db.prepare('SELECT actor, origin, rule_id FROM change_context WHERE id=1').get();
    const previousIdentity = auditIdentity;
    setChangeContext(options);
    if (options.authenticatedUser) {
      auditIdentity = { user: options.authenticatedUser, requestId: options.requestId };
    }
    try { return work(); }
    finally {
      auditIdentity = previousIdentity;
      if (previous) setChangeContext(previous);
      else clearChangeContext();
    }
  });
}

export function audit(actor, action, entity, entityId, detail = '') {
  const fields = [actor, action, entity, entityId ?? null, String(detail).slice(0, 500)];
  if (auditIdentity?.user.id === actor) {
    db.prepare(`INSERT INTO audit_log (actor,action,entity,entity_id,detail,
      actor_user_id,actor_display_name,actor_kind,request_id) VALUES (?,?,?,?,?,?,?,'user',?)`)
      .run(...fields, actor, auditIdentity.user.display_name, auditIdentity.requestId ?? null);
    return;
  }
  db.prepare('INSERT INTO audit_log (actor,action,entity,entity_id,detail) VALUES (?,?,?,?,?)').run(...fields);
}
