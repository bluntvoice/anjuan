'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { parseArgs } = require('node:util');

const root = path.resolve(__dirname, '../..');
const args = parseArgs({ options: {
  out: { type: 'string' },
  rehearsal: { type: 'string' },
  version: { type: 'string' },
  dir: { type: 'boolean' },
} }).values;
const config = require('../../build/windows.json');
const lock = require('../../package-lock.json');
const product = require('../../package.json');

if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Windows x64 is required');
if (!args.out || !path.isAbsolute(args.out)) throw new Error('Provide an absolute, new --out directory');
const out = path.resolve(args.out);
const relative = path.relative(root, out);
if (relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))) {
  throw new Error('Build output must be outside the source worktree');
}
if (fs.existsSync(out)) throw new Error('Build output already exists; use a new directory');
if (args.version && (!args.rehearsal || !/^\d+\.\d+\.\d+$/.test(args.version))) {
  throw new Error('Version overrides are reserved for rehearsal builds');
}
if (args.rehearsal && !/^[a-z][a-z0-9-]{0,23}$/.test(args.rehearsal)) throw new Error('Invalid rehearsal identity');

for (const name of ['electron', 'electron-builder', 'better-sqlite3']) {
  if (require(name + '/package.json').version !== lock.packages['node_modules/' + name].version) {
    throw new Error('Installed dependency differs from the lockfile: ' + name);
  }
}
const dist = path.join(root, 'node_modules/electron/dist');
const electronVersion = lock.packages['node_modules/electron'].version;
if (fs.readFileSync(path.join(dist, 'version'), 'utf8').trim().replace(/^v/, '') !== electronVersion) {
  throw new Error('Electron distribution version differs from the lockfile');
}
if (args.rehearsal) {
  const name = 'anjuan-p3-' + args.rehearsal;
  config.appId += '.rehearsal.' + args.rehearsal;
  config.productName = '案卷 研发验收 ' + args.rehearsal;
  config.executableName = name;
  config.nsis.shortcutName = config.productName;
  config.nsis.uninstallDisplayName = config.productName;
  config.extraMetadata = { ...config.extraMetadata, productName: config.productName, anjuanPreviewCandidate: true };
  config.artifactName = name + '-${version}-${arch}-setup.${ext}';
}
if (args.version) config.extraMetadata.version = args.version;
config.directories = { output: path.join(out, 'artifacts') };
config.electronDist = dist;
config.electronVersion = electronVersion;

const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function filesAt(folder) {
  return fs.readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap(entry => {
    const file = path.join(folder, entry.name);
    if (entry.isDirectory()) return filesAt(file);
    if (!entry.isFile() || fs.lstatSync(file).nlink !== 1) throw new Error('Nonregular build artifact: ' + file);
    return [file];
  });
}
function write(name, data) {
  const file = path.join(out, name);
  fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
  fs.renameSync(file + '.tmp', file);
}
fs.mkdirSync(out);
const artifacts = path.join(out, 'artifacts');
const unpacked = path.join(artifacts, 'win-unpacked');
const png = fs.readFileSync(path.join(root, 'build/icon.iconset/icon_256x256.png'));
if (png.readUInt32BE(16) !== 256 || png.readUInt32BE(20) !== 256) throw new Error('Unexpected Windows icon input');
const ico = Buffer.alloc(22);
ico.writeUInt16LE(1, 2);
ico.writeUInt16LE(1, 4);
ico.writeUInt16LE(1, 10);
ico.writeUInt16LE(32, 12);
ico.writeUInt32LE(png.length, 14);
ico.writeUInt32LE(ico.length, 18);
const iconPath = path.join(out, 'app.ico');
fs.writeFileSync(iconPath, Buffer.concat([ico, png]), { flag: 'wx' });
config.win.icon = iconPath;
const settings = path.join(out, 'builder.json');
write('builder.json', config);

function prepareDirectNsisDir(nsisVersion) {
  if (process.env.ELECTRON_BUILDER_NSIS_DIR || !nsisVersion || nsisVersion === '0.0.0') return null;
  const output = execFileSync(process.execPath, [
    '-e',
    "const { getMakeNsisPath } = require('app-builder-lib/out/toolsets/windows'); getMakeNsisPath(process.argv[1]).then(r => process.stdout.write('\\nANJUAN_NSIS_PATH=' + r.path + '\\n'));",
    nsisVersion,
  ], { cwd: root, encoding: 'utf8', windowsHide: true });
  const match = output.match(/^ANJUAN_NSIS_PATH=(.+)$/m);
  if (!match) throw new Error('Could not resolve NSIS path for toolset ' + nsisVersion);
  const resolved = match[1].trim();
  if (!resolved.toLowerCase().endsWith('.cmd')) return null;
  const bundleRoot = path.dirname(resolved);
  const windowsDir = path.join(bundleRoot, 'windows');
  const makensisExe = path.join(windowsDir, 'Bin', 'makensis.exe');
  if (!fs.existsSync(makensisExe)) throw new Error('Direct NSIS binary missing: ' + makensisExe);
  const directDir = path.join(out, 'nsis-direct');
  fs.cpSync(windowsDir, directDir, { recursive: true });
  const elevateExe = path.join(bundleRoot, 'elevate.exe');
  if (fs.existsSync(elevateExe)) fs.copyFileSync(elevateExe, path.join(directDir, 'elevate.exe'));
  return directDir;
}

function build(stage, flags, configPath, extraEnv = {}) {
  const result = spawnSync(process.execPath, [
    path.join(root, 'node_modules/electron-builder/out/cli/cli.js'), ...flags,
    '--publish', 'never', '--config', configPath,
  ], { cwd: root, stdio: 'inherit', env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false', ...extraEnv } });
  write(stage + '-exit.json', { exitCode: result.status, signal: result.signal, error: result.error?.code ?? null });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
build('unpack', ['--win', '--x64', '--dir'], settings);
const version = args.version ?? product.version;
const executableName = config.executableName + '.exe';
const payload = filesAt(unpacked);
const installPaths = payload.map(file => path.relative(unpacked, file));
if (installPaths.some(name => /[\r\n\t]/.test(name))) throw new Error('Unexpected payload filename');
const payloadManifest = path.join(unpacked, '.anjuan-install-manifest');
const inventory = [config.appId + '\t' + version + '\t' + executableName,
  ...payload.map((file, index) => hash(file) + '\t' + installPaths[index])];
fs.writeFileSync(payloadManifest, inventory.join('\n') + '\n', { flag: 'wx' });
if (!args.dir) {
  const csc = path.join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
  const guard = path.join(out, 'anjuan-install-guard.exe');
  const compiled = spawnSync(csc, ['/nologo', '/target:exe', '/platform:x64', '/out:' + guard,
    path.join(root, 'tools/windows/InstallGuard.cs')], { windowsHide: true, stdio: 'inherit' });
  write('guard-exit.json', { exitCode: compiled.status, signal: compiled.signal, error: compiled.error?.code ?? null });
  if (compiled.status !== 0) process.exit(compiled.status ?? 1);
  const include = path.join(out, 'installer.nsh');
  const maxLength = Math.max(...installPaths.map(name => name.length), ('Uninstall ' + executableName).length);
  const defines = '!define ANJUAN_INSTALL_GUARD "' + guard + '"\n!define ANJUAN_PAYLOAD_PATH_LENGTH ' + maxLength + '\n';
  fs.writeFileSync(include, defines + fs.readFileSync(path.join(root, 'build/windows-installer.nsh'), 'utf8'), { flag: 'wx' });
  config.nsis.include = include;
  const installerSettings = path.join(out, 'installer-builder.json');
  write('installer-builder.json', config);
  // Avoid cross-spawn@7.1.2 .cmd batch quote-doubling against nsis@1.2.1 makensis.cmd
  // by invoking the verified NSIS 3.12 makensis.exe PE directly via ELECTRON_BUILDER_NSIS_DIR.
  const directNsisDir = prepareDirectNsisDir(config.toolsets?.nsis);
  build('nsis', ['--win', 'nsis', '--x64', '--prepackaged', unpacked], installerSettings,
    directNsisDir ? { ELECTRON_BUILDER_NSIS_DIR: directNsisDir } : {});
}
const app = path.join(unpacked, 'resources', 'app');
const inputs = ['server.js', 'src', 'public', 'rules', 'electron'].flatMap(name => {
  const source = path.join(root, name);
  return fs.statSync(source).isDirectory() ? filesAt(source) : [source];
}).filter(file => fs.existsSync(path.join(app, path.relative(root, file))));
for (const file of inputs) {
  if (hash(file) !== hash(path.join(app, path.relative(root, file)))) throw new Error('Packaged source changed: ' + file);
}
const packaged = require(path.join(app, 'package.json'));
if (packaged.version !== version || packaged.productName !== config.productName) {
  throw new Error('Packaged product metadata differs');
}
write('build-manifest.json', {
  gitHead: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  productName: config.productName,
  appId: config.appId,
  version,
  electron: electronVersion,
  lockSha256: hash(path.join(root, 'package-lock.json')),
  installInventorySha256: hash(payloadManifest),
  worktreeDiffSha256: createHash('sha256').update(execFileSync('git', ['diff', '--binary', 'HEAD'], { cwd: root, maxBuffer: 16 * 1024 * 1024 })).digest('hex'),
  packagedSources: Object.fromEntries(inputs.map(file => [path.relative(root, file).split(path.sep).join('/'), hash(file)])),
  files: Object.fromEntries(filesAt(artifacts).map(file => [path.relative(artifacts, file).split(path.sep).join('/'), hash(file)])),
});
