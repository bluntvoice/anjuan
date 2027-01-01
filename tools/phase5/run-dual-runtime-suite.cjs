'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { parseArgs } = require('node:util');

const root = path.resolve(__dirname, '../..');
const args = parseArgs({
  options: {
    'report-json': { type: 'string' },
    'log-file': { type: 'string' },
    'temp-root': { type: 'string' },
  },
}).values;

const suite = [
  'tools/windows/test-windows-updater.js',
  'tools/phase2/test-case-stage-timeline.js',
  'tools/phase2/test-release-notes.js',
  'tools/phase5/test-app-changelog-and-server-update.js',
  'tools/phase5/test-lan-share.js',
  'tools/test-provenance.js',
  'tools/phase5/test-fact-chronology.js',
  'tools/phase5/test-claims-multi-amount-attribution.js',
  'tools/phase5/test-overview-xlsx.js',
  'tools/test-password-hash.js',
  'tools/test-startup-config.js',
  'tools/test-window-policy.js',
  'tools/test-trust-proxy.js',
  'tools/test-cn-datetime.js',
  'tools/test-reminder-plan.js',
  'tools/test-migration-032.js',
  'tools/test-auth-security.js',
  'tools/test-secret-box.js',
  'tools/phase1/test-local-migrations.js',
  'tools/phase1/test-identity-service.js',
  'tools/phase1/test-auth-revocation-streams.js',
  'tools/phase1/test-identity-backup.js',
  'tools/phase1/test-w05-paths.js',
  'tools/phase1/test-w05-shutdown.js',
  'tools/phase1/test-w05-wal-backup.js',
  'tools/phase2/test-case-services.js',
  'tools/phase2/test-case-business.js',
  'tools/phase2/test-workspace-renderer.js',
  'tools/phase4/test-account-reminder-worker.js',
  'tools/phase4/test-reminders-transfer-http.js',
  'tools/phase4/test-data-transfer-faults.js',
  'tools/windows/test-desktop-backend.js',
  'tools/phase5/test-e2e-integration.js',
  'tools/phase5/test-enterprise-case-scope.js',
  'tools/phase5/test-enterprise-p0-p1.js',
];

const electronExe = path.join(root, 'node_modules/electron/dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
assert(fs.existsSync(electronExe), 'locked Electron executable missing: ' + electronExe);
const electronVersion = fs.readFileSync(path.join(root, 'node_modules/electron/dist/version'), 'utf8').trim().replace(/^v/, '');

const baseTemp = fs.realpathSync.native(args['temp-root'] || os.tmpdir());
const runDir = path.join(baseTemp, 'p5-' + crypto.randomBytes(3).toString('hex'));
fs.mkdirSync(runDir, { recursive: true });
fs.writeFileSync(path.join(runDir, 'w0-fixture.json'), JSON.stringify({ purpose: 'anjuan-w0-synthetic-only' }) + '\n', 'utf8');
const outboundLog = path.join(runDir, 'outbound.jsonl');

const cleanBaseEnv = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !/^(ANJIAN_|ANJUAN_|LEGALRAG_|DEEPSEEK_|DB_PATH$|HOST$|PORT$|NODE_OPTIONS$|ELECTRON_RUN_AS_NODE$)/i.test(k))
);

const runtimes = [
  { name: 'node', bin: process.execPath, version: process.version, extraEnv: {} },
  { name: 'electron', bin: electronExe, version: electronVersion, extraEnv: { ELECTRON_RUN_AS_NODE: '1' } },
];

const results = [];
const logs = ['=== Phase 5 Synchronous Dual-Runtime Regression ==='];

try {
  // Sanity-check Electron runtime version before executing tests
  const probe = spawnSync(electronExe, ['-e', 'console.log(JSON.stringify({electron:process.versions.electron,node:process.versions.node}))'], {
    cwd: root,
    env: { ...cleanBaseEnv, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000,
  });
  assert.equal(probe.status, 0, 'Electron probe failed: ' + (probe.stderr || probe.error?.message || ''));
  const probed = JSON.parse(probe.stdout.trim());
  assert.equal(probed.electron, electronVersion, 'Electron runtime version mismatch');

  for (const rt of runtimes) {
    let idx = 0;
    for (const test of suite) {
      idx += 1;
      const own = path.join(runDir, rt.name[0] + String(idx).padStart(2, '0'));
      fs.mkdirSync(own, { recursive: true });
      const env = {
        ...cleanBaseEnv,
        ...rt.extraEnv,
        NODE_ENV: 'test',
        HOST: '127.0.0.1',
        TEMP: own,
        TMP: own,
        TMPDIR: own,
        R2_NETWORK_RESULTS: outboundLog,
        R2_RESOURCE_RESULTS: path.join(own, 'resources.json'),
      };
      const started = Date.now();
      const res = spawnSync(rt.bin, [path.join(root, test)], {
        cwd: root,
        env,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 180000,
        maxBuffer: 16 * 1024 * 1024,
      });
      const ms = Date.now() - started;
      const entry = {
        runtime: rt.name,
        runtimeVersion: rt.version,
        test,
        exitCode: res.status,
        signal: res.signal,
        error: res.error?.code || null,
        ms,
      };
      results.push(entry);
      const header = `[${rt.name}] ${test} => exit=${res.status} (${ms}ms)`;
      console.log(header);
      logs.push(header);
      if (res.stdout) logs.push(res.stdout.trimEnd());
      if (res.stderr) logs.push(res.stderr.trimEnd());
      if (res.status !== 0 || res.error) {
        if (res.stdout) process.stdout.write(res.stdout);
        if (res.stderr) process.stderr.write(res.stderr);
        throw new Error(`Test failed: [${rt.name}] ${test} (exit=${res.status}, error=${res.error?.code || 'none'})`);
      }
    }
  }

  assert(!fs.existsSync(outboundLog), 'Unexpected outbound traffic attempted in isolated regression.');

  const report = {
    startedAt: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    electron: electronVersion,
    electronEmbeddedNode: probed.node,
    totalRuns: results.length,
    passedRuns: results.filter(r => r.exitCode === 0 && !r.error).length,
    outboundTrafficDetected: false,
    results,
  };
  if (args['report-json']) {
    fs.mkdirSync(path.dirname(args['report-json']), { recursive: true });
    fs.writeFileSync(args['report-json'], JSON.stringify(report, null, 2) + '\n', 'utf8');
  }
  if (args['log-file']) {
    fs.mkdirSync(path.dirname(args['log-file']), { recursive: true });
    fs.writeFileSync(args['log-file'], logs.join('\n') + '\n', 'utf8');
  }
  console.log(JSON.stringify({
    suite: 'phase5-dual-runtime',
    node: process.version,
    electron: electronVersion,
    electronEmbeddedNode: probed.node,
    totalRuns: report.totalRuns,
    passedRuns: report.passedRuns,
    outboundTrafficDetected: false,
  }));
} finally {
  fs.rmSync(runDir, { recursive: true, force: true });
}
