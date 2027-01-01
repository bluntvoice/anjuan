// 双向数据同步端到端集成测试（真实双进程：桌面端 + 远程服务器端）
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const repoRoot = path.resolve(import.meta.dirname, '..');

function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(err => (err ? reject(err) : resolve(port)));
    });
    srv.on('error', reject);
  });
}

async function waitForHealthz(baseUrl, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/healthz`);
      if (res.ok) return;
    } catch { /* retry */ }
    await new Promise(r => setTimeout(r, 120));
  }
  throw new Error(`server not ready: ${baseUrl}`);
}

async function startInstance({ name, remote = false, adminPass = 'AdminPass2026' }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `anjuan-sync-${name}-`));
  const dataDir = path.join(root, 'data');
  const filesDir = path.join(dataDir, remote ? 'files' : '案件夹');
  const dbPath = path.join(dataDir, 'anjian.db');
  fs.mkdirSync(filesDir, { recursive: true });

  const port = await findFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env,
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    PORT: String(port),
    DB_PATH: dbPath,
    ANJIAN_FILES_ROOT: filesDir,
    ...(remote ? { ANJIAN_PUBLIC_ORIGIN: baseUrl, ANJIAN_TRUST_PROXY: '0' } : {}),
  };
  delete env.ANJIAN_UNSAFE_NO_AUTH;

  // 初始化管理员账号
  execFileSync(process.execPath, [
    path.join(repoRoot, 'tools/init-admin.js'),
    '--username', 'admin',
    '--display-name', remote ? '服务器管理员' : '桌面管理员',
    '--password-stdin',
  ], { cwd: repoRoot, env, input: `${adminPass}\n`, stdio: ['pipe', 'pipe', 'pipe'] });

  const child = spawn(process.execPath, [path.join(repoRoot, 'server.js')], {
    cwd: repoRoot,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', chunk => { logs += chunk.toString(); });
  child.stderr.on('data', chunk => { logs += chunk.toString(); });

  try {
    await waitForHealthz(baseUrl);
  } catch (error) {
    child.kill();
    throw new Error(`${error.message}\n${logs}`);
  }

  async function req(route, { method = 'GET', body, cookie, headers = {} } = {}) {
    const res = await fetch(`${baseUrl}${route}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const setCookie = res.headers.get('set-cookie');
    let json = null;
    try { json = await res.json(); } catch { json = null; }
    return { status: res.status, json, setCookie: setCookie ? setCookie.split(';')[0] : null };
  }

  async function login(username = 'admin', password = adminPass) {
    const res = await req('/api/login', { method: 'POST', body: { username, password } });
    assert.equal(res.status, 200, `${name} login failed: ${JSON.stringify(res.json)}`);
    assert.ok(res.setCookie);
    return res.setCookie;
  }

  async function stop() {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise(resolve => {
        const t = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 5000);
        child.once('exit', () => { clearTimeout(t); resolve(); });
      });
    }
    try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  return { name, root, dataDir, filesDir, dbPath, port, baseUrl, req, login, stop, getLogs: () => logs };
}

async function run() {
  const desktop = await startInstance({ name: 'desktop', remote: false, adminPass: 'DesktopPass2026' });
  const server = await startInstance({ name: 'server', remote: true, adminPass: 'ServerPass2026' });

  try {
    const desktopCookie = await desktop.login('admin', 'DesktopPass2026');
    let serverCookie = await server.login('admin', 'ServerPass2026');

    // 1. 默认关闭离线边界与未认证拒绝
    const initialState = await desktop.req('/api/sync/state', { cookie: desktopCookie });
    assert.equal(initialState.status, 200);
    assert.equal(initialState.json.mode, 'desktop');
    assert.equal(initialState.json.desktop.enabled, false);

    const badTokenRes = await server.req('/api/sync/status', { headers: { 'X-Anjuan-Sync-Token': 'anjuan_sync_invalid' } });
    assert.equal(badTokenRes.status, 401);

    // 2. 在桌面端准备已有真实数据（案件 + 附件）
    const createdCase = await desktop.req('/api/cases', {
      method: 'POST',
      cookie: desktopCookie,
      body: {
        name: '甲公司诉乙公司技术合同纠纷',
        case_type: '民事',
        procedure: '一审',
        subsidiary: '甲子公司',
        department: '法务部',
        inhouse_lead: '张法务',
        note: '桌面初始备注',
        attributed_at: '2025-03-15',
        claims: ['支付服务费', '支付违约金'],
        award_items: [{ currency: 'USD', amount: '12.34' }, { currency: 'EUR', amount: '0.01' }],
        settled_items: [{ currency: 'USD', amount: '2' }],
        exposure_items: [{ currency: 'JPY', amount: '0', label: '预估' }],
        claim_items: [{ currency: 'CNY', amount: '1000', label: '服务费' }, { currency: 'USD', amount: '0.01' }],
      },
    });
    assert.equal(createdCase.status, 201, JSON.stringify(createdCase.json));
    const caseId = createdCase.json.id;

    // 写入两份本地附件（模拟桌面端已有案件夹文件）
    const caseDir = path.join(desktop.filesDir, '甲公司诉乙公司技术合同纠纷');
    fs.mkdirSync(caseDir, { recursive: true });
    fs.writeFileSync(path.join(caseDir, '证据A.txt'), 'desktop-evidence-A-content', 'utf8');
    fs.writeFileSync(path.join(caseDir, '证据B.bin'), Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]));

    // 3. 桌面端配对服务器并一键首次推送
    const connectRes = await desktop.req('/api/sync/connect', {
      method: 'POST',
      cookie: desktopCookie,
      body: {
        server_url: server.baseUrl,
        username: 'admin',
        password: 'ServerPass2026',
        label: '测试桌面端',
      },
    });
    assert.equal(connectRes.status, 200, JSON.stringify(connectRes.json));
    assert.equal(connectRes.json.desktop.enabled, true);
    assert.equal(connectRes.json.desktop.has_token, true);

    const firstPush = await desktop.req('/api/sync/now', { method: 'POST', cookie: desktopCookie, body: {} });
    assert.equal(firstPush.status, 200, JSON.stringify(firstPush.json));
    assert.equal(firstPush.json.result.status, 'pushed');
    assert.equal(firstPush.json.result.revision, 1);
    assert.equal(firstPush.json.result.uploaded_files, 2);

    // 服务器端现在使用来自桌面端的账号密码，重新登录并核对数据已完整到位（无需重启服务器进程！）
    serverCookie = await server.login('admin', 'DesktopPass2026');
    const serverCases = await server.req('/api/cases', { cookie: serverCookie });
    assert.equal(serverCases.status, 200);
    assert.equal(serverCases.json.length, 1);
    assert.equal(serverCases.json[0].name, '甲公司诉乙公司技术合同纠纷');
    assert.equal(serverCases.json[0].note, '桌面初始备注');
    assert.deepEqual(serverCases.json[0].claims, createdCase.json.claims);
    assert.deepEqual(serverCases.json[0].claim_items, createdCase.json.claim_items);
    for (const key of ['award_items', 'settled_items', 'exposure_items']) {
      assert.deepEqual(serverCases.json[0][key], createdCase.json[key]);
    }
    assert.equal(serverCases.json[0].attributed_at, '2025-03-15');
    assert.equal(
      fs.readFileSync(path.join(server.filesDir, '甲公司诉乙公司技术合同纠纷', '证据A.txt'), 'utf8'),
      'desktop-evidence-A-content',
    );
    assert.ok(fs.readFileSync(path.join(server.filesDir, '甲公司诉乙公司技术合同纠纷', '证据B.bin')).equals(Buffer.from([1, 2, 3, 4, 5, 6, 7, 8])));

    // 4. 桌面端新增一份附件并修改备注 -> 验证仅差量上传 1 份新附件（旧附件 0 字节秒传）
    fs.writeFileSync(path.join(caseDir, '证据C.txt'), 'desktop-evidence-C-new', 'utf8');
    const dCaseDetail1 = await desktop.req(`/api/cases/${caseId}`, { cookie: desktopCookie });
    const patchDesktop = await desktop.req(`/api/cases/${caseId}`, {
      method: 'PATCH',
      cookie: desktopCookie,
      body: { note: '桌面第二次修改', version: dCaseDetail1.json.case.version },
    });
    assert.equal(patchDesktop.status, 200, JSON.stringify(patchDesktop.json));

    const secondPush = await desktop.req('/api/sync/now', { method: 'POST', cookie: desktopCookie, body: {} });
    assert.equal(secondPush.status, 200, JSON.stringify(secondPush.json));
    assert.equal(secondPush.json.result.status, 'pushed');
    assert.equal(secondPush.json.result.revision, 2);
    assert.equal(secondPush.json.result.uploaded_files, 1, '已有同哈希附件不得重传');
    assert.equal(
      fs.readFileSync(path.join(server.filesDir, '甲公司诉乙公司技术合同纠纷', '证据C.txt'), 'utf8'),
      'desktop-evidence-C-new',
    );

    // 5. 测试变更后自动防抖同步（3 秒防抖）
    const cfgAuto = await desktop.req('/api/sync/config', {
      method: 'PUT',
      cookie: desktopCookie,
      body: { enabled: true, auto_sync: true, debounce_ms: 3000 },
    });
    assert.equal(cfgAuto.status, 200);

    const dCaseDetail2 = await desktop.req(`/api/cases/${caseId}`, { cookie: desktopCookie });
    const patchAuto = await desktop.req(`/api/cases/${caseId}`, {
      method: 'PATCH',
      cookie: desktopCookie,
      body: { note: '防抖自动同步验证', version: dCaseDetail2.json.case.version },
    });
    assert.equal(patchAuto.status, 200);

    // 等待防抖同步自动完成（最多轮询 8 秒）
    let syncedAuto = false;
    for (let i = 0; i < 40; i++) {
      await new Promise(r => setTimeout(r, 200));
      const srvCase = await server.req(`/api/cases/${caseId}`, { cookie: serverCookie });
      if (srvCase.json?.case?.note === '防抖自动同步验证') {
        syncedAuto = true;
        break;
      }
    }
    assert.equal(syncedAuto, true, '桌面端变更后应在防抖窗口结束后自动推送到服务器');

    // 先关闭自动同步以便精确控制接下来的 Pull 与冲突测试
    await desktop.req('/api/sync/config', {
      method: 'PUT',
      cookie: desktopCookie,
      body: { enabled: true, auto_sync: false },
    });

    // 6. 服务器端偶发编辑 + 上传新附件 -> 桌面端无本地改动，自动 Pull 到桌面端且桌面会话不断
    const sCaseDetail = await server.req(`/api/cases/${caseId}`, { cookie: serverCookie });
    const patchServer = await server.req(`/api/cases/${caseId}`, {
      method: 'PATCH',
      cookie: serverCookie,
      body: { note: '服务器手机端偶发编辑', version: sCaseDetail.json.case.version,
        settled_items: [{ currency: 'CNY', amount: '19' }, { currency: 'EUR', amount: '0.01' }],
        exposure_items: [],
        claims: ['支付服务费'], attributed_at: '', claim_items: [{ currency: 'EUR', amount: '100.01' }] },
    });
    assert.equal(patchServer.status, 200, JSON.stringify(patchServer.json));
    fs.writeFileSync(path.join(server.filesDir, '甲公司诉乙公司技术合同纠纷', '手机上传.txt'), 'mobile-upload-ok', 'utf8');

    const pullRes = await desktop.req('/api/sync/now', { method: 'POST', cookie: desktopCookie, body: {} });
    assert.equal(pullRes.status, 200, JSON.stringify(pullRes.json));
    assert.equal(pullRes.json.result.status, 'pulled');
    assert.equal(pullRes.json.result.downloaded_files, 1, '仅应差量下载新增的手机附件');

    // 验证桌面端登录 Cookie 在热替换 DB 后依然有效，且读取到服务器新内容
    const dCaseAfterPull = await desktop.req(`/api/cases/${caseId}`, { cookie: desktopCookie });
    assert.equal(dCaseAfterPull.status, 200, '热切换本地数据库后原会话应保持有效');
    assert.equal(dCaseAfterPull.json.case.note, '服务器手机端偶发编辑');
    assert.deepEqual(dCaseAfterPull.json.case.claims.map(row => row.content), ['支付服务费']);
    assert.deepEqual(dCaseAfterPull.json.case.claim_by_currency, { EUR: '10001' });
    assert.deepEqual(dCaseAfterPull.json.case.award_items, createdCase.json.award_items);
    assert.deepEqual(dCaseAfterPull.json.case.settled_by_currency, { CNY: '1900', EUR: '1' });
    assert.equal(dCaseAfterPull.json.case.settled_amount_fen, 1);
    assert.deepEqual(dCaseAfterPull.json.case.exposure_items, []);
    assert.equal(dCaseAfterPull.json.case.attributed_at, '');
    assert.equal(
      fs.readFileSync(path.join(caseDir, '手机上传.txt'), 'utf8'),
      'mobile-upload-ok',
    );

    // 7. 构造双端同时编辑 + 各自新增案件 + 桌面端新建账号 + 桌面新增附件 -> 触发冲突 -> 验证三段式差异对象
    const dBeforeConflict = await desktop.req(`/api/cases/${caseId}`, { cookie: desktopCookie });
    const sBeforeConflict = await server.req(`/api/cases/${caseId}`, { cookie: serverCookie });

    await desktop.req(`/api/cases/${caseId}`, {
      method: 'PATCH',
      cookie: desktopCookie,
      body: { note: '冲突-桌面胜出内容', stage: '举证', version: dBeforeConflict.json.case.version },
    });
    const desktopOnlyCase = await desktop.req('/api/cases', {
      method: 'POST',
      cookie: desktopCookie,
      body: { name: '仅桌面端新增测试案', case_type: '民事', procedure: '一审' },
    });
    assert.equal(desktopOnlyCase.status, 201);
    const desktopNewUser = await desktop.req('/api/users', {
      method: 'POST',
      cookie: desktopCookie,
      body: { username: 'editor_local', display_name: '桌面新建法务', password: 'EditorPass2026!', role_key: 'editor', data_scope: 'all' },
    });
    assert.equal(desktopNewUser.status, 201, JSON.stringify(desktopNewUser.json));
    fs.writeFileSync(path.join(caseDir, '冲突仅桌面附件.txt'), 'local-only-conflict-file', 'utf8');

    await server.req(`/api/cases/${caseId}`, {
      method: 'PATCH',
      cookie: serverCookie,
      body: { note: '冲突-服务器旧版内容', stage: '开庭', version: sBeforeConflict.json.case.version },
    });
    const serverOnlyCase = await server.req('/api/cases', {
      method: 'POST',
      cookie: serverCookie,
      body: { name: '仅服务器端新增测试案', case_type: '民事', procedure: '一审' },
    });
    assert.equal(serverOnlyCase.status, 201);

    const conflictSync = await desktop.req('/api/sync/now', { method: 'POST', cookie: desktopCookie, body: {} });
    assert.equal(conflictSync.status, 200);
    assert.equal(conflictSync.json.result.status, 'conflict');
    const conflict = conflictSync.json.result.conflict;
    assert.ok(conflict.local && conflict.remote && conflict.diff);
    assert.equal(conflict.local.users_count, 2);
    assert.equal(conflict.remote.users_count, 1);
    assert.ok(conflict.diff.cases.changed.some(c => c.id === caseId && c.reasons.some(r => r.includes('举证') && r.includes('开庭'))),
      '应精确标出双端阶段差异: ' + JSON.stringify(conflict.diff.cases));
    assert.ok(conflict.diff.files.only_local.some(f => f.path.endsWith('冲突仅桌面附件.txt')),
      '应标出仅桌面端附件差异');
    assert.equal(conflict.diff.users.has_diff, true);
    assert.ok(conflict.diff.users.only_local.some(u => u.username === 'editor_local'));
    assert.equal(JSON.stringify(conflict).includes('password_hash'), false, '冲突对象不得泄露密码哈希');

    const resolveDesktop = await desktop.req('/api/sync/resolve', {
      method: 'POST',
      cookie: desktopCookie,
      body: { resolution: 'use_desktop' },
    });
    assert.equal(resolveDesktop.status, 200, JSON.stringify(resolveDesktop.json));
    assert.equal(resolveDesktop.json.result.status, 'pushed');
    assert.ok(resolveDesktop.json.result.server_archive);

    const sAfterDesktopWin = await server.req(`/api/cases/${caseId}`, { cookie: serverCookie });
    assert.equal(sAfterDesktopWin.json.case.note, '冲突-桌面胜出内容');

    // 验证服务器归档库里确实完整保留着被覆盖前的「冲突-服务器旧版内容」
    const archivedServerDb = new Database(path.join(resolveDesktop.json.result.server_archive, 'anjian.db'), { readonly: true });
    try {
      const archivedRow = archivedServerDb.prepare('SELECT note FROM cases WHERE id = ?').get(caseId);
      assert.equal(archivedRow.note, '冲突-服务器旧版内容');
    } finally {
      archivedServerDb.close();
    }

    // 8. 再次构造双端冲突 -> 人工选择「以服务器端为准」并验证桌面端自动归档旧版
    const dBeforeConflict2 = await desktop.req(`/api/cases/${caseId}`, { cookie: desktopCookie });
    const sBeforeConflict2 = await server.req(`/api/cases/${caseId}`, { cookie: serverCookie });

    await desktop.req(`/api/cases/${caseId}`, {
      method: 'PATCH',
      cookie: desktopCookie,
      body: { note: '冲突2-桌面旧版内容', version: dBeforeConflict2.json.case.version },
    });
    await server.req(`/api/cases/${caseId}`, {
      method: 'PATCH',
      cookie: serverCookie,
      body: { note: '冲突2-服务器胜出内容', version: sBeforeConflict2.json.case.version },
    });

    const conflictSync2 = await desktop.req('/api/sync/now', { method: 'POST', cookie: desktopCookie, body: {} });
    assert.equal(conflictSync2.json.result.status, 'conflict');

    const resolveServer = await desktop.req('/api/sync/resolve', {
      method: 'POST',
      cookie: desktopCookie,
      body: { resolution: 'use_server' },
    });
    assert.equal(resolveServer.status, 200, JSON.stringify(resolveServer.json));
    assert.equal(resolveServer.json.result.status, 'pulled');
    assert.ok(resolveServer.json.result.local_archive);

    const dAfterServerWin = await desktop.req(`/api/cases/${caseId}`, { cookie: desktopCookie });
    assert.equal(dAfterServerWin.json.case.note, '冲突2-服务器胜出内容');

    const archivedDesktopDb = new Database(path.join(resolveServer.json.result.local_archive, 'anjian.db'), { readonly: true });
    try {
      const archivedRow = archivedDesktopDb.prepare('SELECT note FROM cases WHERE id = ?').get(caseId);
      assert.equal(archivedRow.note, '冲突2-桌面旧版内容');
    } finally {
      archivedDesktopDb.close();
    }

    // 9. 服务器吊销同步令牌 -> 桌面端立即失去同步权限
    const srvState = await server.req('/api/sync/state', { cookie: serverCookie });
    assert.equal(srvState.status, 200);
    assert.ok(srvState.json.server.tokens.length >= 1);
    const tokenId = srvState.json.server.tokens[0].id;
    const revokeRes = await server.req(`/api/sync/tokens/${tokenId}`, { method: 'DELETE', cookie: serverCookie });
    assert.equal(revokeRes.status, 200);

    const syncAfterRevoke = await desktop.req('/api/sync/now', { method: 'POST', cookie: desktopCookie, body: {} });
    assert.equal(syncAfterRevoke.status, 401);

    console.log(JSON.stringify({
      suite: 'bidirectional-sync-e2e',
      scenarios: 9,
      passed: true,
    }));
  } finally {
    await desktop.stop();
    await server.stop();
  }
}

run().catch(error => {
  console.error(error);
  process.exit(1);
});
