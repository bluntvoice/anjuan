import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '../..');
const readJson = rel => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
const readText = rel => fs.readFileSync(path.join(root, rel), 'utf8');

const pkg = readJson('package.json');
const lock = readJson('package-lock.json');
const winBuild = readJson('build/windows.json');

// 1. Version, license, and lockfile consistency
assert.equal(pkg.version, lock.version, 'package.json and package-lock.json root version must match');
assert.equal(pkg.version, lock.packages[''].version, 'lockfile root package version must match');
assert.equal(pkg.license, 'AGPL-3.0-only', 'license must remain AGPL-3.0-only');

const lockedVersions = {};
for (const name of [
  'electron',
  'electron-builder',
  'electron-updater',
  'better-sqlite3',
  'express',
  '@electron/rebuild',
  'minimatch',
  'unpdf',
  '@wecom/aibot-node-sdk',
]) {
  const locked = lock.packages['node_modules/' + name]?.version;
  assert.ok(locked, 'lockfile must contain ' + name);
  const installed = readJson('node_modules/' + name + '/package.json').version;
  assert.equal(installed, locked, `installed ${name} (${installed}) differs from lockfile (${locked})`);
  lockedVersions[name] = locked;
}

assert.equal(pkg.allowScripts?.['electron@' + lockedVersions.electron], true, 'allowScripts must pin exact locked electron');
assert.equal(pkg.allowScripts?.['better-sqlite3@' + lockedVersions['better-sqlite3']], true, 'allowScripts must pin exact locked better-sqlite3');
assert.equal(pkg.allowScripts?.['electron-winstaller'], false, 'electron-winstaller script must remain disabled');

// 2. Preview runtime pin matches locked Electron version
const previewMode = require('../../electron/preview-mode.cjs');
assert.equal(previewMode.APPROVED_ELECTRON, lockedVersions.electron, 'preview-mode APPROVED_ELECTRON must match locked electron');
const previewBackendSrc = readText('electron/preview-backend.cjs');
assert.match(previewBackendSrc, /APPROVED_ELECTRON/, 'preview-backend must validate APPROVED_ELECTRON');

// 3. Windows build configuration & updater boundary
assert.equal(winBuild.productName, '案卷');
assert.equal(winBuild.appId, 'local.anjuan.windows');
assert.equal(winBuild.executableName, 'anjuan');
assert.equal(winBuild.publish, null, 'Windows build must never inherit upstream publish target');
assert.equal(winBuild.win?.target, 'nsis');
assert.equal(winBuild.nsis?.perMachine, false);
assert.equal(winBuild.nsis?.allowElevation, false);
assert.equal(winBuild.nsis?.deleteAppDataOnUninstall, false);
assert.equal(winBuild.nsis?.runAfterFinish, false);
assert(fs.statSync(path.join(root, 'CHANGELOG.md')).isFile(), 'missing CHANGELOG.md');
assert(pkg.build.files.includes('CHANGELOG.md'), 'package.json build.files missing CHANGELOG.md');
for (const requiredFile of ['LICENSE', 'LICENSES/**', 'ACKNOWLEDGEMENTS.md', 'CHANGELOG.md', 'package.json', 'package-lock.json']) {
  assert(winBuild.files.includes(requiredFile), 'build/windows.json missing required file entry: ' + requiredFile);
}
for (const requiredExclusion of [
  '!**/.env*',
  '!**/*.{db,db-wal,db-shm,sqlite,sqlite3,key,pem,pfx,log}',
  '!**/approval.json',
  '!**/preview-seal.json',
]) {
  assert(winBuild.files.includes(requiredExclusion), 'build/windows.json missing exclusion: ' + requiredExclusion);
}

const mainJs = readText('electron/main.js');
assert.match(mainJs, /process\.platform === 'darwin'\s*\?\s*require\('\.\/updater'\)\.initAutoUpdater\s*:\s*null/,
  'Windows build must not invoke macOS upstream autoUpdater');

// 4. Required license & attribution files
const requiredLicenseFiles = [
  'LICENSE',
  'LICENSES/FONTS.md',
  'LICENSES/OFL-1.1.txt',
  'LICENSES/UNPDF-MIT.txt',
  'ACKNOWLEDGEMENTS.md',
];
for (const rel of requiredLicenseFiles) {
  const full = path.join(root, rel);
  assert(fs.existsSync(full) && fs.statSync(full).size > 0, 'missing or empty license/notice file: ' + rel);
}
assert.match(readText('LICENSE'), /GNU AFFERO GENERAL PUBLIC LICENSE/u);

// 5. Preserve upstream workflows & verify AnJuan Windows dry-run workflow safety
for (const upstreamWorkflow of ['.github/workflows/release.yml', '.github/workflows/docker-release.yml', '.github/workflows/android.yml']) {
  assert(fs.existsSync(path.join(root, upstreamWorkflow)), 'upstream workflow must be preserved: ' + upstreamWorkflow);
}
const winWorkflowPath = '.github/workflows/anjuan-windows-release-dryrun.yml';
assert(fs.existsSync(path.join(root, winWorkflowPath)), 'missing Windows dry-run release workflow');
const winWorkflow = readText(winWorkflowPath);
assert.match(winWorkflow, /permissions:\s*\r?\n\s*contents:\s*read/u, 'dry-run workflow must only request contents: read');
assert(!/pull_request_target/u.test(winWorkflow), 'dry-run workflow must not use pull_request_target');
assert(!/gh\s+release\s+(create|upload)/u.test(winWorkflow), 'dry-run workflow must never publish GitHub Releases');
assert(!/zj-ai-lab\/anqi/u.test(winWorkflow), 'Windows dry-run workflow must never target upstream repository');
assert.match(winWorkflow, /dry_run/u, 'Windows dry-run workflow must enforce dry_run input');
assert.match(winWorkflow, /check-release-readiness\.js/u, 'Windows dry-run workflow must run release readiness check');
assert.match(winWorkflow, /run-dual-runtime-suite\.cjs/u, 'Windows dry-run workflow must run synchronous Phase 1-5 dual-runtime suite');
assert.match(winWorkflow, /build-release-candidate\.cjs/u, 'Windows dry-run workflow must build and verify candidate + source archive');
const runnerSrc = readText('tools/phase5/run-dual-runtime-suite.cjs');
assert.match(runnerSrc, /test-e2e-integration\.js/u, 'dual-runtime runner must include Phase 5 E2E test');

// Keep the opt-in Windows updater and the real release path separate from upstream and dry-run.
const updater = readText('electron/windows-updater.cjs');
assert(updater.includes('https://api.github.com/repos/bluntvoice/anjuan/releases/latest'));
assert.match(updater, /createHash\('sha256'\)/u);
assert(previewMode.BOOT_FILES.includes('electron/windows-updater.cjs'));
assert.match(mainJs, /require\('\.\/windows-updater\.cjs'\)/u);
assert(readText('CHANGELOG.md').split(/\r?\n/u).find(line => line.startsWith('## '))?.startsWith('## v' + pkg.version + '（'));
const prepare = readText('tools/phase5/prepare-release.cjs');
for (const flag of ['check-version', 'validate-target', 'set-version', 'prepend-changelog']) assert(prepare.includes(flag));
for (const test of ['tools/windows/test-windows-updater.js', 'tools/phase2/test-release-notes.js']) assert(runnerSrc.includes(test));
const release = readText('.github/workflows/anjuan-windows-release.yml');
assert.doesNotMatch(release, /pull_request_target|zj-ai-lab\/anqi/iu);
assert.match(release, /^on:\s+workflow_dispatch:/mu);
assert.match(release, /permissions:\s+contents: write/u);
assert.match(release, /confirm_real_release:\s+description: [^\n]+\s+type: boolean\s+default: false/u);
assert.match(release, /if: .*default_branch.*&& github\.event\.inputs\.confirm_real_release == 'true'/u);
for (const gate of ['prepare-release.cjs', 'check-release-readiness.js', 'run-dual-runtime-suite.cjs',
  'test-install-guard.ps1', 'build-release-candidate.cjs', 'git push --atomic', '--prerelease', '--latest',
  'anjuan-$env:VERSION-src.zip', 'anjuan-$env:VERSION-x64-setup.exe']) assert(release.includes(gate), gate);
assert.match(release, /gh release create .*--verify-tag .*\$installer "\$installer\.sha256" \$source "\$source\.sha256"/u);

// 6. Independent Windows release documentation consistency
const winDocPath = 'docs/WINDOWS-RELEASING.md';
assert(fs.existsSync(path.join(root, winDocPath)), 'missing docs/WINDOWS-RELEASING.md');
const winDoc = readText(winDocPath);
assert(winDoc.includes(pkg.version), 'docs/WINDOWS-RELEASING.md must document current version ' + pkg.version);
assert(winDoc.includes('build/windows.json'), 'docs/WINDOWS-RELEASING.md must reference build/windows.json');
assert(winDoc.includes('AGPL-3.0'), 'docs/WINDOWS-RELEASING.md must document AGPL-3.0 source correspondence');
assert(winDoc.includes('anjuan-windows-release-dryrun.yml'), 'docs/WINDOWS-RELEASING.md must reference the dry-run workflow');

// 7. Tracked repository privacy / hygiene scan
const tracked = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' })
  .split(/\r?\n/u)
  .filter(Boolean);
const forbiddenTracked = tracked.filter(rel => (
  /(^|\/)\.env($|\.(?!example$))/iu.test(rel)
  || /\.(db|db-wal|db-shm|sqlite|sqlite3|key|pem|pfx|p12|jks|keystore)$/iu.test(rel)
  || /(^|\/)(approval\.json|preview-seal\.json)$/iu.test(rel)
));
assert.deepEqual(forbiddenTracked, [], 'forbidden sensitive/runtime files tracked in git: ' + forbiddenTracked.join(', '));

console.log(JSON.stringify({
  suite: 'phase5-release-readiness',
  version: pkg.version,
  license: pkg.license,
  lockedVersions,
  windowsProductName: winBuild.productName,
  windowsAppId: winBuild.appId,
  trackedFilesChecked: tracked.length,
  forbiddenTracked: 0,
  passed: true,
}));
