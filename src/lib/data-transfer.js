import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { caseDirectoryName, normalizeRelativeFilePath } from './secure-files.js';
import { decryptSecret } from './secret-box.js';
import { makePrivateTransferDirectory } from './private-transfer-directory.js';
import dataPaths from './windows-data-paths.cjs';

const version = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;
const filesName = '案件夹';
const manifestName = 'manifest.json';
const restoredName = 'restore-receipt.json';
const schemaVersion = 32;
const config = { format: 1, identityVersion: 1, db: 'anjian.db', files: filesName };
const secrets = ['agent_api_key_encrypted', 'im_wecom_secret_encrypted'];

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

const samePath = (a, b) => path.relative(a, b) === '';
function contains(parent, child) {
  const relative = path.relative(parent, child);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}
const overlaps = (a, b) => contains(a, b) || contains(b, a);

function entryStat(file, directory) {
  dataPaths.assertFilePath(file, { directory });
  // Check both ancestor spelling and the final object, including dangling links via lstat.
  dataPaths.assertRoot(directory ? file : path.dirname(file));
  const stat = fs.lstatSync(file, { bigint: true });
  if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : (!stat.isFile() || stat.nlink !== 1n)) ||
      !samePath(file, fs.realpathSync.native(file))) fail('unsafe_path');
  return stat;
}

function selectedDirectory(raw) {
  if (typeof raw !== 'string' || !path.isAbsolute(raw) || raw.split(/[\\/]/u).some(part => part === '.' || part === '..')) fail('unsafe_path');
  const full = path.resolve(raw);
  const preview = process.env.ANJIAN_PREVIEW_ROOT;
  if (preview && (!contains(preview, full) || samePath(preview, full))) fail('unsafe_path');
  entryStat(full, true);
  return full;
}

function validRelative(relative) {
  if (typeof relative !== 'string' || /[:<>|?*"\\\x00-\x1f\x7f]/u.test(relative) ||
      relative.split('/').some(part => !part || part === '.' || part === '..' || /[ .]$/u.test(part) ||
        /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(part))) fail('unsafe_path');
  return relative;
}
function child(root, relative) {
  return path.join(root, validRelative(relative));
}
function identity(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

function inventory(root, prefix = '') {
  entryStat(root, true);
  const files = [];
  const directories = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const relative = validRelative(prefix + entry.name);
    const file = path.join(root, entry.name);
    if (entry.isDirectory()) {
      const tree = inventory(file, relative + '/');
      directories.push(relative, ...tree.directories);
      files.push(...tree.files);
    } else {
      const stat = entryStat(file, false);
      files.push({ path: relative, bytes: Number(stat.size), identity: identity(stat) });
    }
  }
  files.sort((a, b) => a.path < b.path ? -1 : Number(a.path > b.path));
  return { files, directories: directories.sort() };
}
function optionalExists(file) {
  try { fs.lstatSync(file); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

async function digestFile(source, target, expected) {
  const before = entryStat(source, false);
  if (expected && identity(before) !== expected) fail('source_changed');
  const input = await fs.promises.open(source, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  let output;
  const hash = crypto.createHash('sha256');
  let bytes = 0;
  try {
    const opened = await input.stat({ bigint: true });
    if (!opened.isFile() || opened.nlink !== 1n || identity(opened) !== identity(before) ||
      identity(entryStat(source, false)) !== identity(before)) fail('source_changed');
    if (target) {
      dataPaths.assertFilePath(target);
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      entryStat(path.dirname(target), true);
      output = await fs.promises.open(target, 'wx', 0o600);
    }
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    for (;;) {
      const { bytesRead } = await input.read(buffer);
      if (!bytesRead) break;
      const slice = buffer.subarray(0, bytesRead);
      hash.update(slice);
      if (output) {
        let written = 0;
        while (written < bytesRead) {
          const result = await output.write(slice, written, bytesRead - written);
          if (!result.bytesWritten) fail('write_failed');
          written += result.bytesWritten;
        }
      }
      bytes += bytesRead;
    }
    if (identity(entryStat(source, false)) !== identity(before) || identity(await input.stat({ bigint: true })) !== identity(before)) fail('source_changed');
    if (output) {
      await output.sync();
      if (identity(await output.stat({ bigint: true })) !== identity(entryStat(target, false))) fail('unsafe_path');
    }
    return { bytes, sha256: hash.digest('hex') };
  } finally {
    try { await output?.close(); } finally { await input.close(); }
  }
}

function writeJson(root, name, value) {
  entryStat(root, true);
  const target = child(root, name);
  dataPaths.assertFilePath(target);
  const fd = fs.openSync(target, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(value) + '\n', 'utf8');
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
}

function readJson(root, name, limit) {
  const file = child(root, name);
  const stat = entryStat(file, false);
  if (stat.size > BigInt(limit)) fail('invalid_manifest');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    if (identity(fs.fstatSync(fd, { bigint: true })) !== identity(stat)) fail('source_changed');
    return JSON.parse(fs.readFileSync(fd, 'utf8'));
  } finally { fs.closeSync(fd); }
}

function checkSpace(parent, bytes) {
  const stat = fs.statfsSync(parent, { bigint: true });
  const budget = BigInt(bytes) + 4n * 1024n * 1024n;
  if (stat.bavail * stat.bsize < budget) fail('ENOSPC');
}

function migrations(database) {
  return database.prepare('SELECT id,checksum FROM local_schema_migrations ORDER BY id').all();
}
function schema(database) {
  return database.prepare('SELECT name,type,tbl_name,sql FROM sqlite_schema ORDER BY type,name').all();
}
function validateDatabase(database, expected) {
  if (database.pragma('user_version', { simple: true }) !== schemaVersion ||
      JSON.stringify(schema(database)) !== JSON.stringify(expected.schema) ||
      JSON.stringify(migrations(database)) !== JSON.stringify(expected.migrations)) fail('incompatible_schema');
  if (database.pragma('integrity_check', { simple: true }) !== 'ok' || database.pragma('foreign_key_check').length) fail('database_integrity');
  if (!database.prepare('SELECT initialized FROM identity_state WHERE id=1').get()?.initialized ||
      !database.prepare("SELECT 1 FROM users WHERE role_key='admin' AND active=1").get()) fail('database_identity');
}

function inventoryAttachments(database, entries) {
  const paths = new Set(entries.map(file => file.path));
  const rows = database.prepare('SELECT a.rel_path,c.* FROM attachments a JOIN cases c ON c.id=a.case_id').all();
  for (const row of rows) {
    const name = caseDirectoryName(row);
    if (!name || !paths.has(filesName + '/' + name + '/' + normalizeRelativeFilePath(row.rel_path, { rejectHidden: false }))) fail('attachment_missing');
  }
  return rows.length;
}

function validateKey(database, keyFile) {
  const values = database.prepare("SELECT value FROM settings WHERE key IN (?,?) AND value <> ''").all(...secrets);
  if (!optionalExists(keyFile)) {
    if (values.length) fail('key_missing');
    return;
  }
  if (entryStat(keyFile, false).size !== 32n) fail('key_invalid');
  const key = fs.readFileSync(keyFile);
  try {
    for (const { value } of values) decryptSecret(value, key);
  } catch { fail('key_invalid'); }
  finally { key.fill(0); }
}

function verifyConfig(root) {
  const value = readJson(root, 'config.json', 4096);
  if (!value || Object.keys(value).length !== Object.keys(config).length ||
      Object.entries(config).some(([key, v]) => value[key] !== v)) fail('config_invalid');
}

function preparedDatabase(file, expected, auditRestore) {
  entryStat(file, false);
  const database = new Database(file, { fileMustExist: true });
  try {
    database.pragma('trusted_schema = OFF');
    database.pragma('foreign_keys = ON');
    validateDatabase(database, expected);
    database.pragma('journal_mode = DELETE');
    database.pragma('secure_delete = ON');
    database.transaction(() => {
      database.exec('DELETE FROM sessions; DELETE FROM user_sessions; DELETE FROM data_transfer_jobs;');
      if (auditRestore) {
        database.prepare(`INSERT INTO audit_log(actor,action,entity,detail,actor_kind)
          VALUES ('system','restore','data-transfer',?,'system')`).run(auditRestore);
      }
    }).immediate();
    validateDatabase(database, expected);
  } finally { database.close(); }
  const fd = fs.openSync(file, 'r+');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function manifestEntries(manifest, expected) {
  if (manifest?.format !== 1 || manifest.complete !== true || !/^[a-f0-9-]{36}$/u.test(manifest.backup_id) ||
    manifest.app_version !== version || manifest.upstream_version !== 'v2.12.6' || manifest.schema_version !== schemaVersion ||
    JSON.stringify(manifest.migrations) !== JSON.stringify(expected.migrations) || !Number.isFinite(Date.parse(manifest.created_at)) ||
    !Array.isArray(manifest.entries) || !Array.isArray(manifest.directories)) fail('invalid_manifest');
  const seen = new Set();
  for (const entry of manifest.entries) {
    const relative = validRelative(entry?.path);
    const key = relative.toLowerCase();
    if ((!['anjian.db','config.json','secret.key'].includes(relative) && !relative.startsWith(filesName + '/')) ||
      seen.has(key) || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0 ||
      typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(entry.sha256)) fail('invalid_manifest');
    seen.add(key);
  }
  for (const directory of manifest.directories) {
    const relative = validRelative(directory);
    if ((relative !== filesName && !relative.startsWith(filesName + '/')) || seen.has(relative.toLowerCase())) fail('invalid_manifest');
    seen.add(relative.toLowerCase());
  }
  if (!seen.has('anjian.db') || !seen.has('config.json') || manifest.objects?.files !== manifest.entries.length ||
      manifest.objects.directories !== manifest.directories.length ||
      manifest.has_key !== seen.has('secret.key')) fail('invalid_manifest');
  return manifest.entries;
}

export function createDataTransfer({ db, filesRoot = process.env.ANJIAN_FILES_ROOT }) {
  const dbPath = path.resolve(db.name);
  const root = path.dirname(dbPath);
  const configuredFiles = filesRoot ? path.resolve(filesRoot) : null;
  const expected = { schema: schema(db), migrations: migrations(db) };

  function destination(raw) {
    const parent = selectedDirectory(raw);
    const approved = process.env.ANJIAN_PREVIEW_TRANSFER_ROOT;
    if (process.env.ANJIAN_PREVIEW_ROOT && (!approved || !samePath(parent, approved))) fail('unsafe_path');
    if (overlaps(root, parent) || (configuredFiles && overlaps(configuredFiles, parent))) fail('unsafe_path');
    return parent;
  }

  async function verify(root, manifest) {
    const entries = manifestEntries(manifest, expected);
    const paths = new Set(entries.map(entry => entry.path));
    const found = inventory(root);
    const payload = found.files.filter(file => file.path !== manifestName);
    if (payload.length !== entries.length || payload.some(file => !paths.has(file.path)) ||
      JSON.stringify(found.directories) !== JSON.stringify(manifest.directories)) fail('manifest_mismatch');
    for (const entry of entries) {
      const actual = await digestFile(child(root, entry.path));
      if (entry.bytes !== actual.bytes || entry.sha256 !== actual.sha256) fail('checksum_mismatch');
    }
    verifyConfig(root);
    const database = new Database(child(root, 'anjian.db'), { readonly: true, fileMustExist: true });
    try {
      database.pragma('trusted_schema = OFF');
      validateDatabase(database, expected);
      if (inventoryAttachments(database, entries) !== manifest.objects.attachments) fail('manifest_mismatch');
      validateKey(database, child(root, 'secret.key'));
    } finally { database.close(); }
    return entries;
  }

  async function backup({ id, parent: raw, phase }) {
    phase('checking_source');
    const parent = destination(raw);
    const output = path.join(parent, 'backup-' + id);
    const keyFile = path.join(root, 'secret.key');
    if (!configuredFiles || !samePath(configuredFiles, path.join(root, filesName)) || process.env.ANJIAN_SECRET) fail('source_configuration');
    const sourceInventory = () => {
      if (!optionalExists(configuredFiles)) return { files: [], directories: [] };
      const tree = inventory(configuredFiles, filesName + '/');
      tree.directories.unshift(filesName);
      return tree;
    };
    entryStat(dbPath, false);
    for (const suffix of ['-wal', '-shm']) if (optionalExists(dbPath + suffix)) entryStat(dbPath + suffix, false);
    const source = new Database(dbPath, { readonly: true, fileMustExist: true });
    try {
      // A separate SQLite connection observes every commit by the live process.
      const dataVersion = source.pragma('data_version', { simple: true });
      const before = sourceInventory();
      validateKey(source, keyFile);
      const keyIdentity = optionalExists(keyFile) ? identity(entryStat(keyFile, false)) : null;
      const dbBytes = source.pragma('page_count', { simple: true }) * source.pragma('page_size', { simple: true });
      const bytes = before.files.reduce((sum, file) => sum + file.bytes, dbBytes);
      checkSpace(parent, bytes + dbBytes);
      dataPaths.assertRestorePaths(output, ['anjian.db', 'config.json', 'secret.key', manifestName, ...before.directories, ...before.files.map(file => file.path)]);
      await makePrivateTransferDirectory(output);
      entryStat(output, true);
      phase('snapshot');
      const outputDb = child(output, 'anjian.db');
      await source.backup(outputDb);
      preparedDatabase(outputDb, expected);
      const entries = [{ path: 'anjian.db', ...await digestFile(outputDb) }];
      writeJson(output, 'config.json', config);
      entries.push({ path: 'config.json', ...await digestFile(child(output, 'config.json')) });
      if (keyIdentity) entries.push({ path: 'secret.key', ...await digestFile(keyFile, child(output, 'secret.key'), keyIdentity) });
      phase('copying');
      for (const directory of before.directories) fs.mkdirSync(child(output, directory), { mode: 0o700 });
      for (const file of before.files) {
        entries.push({ path: file.path, ...await digestFile(child(root, file.path), child(output, file.path), file.identity) });
      }
      if (JSON.stringify(before) !== JSON.stringify(sourceInventory()) || source.pragma('data_version', { simple: true }) !== dataVersion ||
          keyIdentity !== (optionalExists(keyFile) ? identity(entryStat(keyFile, false)) : null)) fail('source_changed');
      const snapshot = new Database(outputDb, { readonly: true, fileMustExist: true });
      let attachments;
      try { attachments = inventoryAttachments(snapshot, entries); } finally { snapshot.close(); }
      const manifest = {
        backup_id: id, app_version: version, upstream_version: 'v2.12.6', schema_version: schemaVersion,
        migrations: expected.migrations, format: 1, created_at: new Date().toISOString(), complete: true,
        has_key: Boolean(keyIdentity), entries, directories: before.directories,
        objects: { files: entries.length, directories: before.directories.length, attachments },
      };
      phase('verifying');
      await verify(output, manifest);
      writeJson(output, '.manifest.tmp', manifest);
      fs.renameSync(child(output, '.manifest.tmp'), child(output, manifestName));
      return output;
    } finally { source.close(); }
  }

  function backupSource(raw) {
    const source = selectedDirectory(raw);
    const approved = process.env.ANJIAN_PREVIEW_TRANSFER_ROOT;
    if (process.env.ANJIAN_PREVIEW_ROOT && (!approved || !samePath(path.dirname(source), approved))) fail('unsafe_path');
    if (overlaps(root, source) || (configuredFiles && overlaps(configuredFiles, source))) fail('unsafe_path');
    return source;
  }

  async function inspect(raw) {
    const source = backupSource(raw);
    const manifest = readJson(source, manifestName, 16 * 1024 * 1024);
    manifestEntries(manifest, expected);
    await verify(source, manifest);
    const { backup_id, app_version, schema_version, created_at, objects } = manifest;
    return { backup_id, app_version, schema_version, created_at, objects };
  }

  async function restore({ id, backup: raw, parent: rawParent, backupId, phase }) {
    phase('checking_backup');
    const source = backupSource(raw);
    const parent = destination(rawParent);
    if (contains(source, parent)) fail('unsafe_path');
    const manifest = readJson(source, manifestName, 16 * 1024 * 1024);
    if (manifest.backup_id !== backupId) fail('backup_changed');
    const entries = await verify(source, manifest);
    const output = path.join(parent, 'restore-' + id);
    dataPaths.assertDataPaths({ dataDir: output });
    dataPaths.assertRestorePaths(output, [...manifest.directories, ...entries.map(entry => entry.path), restoredName]);
    const bytes = entries.reduce((sum, entry) => sum + entry.bytes, entries.find(entry => entry.path === 'anjian.db').bytes);
    checkSpace(parent, bytes);
    await makePrivateTransferDirectory(output);
    phase('copying');
    for (const directory of manifest.directories) fs.mkdirSync(child(output, directory), { mode: 0o700 });
    for (const entry of entries) {
      const actual = await digestFile(child(source, entry.path), child(output, entry.path));
      if (actual.sha256 !== entry.sha256 || actual.bytes !== entry.bytes) fail('checksum_mismatch');
    }
    if (!optionalExists(child(output, filesName))) fs.mkdirSync(child(output, filesName), { mode: 0o700 });
    phase('verifying');
    preparedDatabase(child(output, 'anjian.db'), expected, manifest.backup_id);
    verifyConfig(output);
    const database = new Database(child(output, 'anjian.db'), { readonly: true, fileMustExist: true });
    try { validateKey(database, child(output, 'secret.key')); } finally { database.close(); }
    writeJson(output, '.receipt.tmp', { format: 1, complete: true, restore_id: id, backup_id: manifest.backup_id, at: new Date().toISOString() });
    fs.renameSync(child(output, '.receipt.tmp'), child(output, restoredName));
    return output;
  }

  return { backup, restore, inspect };
}
