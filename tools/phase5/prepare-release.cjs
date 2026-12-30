'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { compareVersions, parseVersion } = require('../../electron/windows-updater.cjs');

function readPackages(root) {
  return ['package.json', 'package-lock.json'].map(name =>
    JSON.parse(fs.readFileSync(path.join(root, name), 'utf8')));
}

function checkVersion(root = process.cwd()) {
  const [pkg, lock] = readPackages(root);
  parseVersion(pkg.version);
  if (pkg.version !== lock.version || pkg.version !== lock.packages?.['']?.version) {
    throw new Error('package.json 与锁文件版本不一致');
  }
  return pkg.version;
}

function validateTarget(version, channel, current) {
  parseVersion(version);
  if (channel !== (version.includes('-') ? 'prerelease' : 'stable')) throw new Error('发布通道与版本号不匹配');
  if (current !== undefined && compareVersions(version, current) <= 0) throw new Error('目标版本必须高于当前版本');
  return version;
}

function setVersion(version, root = process.cwd()) {
  const current = checkVersion(root);
  parseVersion(version);
  const [pkg, lock] = readPackages(root);
  pkg.version = lock.version = lock.packages[''].version = version;
  const manual = path.join(root, 'docs', 'WINDOWS-RELEASING.md');
  if (fs.existsSync(manual)) {
    const text = fs.readFileSync(manual, 'utf8');
    const updated = text.replaceAll('anjuan-' + current + '-', 'anjuan-' + version + '-')
      .replaceAll('\x60' + current + '\x60', '\x60' + version + '\x60');
    if (updated === text && current !== version) throw new Error('发布手册当前版本未找到');
    fs.writeFileSync(manual, updated, 'utf8');
  }
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify(pkg, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(root, 'package-lock.json'), JSON.stringify(lock, null, 2) + '\n', 'utf8');
  return checkVersion(root);
}

function prependChangelog(version, notes, date = new Date().toISOString().slice(0, 10), root = process.cwd()) {
  parseVersion(version);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date) throw new Error('发布日期无效');
  const body = notes.replace(/\r\n?/g, '\n').trim();
  if (!body || /^##\s+v\d+\.\d+\.\d+/m.test(body)) throw new Error('请提供单个版本的更新内容');
  const file = path.join(root, 'CHANGELOG.md');
  const old = fs.readFileSync(file, 'utf8').replace(/\r\n?/g, '\n');
  const heading = old.split('\n', 1)[0];
  if (!heading.startsWith('# ')) throw new Error('缺少更新日志标题');
  for (const entry of old.matchAll(/^##\s+v([^\s（(]+)/gm)) {
    if (entry[1] === version) throw new Error('版本已存在');
  }
  fs.writeFileSync(file, heading + '\n\n## v' + version + '（' + date + '）\n\n' +
    body + '\n\n' + old.slice(heading.length).trimStart(), 'utf8');
  return version;
}

function main(args) {
  const { values } = parseArgs({ args, options: {
    'check-version': { type: 'boolean' }, 'validate-target': { type: 'string' }, channel: { type: 'string' },
    'set-version': { type: 'string' }, 'prepend-changelog': { type: 'boolean' },
    version: { type: 'string' }, 'notes-file': { type: 'string' }, date: { type: 'string' },
  } });
  const commands = ['check-version', 'validate-target', 'set-version', 'prepend-changelog'].filter(key => values[key]);
  if (commands.length !== 1) throw new Error('请选择一个版本操作');
  if (values['check-version']) return checkVersion();
  if (values['validate-target']) return validateTarget(values['validate-target'], values.channel, checkVersion());
  if (values['set-version']) return setVersion(values['set-version']);
  return prependChangelog(values.version, fs.readFileSync(values['notes-file'], 'utf8'), values.date);
}

module.exports = { checkVersion, validateTarget, setVersion, prependChangelog };
if (require.main === module) console.log(main(process.argv.slice(2)));
