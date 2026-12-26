'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { parseArgs } = require('node:util');

const root = path.resolve(__dirname, '../..');
const args = parseArgs({
  options: {
    out: { type: 'string' },
    'allow-worktree': { type: 'boolean', default: false },
  },
}).values;

if (process.platform !== 'win32' || process.arch !== 'x64') {
  throw new Error('Windows x64 is required to build the AnJuan release candidate.');
}
if (!args.out || !path.isAbsolute(args.out)) {
  throw new Error('Provide an absolute, new --out directory outside the source worktree.');
}
const out = path.resolve(args.out);
const relOut = path.relative(root, out);
if (relOut === '' || (!relOut.startsWith('..' + path.sep) && relOut !== '..' && !path.isAbsolute(relOut))) {
  throw new Error('Candidate output directory must be outside the source worktree.');
}
if (fs.existsSync(out)) {
  throw new Error('Candidate output directory already exists; provide a new directory.');
}

const pkg = require('../../package.json');
const lock = require('../../package-lock.json');
const winBuild = require('../../build/windows.json');
const gitHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const gitStatus = execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim();
const worktreeDirty = gitStatus.length > 0;
if (worktreeDirty && !args['allow-worktree']) {
  throw new Error('Working tree has uncommitted changes; commit first or pass --allow-worktree for pre-commit rehearsal.');
}

const sha256File = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function walkFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap(entry => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return walkFiles(full);
      if (!entry.isFile() || fs.lstatSync(full).nlink !== 1) throw new Error('Non-regular artifact file: ' + full);
      return [full];
    });
}

fs.mkdirSync(out, { recursive: true });

// 1. Build standard Windows x64 NSIS installer via tools/windows/build.cjs
const windowsOut = path.join(out, 'windows-build');
const built = spawnSync(process.execPath, [path.join(root, 'tools/windows/build.cjs'), '--out', windowsOut], {
  cwd: root,
  stdio: 'inherit',
  windowsHide: true,
});
if (built.status !== 0) {
  throw new Error('tools/windows/build.cjs failed with exit code ' + built.status);
}

const buildManifest = JSON.parse(fs.readFileSync(path.join(windowsOut, 'build-manifest.json'), 'utf8'));
const artifactsDir = path.join(windowsOut, 'artifacts');
const unpackedApp = path.join(artifactsDir, 'win-unpacked', 'resources', 'app');
const installerName = `anjuan-${pkg.version}-x64-setup.exe`;
const installerPath = path.join(artifactsDir, installerName);
assert(fs.existsSync(installerPath), 'expected NSIS installer missing: ' + installerPath);

// 2. Verify packaged app contents, license compliance, and zero forbidden files
const requiredLicenses = [
  'LICENSE',
  'LICENSES/FONTS.md',
  'LICENSES/OFL-1.1.txt',
  'LICENSES/UNPDF-MIT.txt',
  'ACKNOWLEDGEMENTS.md',
  'LEGAL-NOTICE.md',
];
const licenseHashes = {};
for (const rel of requiredLicenses) {
  const srcFile = path.join(root, rel);
  const pkgFile = path.join(unpackedApp, rel);
  assert(fs.existsSync(pkgFile), 'packaged app missing license/notice file: ' + rel);
  const expected = sha256File(srcFile);
  assert.equal(sha256File(pkgFile), expected, 'packaged license hash mismatch: ' + rel);
  licenseHashes[rel] = expected;
}

const packagedFiles = walkFiles(unpackedApp).map(file => path.relative(unpackedApp, file).split(path.sep).join('/'));
const forbiddenPackaged = packagedFiles.filter(rel => (
  rel.startsWith('src/agent/runtime/')
  || rel.startsWith('src/agent/assets/')
  || /(^|\/)\.env($|\.)/iu.test(rel)
  || /\.(db|db-wal|db-shm|sqlite|sqlite3|key|pem|pfx|log)$/iu.test(rel)
  || /(^|\/)(approval\.json|preview-seal\.json)$/iu.test(rel)
));
assert.deepEqual(forbiddenPackaged, [], 'forbidden files found inside packaged app: ' + forbiddenPackaged.join(', '));

// 3. Produce matching AGPL-3.0 source archive
const sourceArchiveName = `anjuan-${pkg.version}-src.zip`;
const releaseDir = path.join(out, 'candidate');
fs.mkdirSync(releaseDir);
const candidateInstaller = path.join(releaseDir, installerName);
const candidateSourceZip = path.join(releaseDir, sourceArchiveName);
fs.copyFileSync(installerPath, candidateInstaller, fs.constants.COPYFILE_EXCL);

let sourceMode = 'git-head';
if (!worktreeDirty) {
  execFileSync('git', [
    'archive',
    '--format=zip',
    `--prefix=anjuan-${pkg.version}-src/`,
    '-o', candidateSourceZip,
    'HEAD',
  ], { cwd: root, stdio: 'inherit' });
} else {
  sourceMode = 'worktree-precommit';
  const staging = path.join(out, 'src-staging', `anjuan-${pkg.version}-src`);
  fs.mkdirSync(staging, { recursive: true });
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
  }).split(/\r?\n/u).filter(Boolean);
  for (const rel of files) {
    const src = path.join(root, rel);
    if (!fs.existsSync(src) || !fs.statSync(src).isFile()) continue;
    const dst = path.join(staging, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
  const compress = spawnSync('pwsh', [
    '-NoProfile',
    '-Command',
    `Compress-Archive -LiteralPath '${staging.replace(/'/g, "''")}' -DestinationPath '${candidateSourceZip.replace(/'/g, "''")}' -CompressionLevel Optimal`,
  ], { stdio: 'inherit', windowsHide: true });
  if (compress.status !== 0) {
    throw new Error('Compress-Archive failed with exit code ' + compress.status);
  }
  fs.rmSync(path.join(out, 'src-staging'), { recursive: true, force: true });
}
assert(fs.existsSync(candidateSourceZip), 'source archive not created');

// 4. Verify source archive contains required licenses and package metadata
const verifyZip = spawnSync('pwsh', [
  '-NoProfile',
  '-Command',
  `Add-Type -AssemblyName System.IO.Compression.FileSystem; $z=[IO.Compression.ZipFile]::OpenRead('${candidateSourceZip.replace(/'/g, "''")}'); try { $z.Entries.FullName } finally { $z.Dispose() }`,
], { encoding: 'utf8', windowsHide: true });
if (verifyZip.status !== 0) throw new Error('Failed to inspect source archive entries');
const zipEntries = new Set(verifyZip.stdout.split(/\r?\n/u).map(s => s.trim().replace(/\\/g, '/')).filter(Boolean));
const prefix = `anjuan-${pkg.version}-src/`;
for (const rel of [...requiredLicenses, 'package.json', 'package-lock.json', 'build/windows.json', 'server.js']) {
  assert(zipEntries.has(prefix + rel), 'source archive missing expected entry: ' + prefix + rel);
}
for (const entry of zipEntries) {
  assert(!entry.includes('/node_modules/') && !entry.includes('/.git/'), 'source archive contains excluded directory: ' + entry);
}

// 5. Generate & verify .sha256 sidecars and unified release-candidate-manifest.json
const writeSha256 = (filePath, fileName) => {
  const digest = sha256File(filePath);
  const sidecar = filePath + '.sha256';
  fs.writeFileSync(sidecar, `${digest} *${fileName}\n`, { encoding: 'utf8', flag: 'wx' });
  const readBack = fs.readFileSync(sidecar, 'utf8').trim();
  assert.equal(readBack, `${digest} *${fileName}`);
  return { file: fileName, bytes: fs.statSync(filePath).size, sha256: digest, sha256File: fileName + '.sha256' };
};

const installerInfo = writeSha256(candidateInstaller, installerName);
const sourceInfo = writeSha256(candidateSourceZip, sourceArchiveName);
const buildManifestCopy = path.join(releaseDir, 'build-manifest.json');
fs.copyFileSync(path.join(windowsOut, 'build-manifest.json'), buildManifestCopy, fs.constants.COPYFILE_EXCL);

const candidateManifest = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  releaseType: 'dry-run-candidate',
  signed: false,
  productName: winBuild.productName,
  appId: winBuild.appId,
  version: pkg.version,
  license: pkg.license,
  gitHead,
  sourceMode,
  worktreeDirty,
  worktreeDiffSha256: buildManifest.worktreeDiffSha256,
  runtime: {
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    electron: lock.packages['node_modules/electron'].version,
    betterSqlite3: lock.packages['node_modules/better-sqlite3'].version,
    electronBuilder: lock.packages['node_modules/electron-builder'].version,
  },
  lockSha256: buildManifest.lockSha256,
  installInventorySha256: buildManifest.installInventorySha256,
  installer: installerInfo,
  sourceArchive: sourceInfo,
  licenses: licenseHashes,
  buildManifestFile: 'build-manifest.json',
  buildManifestSha256: sha256File(buildManifestCopy),
};

const manifestPath = path.join(releaseDir, 'release-candidate-manifest.json');
fs.writeFileSync(manifestPath, JSON.stringify(candidateManifest, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
console.log(JSON.stringify({
  candidateDir: releaseDir,
  installer: installerInfo,
  sourceArchive: sourceInfo,
  sourceMode,
  gitHead,
  electron: candidateManifest.runtime.electron,
  betterSqlite3: candidateManifest.runtime.betterSqlite3,
  packagedFilesVerified: packagedFiles.length,
  licensesVerified: requiredLicenses.length,
}, null, 2));
