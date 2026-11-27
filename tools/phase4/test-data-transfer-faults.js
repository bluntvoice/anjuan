import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TestResources } from '../phase1/test-resources.js';

const resources = new TestResources(import.meta.url);
const root = resources.directory(fs.mkdtempSync(path.join(os.tmpdir(),'af-')));
const live = path.join(root,'live');
const parent = path.join(root,'separate');
const files = path.join(live,'案件夹');
const caseRoot = path.join(files,'case');
fs.mkdirSync(caseRoot, { recursive: true });
fs.mkdirSync(parent);
const source = path.join(caseRoot,'attachment.txt');
fs.writeFileSync(source,'source bytes');
process.env.DB_PATH = path.join(live,'anjian.db');
const { db } = await import('../../src/db.js');
const { identity } = await import('../../src/lib/identity.js');
const { createDataTransfer } = await import('../../src/lib/data-transfer.js');
resources.database(db);
const password = crypto.randomBytes(24).toString('base64');
identity.bootstrap({ username:'SyntheticAdmin', password });
db.prepare("INSERT INTO cases(name,folder_path) VALUES ('合成案件','case')").run();
db.prepare("INSERT INTO attachments(case_id,rel_path,filename) VALUES (1,'attachment.txt','attachment.txt')").run();
const transfer = createDataTransfer({ db, filesRoot: files });
const make = (phase = () => {}) => ({ id:crypto.randomUUID(), parent, phase });
const report = {};
let failure;
try {
  const disk = fs.statfsSync;
  try {
    fs.statfsSync = (location, options) => location === parent ? { bavail: 0n, bsize: 4096n } : disk(location, options);
    const attempt = make();
    await assert.rejects(transfer.backup(attempt), { code:'ENOSPC' });
    assert(!fs.existsSync(path.join(parent,'backup-' + attempt.id)));
    report.diskFull = 'simulated ENOSPC readback before output';
  } finally { fs.statfsSync = disk; }

  const outputDenied = make();
  const mkdir = fs.mkdirSync;
  try {
    fs.mkdirSync = (name, options) => {
      if (name === path.join(parent,'backup-' + outputDenied.id)) throw Object.assign(new Error('test ACL denial'), { code:'EACCES' });
      return mkdir(name,options);
    };
    await assert.rejects(transfer.backup(outputDenied), { code:'EACCES' });
    assert(!fs.existsSync(path.join(parent,'backup-' + outputDenied.id)));
    report.permissions = 'simulated destination refusal';
  } finally { fs.mkdirSync = mkdir; }

  const locked = make();
  const open = fs.promises.open;
  try {
    fs.promises.open = async (name, ...args) => {
      if (name === source) throw Object.assign(new Error('test exclusive lock'), { code:'EBUSY' });
      return open(name, ...args);
    };
    await assert.rejects(transfer.backup(locked), { code:'EBUSY' });
    assert(!fs.existsSync(path.join(parent,'backup-' + locked.id,'manifest.json')));
    report.lock = 'simulated exclusive-open failure';
  } finally { fs.promises.open = open; }

  const hardlink = path.join(root,'linked.txt');
  fs.linkSync(source,hardlink);
  try { await assert.rejects(transfer.backup(make()), { code:'unsafe_path' }); }
  finally { fs.unlinkSync(hardlink); }
  report.hardLink = 'real link refused';
  if (process.platform === 'win32') {
    const junction = path.join(caseRoot,'junction');
    fs.symlinkSync(parent,junction,'junction');
    try { await assert.rejects(transfer.backup(make()), { code:'unsafe_path' }); }
    finally { fs.rmdirSync(junction); }
    report.junction = 'real junction refused';
  }

  const interruption = new Error('fixture interruption');
  const interrupt = phase => { if (phase === 'verifying') throw interruption; };
  const interrupted = make(interrupt);
  await assert.rejects(transfer.backup(interrupted), error => error === interruption);
  const partial = path.join(parent,'backup-' + interrupted.id);
  assert(!fs.existsSync(path.join(partial,'manifest.json')));
  await assert.rejects(transfer.inspect(partial), { code:'ENOENT' });
  report.interruptedBackup = 'phase interrupted before publication';

  const good = make();
  const backup = await transfer.backup(good);
  const abortRestore = make(interrupt);
  await assert.rejects(transfer.restore({ ...abortRestore, backup, backupId:good.id }), error => error === interruption);
  assert(!fs.existsSync(path.join(parent,'restore-' + abortRestore.id,'restore-receipt.json')));
  assert.equal(fs.readFileSync(source,'utf8'),'source bytes');
  const done = await transfer.restore({ ...make(), backup, backupId:good.id });
  assert.equal(fs.readFileSync(path.join(done,'案件夹','case','attachment.txt'),'utf8'),'source bytes');
  report.interruptedRestore = 'phase interrupted, preserved source, successful separate retry';

  const corrupt = path.join(parent,'corrupt-fixture');
  fs.cpSync(backup,corrupt,{recursive:true});
  const manifest = JSON.parse(fs.readFileSync(path.join(corrupt,'manifest.json'),'utf8'));
  const bytes = Buffer.from('synthetic corrupt DB');
  fs.writeFileSync(path.join(corrupt,'anjian.db'),bytes);
  const entry = manifest.entries.find(row => row.path === 'anjian.db');
  Object.assign(entry,{ bytes:bytes.length, sha256:crypto.createHash('sha256').update(bytes).digest('hex') });
  fs.writeFileSync(path.join(corrupt,'manifest.json'),JSON.stringify(manifest));
  await assert.rejects(transfer.inspect(corrupt), /database/u);
  assert.equal(db.pragma('integrity_check',{simple:true}),'ok');
  assert.deepEqual(db.pragma('foreign_key_check'),[]);
  report.corruptDb = 'corrupt DB refused despite matching digest';
  console.log(JSON.stringify({ runtime:process.versions.electron || process.version, ...report }));
} catch (error) {
  failure = error;
  console.error(error);
  process.exitCode = 1;
} finally {
  await resources.finish(failure);
}
