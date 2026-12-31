import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { TestResources, bounded } from '../phase1/test-resources.js';
import { audit, deployment, markdown } from '../../public/js/deploy-config.js';
import { resolveStartupConfig } from '../../src/lib/startup-config.js';

const resources = new TestResources(import.meta.url);
const root = resources.directory(fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'anjuan-remote-')));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(ANJIAN_|LEGALRAG_|DEEPSEEK_|NODE_OPTIONS$|DB_PATH$|HOST$|PORT$)/i.test(key)));
Object.assign(env, { NODE_ENV: 'production', HOST: '127.0.0.1', PORT: '0',
  DB_PATH: path.join(root, 'anjian.db'), ANJIAN_FILES_ROOT: path.join(root, 'files') });
fs.mkdirSync(env.ANJIAN_FILES_ROOT);
const options = { cwd: path.resolve(import.meta.dirname, '../..'), windowsHide: true, env };
const password = randomBytes(12).toString('base64');
const https = 'https://legal.example.com';
const trial = 'http://203.0.113.10:3000';

function verifyAiGuide(input, it) {
  const { mode, origin, port, dir, proxy } = input;
  const plan = deployment({ ...input, workflow: 'ai' });
  const md = markdown(plan);
  assert.equal(plan.route, it.route);
  assert.equal(plan.steps.length, 3);
  assert.deepEqual(plan.steps[2].checks, it.steps[3].checks);
  assert.match(md, /^# 案卷 · AI 代部署申请与指令包/);
  assert.equal(audit.length, 6);
  for (const [label, text] of audit) assert(md.includes(label) && md.includes(text));
  for (const check of plan.steps[2].checks) assert(md.includes(check));
  const [request, prompt] = plan.steps.slice(0, 2).map(({ blocks }) => {
    const [title, format, content] = blocks[0];
    assert.equal(format, 'markdown');
    assert(content.includes(title) && md.includes(content));
    for (const value of [mode, origin, port, dir, proxy ?? '隔离网络直连']) assert(content.includes(value));
    return content;
  });
  assert.match(request, /最小信息与临时权限申请单[\s\S]+无需永久 root/);
  assert(request.includes('Docker Engine 28+ 和 Compose v2') && request.includes('Ubuntu 22.04 和 Node.js 22'));
  assert.match(request, /单台执行机.*TCP 22.*一次性部署公钥.*受限 sudo.*docker/);
  assert.match(request, /云助手.*TAT.*无需开放公网 SSH/);
  assert.match(request, /自动备份.*nginx -t.*caddy validate.*校验后再重载/);
  assert.match(request, /删除.*临时上传文件.*临时 SSH 公钥.*收回.*临时端口/);
  assert.match(prompt, /标准化一键代部署指令[\s\S]+<服务器 IP>[\s\S]+<登录账号\/通道>/);
  assert(prompt.includes('ANJIAN_PUBLIC_ORIGIN=' + origin));
  assert(prompt.includes('ANJIAN_TRUST_PROXY=' + (mode === 'trial' ? 0 : 1)));
  assert(prompt.includes('DB_PATH=' + (mode === 'compose' ? '/app/data' : dir) + '/anjian.db'));
  assert.match(prompt, /仅对空库.*tools\/init-admin\.js --password-stdin.*严禁写入命令参数、历史记录、配置文件/);
  const sequence = ['只读探测', 'git archive', 'SHA-256', '生成 .env', '初始化首位管理员',
    '/healthz', '{"ok":true}', ...(mode === 'trial' ? [] :
      ['自动备份', '增量合并', proxy === 'Nginx' ? 'nginx -t' : 'caddy validate', '通过后才可重载',
        'HttpOnly; Secure; SameSite=Lax']), '只读账号写入返回 403', '/internal/*', '强制收尾',
    '删除本次临时上传目录', '临时部署公钥', '变更与清理回执', '修改的文件', '备份路径', '需收回的临时端口'];
  let position = -1;
  for (const token of sequence) {
    position = prompt.indexOf(token, position + 1);
    assert.notEqual(position, -1, '指令缺失或顺序错误：' + token);
  }
  if (mode === 'trial') {
    assert.match(prompt, /HTTP 明文试用不带 Secure/);
    assert.doesNotMatch(prompt, /<反代配置路径>|nginx -t|caddy validate|ANJIAN_TRUST_PROXY=1/);
  } else {
    assert(prompt.includes('<反代配置路径>'));
    assert(prompt.includes(mode === 'compose' ? '127.0.0.1:' + port + ':3000' : 'HOST=127.0.0.1、PORT=' + port));
  }
  assert.doesNotMatch(md, /(?:curl|wget)[^\n]*\||ANJIAN_INIT_PASSWORD|--password\s|ANJIAN_UNSAFE_NO_AUTH=1|PRIVATE KEY|(?:password|secret|token)\s*=/i);
  for (const ip of md.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g) ?? []) {
    assert(['127.0.0.1', '0.0.0.0', '203.0.113.10'].includes(ip));
  }
}

function verifyGuide() {
  const defaults = { mode: 'compose', proxy: 'Nginx', origin: https, port: '3100', dir: '/srv/anjuan/data' };
  assert.deepEqual(deployment(defaults), deployment({ ...defaults, workflow: 'it' }));
  assert.throws(() => deployment({ ...defaults, workflow: 'other' }));
  for (const mode of ['compose', 'systemd', 'trial']) {
    for (const proxy of mode === 'trial' ? [undefined] : ['Nginx', 'Caddy']) {
      const origin = mode === 'trial' ? 'http://203.0.113.10:3100' : https + ':8443';
      const input = { ...defaults, mode, proxy, origin };
      const plan = deployment(input);
      verifyAiGuide(input, plan);
      assert.equal(plan.steps.length, mode === 'trial' ? 4 : 5);
      const md = markdown(plan);
      const env = Object.fromEntries(plan.steps[0].blocks[0][2].split('\n').map(row => row.split('=')));
      assert.deepEqual(resolveStartupConfig(env, { identityMode: true }).publicOrigins, [origin]);
      assert.equal(env.ANJIAN_TRUST_PROXY, mode === 'trial' ? '0' : '1');
      assert.equal(env.HOST, mode === 'systemd' ? '127.0.0.1' : '0.0.0.0');
      assert.equal(env.PORT, mode === 'compose' ? '3000' : '3100');
      assert.match(md, /AGPL-3\.0-only/);
      assert.match(md, /tools\/init-admin\.js --username admin --password-stdin/);
      assert.match(md, /127\.0\.0\.1:3100\/healthz/);
      assert.doesNotMatch(md, /(?:curl|wget)[^\n]*\||ANJIAN_INIT_PASSWORD|--password\s|ANJIAN_UNSAFE_NO_AUTH=1/i);
      for (const step of plan.steps) for (const [, , code] of step.blocks) assert(md.includes(code));
      if (mode === 'compose') {
        assert(md.includes('127.0.0.1:3100:3000') && md.includes('/srv/anjuan/data:/app/data'));
        assert.match(md, /docker compose run --rm -T --no-deps anjuan node/);
      } else {
        assert.equal(env.DB_PATH, defaults.dir + '/anjian.db');
        assert.equal(env.ANJIAN_FILES_ROOT, defaults.dir + '/files');
        if (mode === 'systemd') assert.match(md, /User=anjuan\nGroup=anjuan/);
      }
      if (mode === 'trial') {
        assert.doesNotMatch(md, /版本升级与回滚/);
        assert.doesNotMatch(md, /proxy_pass|reverse_proxy|Caddyfile|nginx\.conf/);
        assert.match(md, /明文/);
      } else {
        const upgrade = plan.steps.at(-1);
        assert.equal(upgrade.title, '版本升级与回滚（常规变更）');
        const [change, rollback] = upgrade.blocks.map(block => block[2]);
        const stop = mode === 'compose' ? 'docker compose stop anjuan' : 'systemctl stop anjuan';
        const build = mode === 'compose' ? 'docker compose build anjuan' : 'npm ci --omit=dev --ignore-scripts';
        for (const [script, tokens] of [
          [change, [stop, 'cp -a ' + defaults.dir, 'cp -a .env', 'sha256sum -c', 'unzip', build, '127.0.0.1:3100/healthz']],
          [rollback, [stop, 'failed-data', 'cp -a "$backup/data" ' + defaults.dir, 'cp -a "$backup/app"',
            mode === 'compose' ? 'docker tag' : 'systemctl start anjuan', '127.0.0.1:3100/healthz']],
        ]) {
          let offset = 0;
          for (const token of tokens) {
            const position = script.indexOf(token, offset);
            assert(position >= 0, '升级或回滚步骤缺失或顺序错误：' + token);
            offset = position + token.length;
          }
        }
        assert.match(md, /服务器禁止应用内自更新/);
        assert.match(md, /「关于」确认对应版本号及本地更新日志/);
        assert(md.includes(proxy === 'Caddy' ? 'header_up Host {hostport}' : 'proxy_set_header Host $http_host'));
        assert(md.includes('X-Forwarded-For') && md.includes('X-Forwarded-Proto'));
      }
    }
  }
  for (const bad of [
    { mode: 'unknown' }, { proxy: 'unknown' }, { port: '65536' }, { port: '3000;id' }, { port: '80' },
    { dir: '/' }, { dir: '/srv/../etc' }, { dir: '/srv/$(id)' }, { dir: '/srv/data\nUser=root' },
    { origin: trial }, { origin: https + '/case' }, { origin: https + ':3100' }, { origin: https + '#x' },
    { origin: 'https://user@legal.example.com' }, { origin: 'https://legal.example.com;id' },
    { mode: 'trial', origin: trial }, { mode: 'trial', origin: 'http://999.0.0.1:3100' },
  ]) {
    for (const workflow of ['it', 'ai']) assert.throws(() => deployment({ ...defaults, ...bad, workflow }));
  }
}

function run(args, input, extra = {}) {
  const result = spawnSync(process.execPath, args, { ...options, env: { ...env, ...extra },
    input, encoding: 'utf8', timeout: 20000 });
  if (result.error) throw result.error;
  assert.equal(result.signal, null);
  assert.ok(!(result.stdout + result.stderr).includes(password), '密码不可出现在输出中');
  return result;
}

async function start(origins, trust) {
  const child = resources.child(spawn(process.execPath, ['server.js'], { ...options,
    env: { ...env, ANJIAN_PUBLIC_ORIGIN: origins, ANJIAN_TRUST_PROXY: trust } }));
  let log = '', errors = '';
  child.stderr.on('data', chunk => { errors += chunk; });
  return bounded(new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', () => reject(new Error('服务提前退出 ' + errors)));
    child.stdout.on('data', chunk => {
      log += chunk;
      const match = log.match(/127\.0\.0\.1:(\d+)\) remote origins=(\d+)/);
      if (match) resolve({ child, port: Number(match[1]), count: Number(match[2]) });
    });
  }), 'remote server startup', 20000);
}

// 始终只连接本机，用真实 HTTP 头模拟代理或手机浏览器，不解析示例域名。
function request(port, route, headers, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: route, method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', ...headers }, signal: AbortSignal.timeout(8000) }, res => {
      let data = '';
      res.setEncoding('utf8').on('data', chunk => { data += chunk; });
      res.on('error', reject);
      res.on('end', () => {
        let json;
        try { json = JSON.parse(data); } catch { /* 页面可返回 HTML */ }
        resolve({ status: res.statusCode, json, cookie: res.headers['set-cookie']?.[0], location: res.headers.location, data });
      });
    });
    req.on('error', reject);
    req.end(body && JSON.stringify(body));
  });
}

async function exercise(origins, secure) {
  const { child, port, count } = await start(origins, secure ? '1' : '0');
  assert.equal(count, origins.split(',').length);
  const Origin = secure ? https : trial;
  const Host = new URL(Origin).host;
  const headers = { Host, Origin };
  if (secure) headers['X-Forwarded-Proto'] = 'https';
  for (const local of ['127.0.0.1', 'localhost', '[::1]']) {
    const host = local + ':' + port;
    assert.equal((await request(port, '/healthz', { Host: host, Origin: 'http://' + host })).json.ok, true);
  }
  assert.equal((await request(port, '/api/cases', { Host })).status, 401);
  assert.equal((await request(port, '/api/app/changelog', { Host })).status, 401);
  assert.equal((await request(port, '/api/app/update-check', headers, {})).status, 401);
  const login = await request(port, '/api/login', headers, { username: 'admin', password });
  assert.equal(login.status, 200);
  assert.equal(login.json.user.role_key, 'admin');
  assert.equal(login.json.user.display_name, 'admin');
  const [token, ...flags] = login.cookie.split('; ');
  assert.ok(flags.includes('HttpOnly') && flags.includes('SameSite=Lax'));
  assert.equal(flags.includes('Secure'), secure);
  headers.Cookie = token;
  const local = await request(port, '/api/app/changelog', headers);
  assert.equal(local.status, 200);
  assert(local.json.notes && local.json.version);
  const anonymous = await request(port, '/deploy.html', { Host });
  assert.equal(anonymous.status, 302);
  assert.equal(anonymous.location, '/login.html');
  const guide = await request(port, '/deploy.html', headers);
  assert.equal(guide.status, 200);
  assert.match(guide.data, /给公司 IT \/ 信息安全团队的安全与合规清单/);
  const csp = guide.data.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  assert.match(csp, /(?:^|; )connect-src 'none';/);
  assert.match(csp, /default-src 'self';.*form-action 'none'; base-uri 'none'; object-src 'none'/);
  assert.doesNotMatch(guide.data, /(?:src|href)=["'](?!\/(?!\/))/i);
  const skinScript = guide.data.match(/<script>(.*?)<\/script>/s)[1];
  const hash = createHash('sha256').update(skinScript).digest('base64');
  assert(csp.includes(`script-src 'self' 'sha256-${hash}';`));
  if (secure && count === 1) {
    for (const role_key of ['editor', 'viewer']) {
      const account = { username: role_key, password: randomBytes(12).toString('base64') };
      assert.equal((await request(port, '/api/users', headers, { ...account, role_key })).status, 201);
      const session = await request(port, '/api/login', { Host, Origin, 'X-Forwarded-Proto': 'https' }, account);
      assert.equal(session.status, 200);
      const page = await request(port, '/deploy.html', { Host, Cookie: session.cookie.split(';')[0] });
      assert.equal(page.status, 200);
      assert.equal(page.data, guide.data);
      const userHeaders = { ...headers, Cookie: session.cookie.split(';')[0] };
      assert.deepEqual((await request(port, '/api/app/changelog', userHeaders)).json, local.json);
      const denied = await request(port, '/api/app/update-check', userHeaders, {});
      assert.equal(denied.status, 403);
      assert.equal(denied.json.code, 'update_check_admin_required');
    }
  }
  assert.equal((await request(port, '/api/cases', headers)).status, 200);
  const name = count > 1 ? '多源测试案' : secure ? '代理测试案' : '直连测试案';
  const created = await request(port, '/api/cases', headers, { name });
  assert.equal(created.status, 201);
  const cases = await request(port, '/api/cases', { Host: Host.toUpperCase(), Cookie: token });
  assert.equal(cases.status, 200);
  assert.ok(cases.json.some(row => row.id === created.json.id));
  const overview = await request(port, '/api/case-overview', headers);
  assert.equal(overview.status, 200);
  assert.ok(overview.json.summary);
  for (const invalid of [
    { Host: 'evil.example', 'X-Forwarded-Host': Host }, { Origin: 'https://evil.example' },
    { Host: new URL(Origin).hostname + ':3001' }, { Origin: secure ? trial : https },
    { Origin: 'http://localhost:' + port }, { Origin: 'null' }, { Origin: '' },
    { Host: 'localhost:' + port }, { Origin: Origin + '/' },
    { Origin: (secure ? 'http://' : 'https://') + Host },
  ]) {
    const denied = await request(port, '/api/cases', { ...headers, ...invalid });
    assert.equal(denied.status, 403);
    assert.equal(denied.json.code, 'request_origin_invalid');
  }
  assert.equal((await request(port, '/login.html', { Host: 'evil.example' })).status, 403);
  const closed = once(child, 'close');
  child.kill();
  await bounded(closed, 'server shutdown');
}

let failure;
try {
  verifyGuide();
  const init = ['tools/init-admin.js', '--password-stdin'];
  for (const size of [7, 21]) {
    const rejected = run(init, 'x'.repeat(size) + '\n');
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /8–20/);
  }
  const first = run(init, password + '\r\n');
  assert.equal(first.status, 0, first.stderr);
  const again = run(init, randomBytes(12).toString('base64'));
  assert.equal(again.status, 1);
  assert.match(again.stderr, /管理员已初始化/);
  const second = run(['tools/init-admin.js', '--username', 'tester', '--display-name', '测试管理员'],
    undefined, { DB_PATH: path.join(root, 'alternate.db'), ANJIAN_INIT_PASSWORD: password });
  assert.equal(second.status, 0, second.stderr);
  const denied = run(['server.js'], undefined, { HOST: '0.0.0.0' });
  assert.equal(denied.status, 1);
  assert.match(denied.stderr, /案卷首版仅支持回环监听/);
  await exercise(https, true);
  await exercise(trial, false);
  await exercise(https + ',' + trial, true);
} catch (error) {
  failure = error;
  throw error;
} finally {
  await resources.finish(failure);
}
console.log('remote access: admin initialization, HTTPS, direct HTTP and origin isolation passed');
