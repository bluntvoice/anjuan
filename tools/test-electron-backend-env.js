import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildBackendEnv, shouldRedirectTestUserData, TEST_USERDATA_ACK_SWITCH } from '../electron/backend-env.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

// ---- buildBackendEnv：两条 dataDir 路径必须真的落在 config.dataDir 下 ----
{
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'anjuan-backend-env-'));
  try {
  const config = {
    dataDir: fs.realpathSync.native(fixtureRoot),
    user: 'lawyer',
    passHash: 'not-a-real-hash',
  };
  const env = buildBackendEnv({ baseEnv: { PATH: '/usr/bin' }, config, port: 4321, internalKey: 'not-a-real-key' });

  for (const key of ['DB_PATH', 'ANJIAN_FILES_ROOT']) {
    const relative = path.relative(config.dataDir, env[key]);
    assert.equal(path.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${path.sep}`), false,
      `${key} 不得越出测试 dataDir`);
    assert.equal(
      env[key]?.startsWith(config.dataDir + path.sep) || env[key] === config.dataDir,
      true,
      `${key} 必须落在 config.dataDir 下，实际是 "${env[key]}"（dataDir="${config.dataDir}"）——` +
      '否则对应数据会写回已签名的 app 资源树本体，而不是用户选的数据目录'
    );
  }
  assert.equal(env.DB_PATH, path.join(config.dataDir, 'anjian.db'));
  assert.equal(env.ANJIAN_FILES_ROOT, path.join(config.dataDir, '案件夹'));
  assert.equal('ANJIAN_AGENT_SESSION_ROOT' in env, false);
  assert.notEqual(env.DB_PATH, env.ANJIAN_FILES_ROOT);


  assert.equal(env.PORT, '4321');
  assert.equal(env.NODE_ENV, 'production');
  assert.equal(env.HOST, '127.0.0.1');
  for (const key of ['ANJIAN_USER', 'ANJIAN_PASS_HASH', 'ANJIAN_INTERNAL_KEY', 'ANJIAN_INTERNAL_KEY_SOURCE']) {
    assert.equal(key in env, false, '旧认证字段不得成为后端正常登录权威');
  }
  assert.equal(env.PATH, '/usr/bin', 'baseEnv 必须被展开进结果（宿主 PATH 等继承变量不能丢）');
  assert.equal('DEEPSEEK_API_KEY' in env, false, '未配置 deepseekKey 时不应该凭空出现这个键');

  const envWithKey = buildBackendEnv({
    baseEnv: {}, config: { ...config, deepseekKey: 'sk-not-a-real-key' }, port: 1, internalKey: 'x',
  });
  assert.equal('DEEPSEEK_API_KEY' in envWithKey, false, 'Phase 1 不启用遗留 AI 配置');
  const poisoned = buildBackendEnv({ baseEnv: {
    ANJIAN_PUBLIC_ORIGIN: 'https://legal.example.com', ANJIAN_TRUST_PROXY: '1', ANJIAN_INIT_PASSWORD: 'unused',
    ANJIAN_AGENT_SESSION_ROOT: 'old', ANJIAN_USER: 'old', ANJIAN_PASS_HASH: 'old', ANJIAN_STATIC_TOKEN: 'old', ANJIAN_UNSAFE_NO_AUTH: '1',
    ANJIAN_INTERNAL_KEY: 'old', LEGALRAG_URL: 'https://untrusted.example', DEEPSEEK_API_KEY: 'old', NODE_OPTIONS: '--inspect',
  }, config, port: 1 });
  for (const key of ['ANJIAN_AGENT_SESSION_ROOT','ANJIAN_USER','ANJIAN_PASS_HASH','ANJIAN_STATIC_TOKEN','ANJIAN_UNSAFE_NO_AUTH','ANJIAN_INTERNAL_KEY','LEGALRAG_URL','DEEPSEEK_API_KEY','NODE_OPTIONS']) {
    assert.equal(key in poisoned, false, `继承环境不得打开 ${key}`);
  }

  for (const key of ['ANJIAN_PUBLIC_ORIGIN', 'ANJIAN_TRUST_PROXY', 'ANJIAN_INIT_PASSWORD']) {
    assert.equal(key in poisoned, false, '桌面后端必须隔离服务器配置 ' + key);
  }
  console.log('  [1/3] buildBackendEnv()：ok（DB_PATH/ANJIAN_FILES_ROOT 均在 dataDir 下且互不相同）');
  } finally {
    // Only this mkdtemp-created empty fixture is removed; never a configured data directory.
    fs.rmdirSync(fixtureRoot);
  }
}

// ---- shouldRedirectTestUserData：必须 env + argv 开关同时出现才生效 ----
{
  const hasSwitchTrue = () => true;
  const hasSwitchFalse = () => false;

  assert.equal(
    shouldRedirectTestUserData({}, hasSwitchTrue), false,
    '未设置 ANJIAN_TEST_USERDATA 时，即使 argv 开关存在也不该重定向'
  );
  assert.equal(
    shouldRedirectTestUserData({ ANJIAN_TEST_USERDATA: '/tmp/fake-userdata' }, hasSwitchFalse), false,
    '单独设置 env、没有 argv 开关时绝不能重定向——这正是本仓库审查记录里 F6 的病灶：本地非特权进程能 launchctl setenv 但不能给已安装应用注入 argv'
  );
  assert.equal(
    shouldRedirectTestUserData({ ANJIAN_TEST_USERDATA: '/tmp/fake-userdata' }, hasSwitchTrue), true,
    'env + argv 开关同时出现时才应该重定向'
  );
  assert.equal(
    shouldRedirectTestUserData({ ANJIAN_TEST_USERDATA: '' }, hasSwitchTrue), false,
    '空字符串等价未设置'
  );

  // hasSwitch 必须被问及本模块导出的确切开关名，不是随便什么名字都作数——
  // 防止调用方（main.js）不小心传一个检查错误 switch 名的闭包。
  let queriedName = null;
  shouldRedirectTestUserData({ ANJIAN_TEST_USERDATA: '/tmp/x' }, (name) => { queriedName = name; return true; });
  assert.equal(queriedName, TEST_USERDATA_ACK_SWITCH, `必须查询固定的开关名 "${TEST_USERDATA_ACK_SWITCH}"，实际查询了 "${queriedName}"`);

  const mainSource = fs.readFileSync(path.join(REPO_ROOT, 'electron/main.js'), 'utf8');
  assert.match(mainSource, /const isolatedTestRun = shouldRedirectTestUserData\(process\.env,/,
    '真实主进程须使用已测试的双条件隔离策略');
  assert.match(mainSource, /const initAutoUpdater = !preview && process\.platform === 'darwin' \? require\('\.\/updater'\)\.initAutoUpdater : null;/,
    '更新器仅在非预览的 macOS 环境加载');
  assert.match(mainSource, /if \(!isolatedTestRun\) initAutoUpdater\?\.\(mainWindow\)/,
    '隔离测试模式不得启动更新器');

  console.log('  [2/3] shouldRedirectTestUserData()：ok（env 与 argv 开关必须同时出现，单独 env 不生效）');
}

{
  const serverSrc = fs.readFileSync(path.join(REPO_ROOT, 'server.js'), 'utf8');
  assert.doesNotMatch(serverSrc, /AgentSupervisor|ANJIAN_AGENT_SESSION_ROOT/);
  console.log('  [3/3] server.js 无内置助理启动逻辑：ok');
}

console.log('electron backend-env 自检全部通过');
