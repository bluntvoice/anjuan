export const modes = {
  compose: '公司内网 Docker Compose + HTTPS 反代（推荐）',
  systemd: 'Ubuntu Linux 原生 Node 22 + systemd',
  trial: '个人试用服务器（直连 IP:端口）',
};

export const audit = [
  ['网络边界', '应用默认 100% 离线零外联。官方汇率开关默认关闭，仅管理员开启后查询中国外汇交易中心与中国银行。构建依赖和证书由 IT 单独准备。'],
  ['源码与许可', 'AGPL-3.0-only 开源，可全量审计。核对交付源码、LICENSE、依赖锁文件及 Dockerfile，按许可向远程用户提供对应源码。'],
  ['运行架构', '单进程 Node.js + SQLite，无外部数据库或消息中间件。每份数据只运行一个服务实例。'],
  ['最小权限', '服务以非 root 用户运行。生产方案只在宿主机回环地址向同机反代提供端口，容器内监听所有接口。个人 HTTP 试用例外。'],
  ['访问防护', '远程访问必须设置 ANJIAN_PUBLIC_ORIGIN。校验 Host 和随请求发送的同源 Origin，防范 Host 注入与 CSRF。HTTPS 会话使用 HttpOnly、Secure、SameSite=Lax，配合登录失败限流、行级权限及操作审计。'],
  ['数据落点', '业务数据只保存在 DB_PATH 指定数据库所在目录及 ANJIAN_FILES_ROOT 案件夹。停服后一起备份，包含密钥与 SQLite 辅助文件。另行管控导出副本、备份与代理日志。'],
];

function validate({ mode, origin, port, dir, proxy }) {
  const trial = mode === 'trial';
  if (!Object.hasOwn(modes, mode) || (!trial && !['Nginx', 'Caddy'].includes(proxy))) {
    throw new Error('请选择有效的部署模式与反向代理。');
  }
  if (!/^[1-9]\d{3,4}$/.test(port) || Number(port) < 1024 || Number(port) > 65535) {
    throw new Error('非 root 服务端口须为 1024–65535 的整数。');
  }
  // 同一目录会写入 Bash、Compose 和 systemd，按路径段限制字符，拒绝插值和路径穿越。
  if (!/^\/[a-zA-Z0-9_-][\w.-]*(?:\/[a-zA-Z0-9_-][\w.-]*)+$/.test(dir) ||
      dir.split('/').some(part => part.length > 255) || /^\/(?:dev|sys|proc|etc|bin|sbin|usr|boot)(?:\/|$)/.test(dir)) {
    throw new Error('请填写至少两级的专用绝对路径，如 /srv/anjuan/data。目录名只用英文字母、数字、点、短横线或下划线，不能以点开头。');
  }
  const match = /^(https?):\/\/([a-z0-9.-]+)(?::([1-9]\d{0,4}))?\/?$/i.exec(origin);
  if (!match || !URL.canParse(origin)) throw new Error('请填写完整访问地址，不含账号、路径、查询或片段。');
  const url = new URL(origin);
  const host = url.hostname;
  const ip = /^\d+\.\d+\.\d+\.\d+$/.test(host);
  if (host !== match[2].toLowerCase()) throw new Error('请填写标准域名或完整的十进制 IPv4 地址。');
  if (trial) {
    if (!ip || /^(0|127)\./.test(host) || Number(host.split('.')[0]) >= 224 ||
        url.protocol !== 'http:' || url.port !== String(port)) {
      throw new Error('试用地址须为 http://IPv4:端口，端口与服务监听端口一致。');
    }
  } else {
    if (ip || url.protocol !== 'https:' || host.length > 253 || !host.includes('.') ||
        !host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
      throw new Error('公司部署请填写 HTTPS 域名，例如 https://legal.example.com。');
    }
    if (url.port === String(port)) throw new Error('反向代理端口与服务监听端口不能相同。');
  }
  return url;
}

function proxyStep(url, proxy, port) {
  const nginx = proxy === 'Nginx';
  const config = nginx ? `server {
    listen ${url.port || 443} ssl;
    server_name ${url.hostname};
    ssl_certificate /etc/nginx/tls/fullchain.pem;
    ssl_certificate_key /etc/nginx/tls/privkey.pem;
    client_max_body_size 60m;
    if ($host != ${url.hostname}) { return 403; }

    location /internal/ { return 403; }
    location / {
        proxy_pass http://127.0.0.1:${port};
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header X-Forwarded-Host $http_host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
        proxy_read_timeout 1h;
    }
}` : `${url.origin} {
    tls /etc/caddy/tls/fullchain.pem /etc/caddy/tls/privkey.pem
    respond /internal/* 403
    reverse_proxy 127.0.0.1:${port} {
        header_up Host {hostport}
        header_up X-Forwarded-Host {hostport}
        header_up X-Forwarded-For {remote_host}
        header_up X-Forwarded-Proto {scheme}
    }
}`;
  return {
    title: proxy + ' · HTTPS 反向代理',
    note: `将 ${url.hostname} 解析到代理主机，准备受信任的证书链和私钥，按实际位置调整路径。只向获准来源开放 HTTPS ${url.port || 443} 端口。ANJIAN_TRUST_PROXY=1 仅适用于同机单层代理，禁止绕过代理直连后端。核对原有站点，合并配置后先验证，待服务健康再重载。`,
    blocks: [
      [nginx ? '/etc/nginx/conf.d/anjuan.conf' : '/etc/caddy/Caddyfile', nginx ? 'nginx' : 'caddyfile', config],
      ['检查配置', 'bash', nginx ? 'sudo nginx -t' : 'sudo caddy validate --config /etc/caddy/Caddyfile'],
    ],
  };
}

export function deployment(input) {
  const url = validate(input);
  const { mode, proxy, port, dir } = input;
  const trial = mode === 'trial';
  const docker = mode === 'compose';
  const base = docker ? '/app/data' : dir;
  const route = trial
    ? `仅限隔离试用 · ${url.origin} 直连，密码和会话为明文。请使用虚构数据与一次性密码。`
    : `${url.origin} → ${proxy} → 127.0.0.1:${port}` + (docker ? ' → 容器 3000' : ' → Node 22');
  const env = `NODE_ENV=production
TZ=Asia/Shanghai
HOST=${docker || trial ? '0.0.0.0' : '127.0.0.1'}
PORT=${docker ? 3000 : port}
ANJIAN_PUBLIC_ORIGIN=${url.origin}
ANJIAN_TRUST_PROXY=${trial ? 0 : 1}
DB_PATH=${base}/anjian.db
ANJIAN_FILES_ROOT=${base}/files`;
  const blocks = [['.env', 'dotenv', env]];
  if (docker) {
    blocks.push(['docker-compose.yml', 'yaml', `services:
  anjuan:
    build: .
    image: anjuan:local
    user: node
    restart: unless-stopped
    env_file: .env
    ports:
      - "127.0.0.1:${port}:3000"
    volumes:
      - "${dir}:/app/data"`]);
  } else if (!trial) {
    blocks.push(['anjuan.service', 'ini', `[Unit]
Description=AnJuan
After=network.target

[Service]
User=anjuan
Group=anjuan
WorkingDirectory=/opt/anjuan
EnvironmentFile=/opt/anjuan/.env
ExecStart=/usr/bin/node server.js
Restart=on-failure
UMask=0077
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=${dir}

[Install]
WantedBy=multi-user.target`]);
  }
  const prepare = docker ? `docker compose config --quiet
docker compose build anjuan
uid=$(docker run --rm --pull never --network none anjuan:local id -u node)
gid=$(docker run --rm --pull never --network none anjuan:local id -g node)
owner="$uid:$gid"`
    : `/usr/bin/node --version
npm ci --omit=dev --ignore-scripts
sudo useradd --system --user-group --no-create-home --shell /usr/sbin/nologin anjuan
owner=anjuan:anjuan`;
  blocks.push(['准备运行环境 · 仅首次部署', 'bash', `(
  set -eu
  cd /opt/anjuan
  ${prepare.replaceAll('\n', '\n  ')}
  sudo mkdir -p ${dir.slice(0, dir.lastIndexOf('/'))}
  sudo mkdir -m 0700 ${dir}
  sudo mkdir -m 0700 ${dir}/files
  sudo chown "$owner" ${dir} ${dir}/files
)`]);
  const prepareNote = docker
    ? '准备 Docker Engine 28+ 和 Compose v2。核对镜像内 node 用户的 UID/GID，确认宿主机同 UID 账号可被授权。'
    : '准备 Ubuntu 22.04、/usr/bin/node 22 和 npm。服务账号须可读源码和 .env，禁止写入程序目录。已存在专用 anjuan 账号时核实权限并跳过 useradd。';
  const step1 = {
    title: docker ? 'Docker Compose · 单实例' : trial ? 'Node 22 · 前台试用' : 'Ubuntu 22.04 · systemd 服务',
    note: prepareNote + ' 使用已审计的案卷源码和获批的软件源，将下列文件放在源码根目录 /opt/anjuan。使用全新、独立、无符号链接的数据目录。命令均在该源码目录用 Bash 执行，遇到错误请停止。禁止设置 ANJIAN_UNSAFE_NO_AUTH。',
    blocks,
  };
  const step2 = trial ? {
    title: '限制直连范围',
    note: `不使用代理，ANJIAN_TRUST_PROXY=0。启动前在云安全组或上游防火墙将 TCP ${port} 限定到测试设备的来源 IP。白名单不限制客户端 IP。试用结束按 Ctrl+C 停服并关闭端口。`,
    blocks: [],
  } : proxyStep(url, proxy, port);
  const init = docker ? 'docker compose run --rm -T --no-deps anjuan node' :
    'sudo -n -u anjuan env DB_PATH=' + dir + '/anjian.db /usr/bin/node';
  const start = docker ? 'docker compose up -d --no-build anjuan' : trial
    ? 'sudo -u anjuan /usr/bin/node --env-file=.env server.js'
    : `sudo install -m 0644 anjuan.service /etc/systemd/system/anjuan.service &&
sudo systemctl daemon-reload &&
sudo systemctl enable --now anjuan`;
  const step3 = {
    title: '初始化管理员并检查服务',
    note: '仅对空库执行一次。交互输入 8–20 位密码，不写入参数、历史或配置。已有账号会拒绝初始化。确认建号成功后再启动，等待服务就绪。' +
      (trial ? '前台运行期间请另开终端检查健康状态。' : '健康检查返回 {"ok":true} 后再重载代理。'),
    blocks: [
      ['首次建号 · 标准输入', 'bash', `(
  set +x
  set +a
  unset password
  set -eo pipefail
  cd /opt/anjuan
  ${docker ? '' : 'sudo -v\n  '}IFS= read -r -s -p '管理员密码 > ' password
  printf '\\n'
  printf '%s\\n' "$password" | ${init} tools/init-admin.js --username admin --password-stdin
)`],
      ['启动服务', 'bash', start],
      ['本机健康检查', 'bash', `curl -fsS http://127.0.0.1:${port}/healthz`],
    ],
  };
  if (!trial) step3.blocks.push(['重载代理', 'bash', 'sudo systemctl reload ' + proxy.toLowerCase()]);
  const step4 = {
    title: '手机浏览器验收清单',
    note: '由 IT 与法务共同使用虚构案件验证。',
    blocks: [],
    checks: [
      `手机打开 ${url.origin}，${trial ? '确认仅获准设备可直连。' : '核对证书、域名和受信任的 HTTPS 连接。'}`,
      '登录后刷新页面，确认会话保留。' + (trial ? '试用 HTTP 会话不带 Secure。' : '确认会话 Cookie 带 Secure、HttpOnly 和 SameSite=Lax。'),
      '竖屏建案、选择币种并保存，核对统计总览。编辑备注，滑动分区栏与日历，检查输入框和弹窗。',
      '用只读账号确认无法写入，管理员核对操作审计。退出后重新打开业务页应要求登录。',
    ],
  };
  return { mode: modes[mode], dir, route, steps: [step1, step2, step3, step4] };
}

export function markdown(plan) {
  const lines = ['# 案卷 · IT 交付清单', plan.mode, plan.route, '宿主机数据目录 · ' + plan.dir,
    '## 给公司 IT / 信息安全团队的安全与合规清单',
    ...audit.map(([label, text]) => '- [ ] **' + label + '**　' + text)];
  plan.steps.forEach(({ title, note, blocks, checks }, index) => {
    lines.push('## ' + (index + 1) + '. ' + title, note);
    for (const [file, language, code] of blocks) lines.push('### ' + file, '~~~' + language + '\n' + code + '\n~~~');
    if (checks) lines.push(...checks.map(text => '- [ ] ' + text));
  });
  return lines.join('\n\n') + '\n';
}
