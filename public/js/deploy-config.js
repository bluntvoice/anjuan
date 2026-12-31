export const modes = {
  compose: '公司内网 Docker Compose + HTTPS 反代（推荐）',
  systemd: 'Ubuntu Linux 原生 Node 22 + systemd',
  trial: '个人试用服务器（直连 IP:端口）',
};

export const audit = [
  ['网络边界', '应用默认 100% 离线零外联。官方汇率开关默认关闭，仅管理员开启后查询中国外汇交易中心与中国银行。管理员可手动只读查询 GitHub 正式版，服务器禁止应用内自更新。构建依赖和证书由 IT 单独准备。'],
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

function aiSteps({ mode, proxy, port, dir }, origin, base) {
  const trial = mode === 'trial';
  const docker = mode === 'compose';
  const composeEnv = 'Docker Engine 28+ 和 Compose v2';
  const nodeEnv = 'Ubuntu 22.04 和 Node.js 22';
  const environment = docker ? composeEnv : nodeEnv;
  const parameters = [
    '- 部署模式：' + modes[mode] + '（' + mode + '）',
    '- 访问地址：`' + origin + '`',
    '- 反向代理：' + (trial ? '无，仅限隔离网络直连' : proxy + '（同机单层）'),
    '- 数据目录：`' + dir + '`',
    '- 服务监听端口：' + port + '（宿主机）',
  ].join('\n');
  const request = `### 最小信息与临时权限申请单

IT 同事您好，法务团队计划部署案卷。请协助核对以下计划，只需在约定时段提供临时权限。无需永久 root 权限，也不用运行未经审核的脚本。

${parameters}

**请确认以下信息**

- 请提供目标 Linux 服务器地址（IP 或主机名），确认是否已安装 ${environment}。如需改用 ${docker ? nodeEnv : composeEnv}，请先告知法务更新部署计划。
- ${trial ? '请确认测试设备的允许来源和关停时间。仅使用虚构数据与一次性密码，不改动现有反代。' : '请确认域名解析、证书是否就绪，有无共享 Nginx/Caddy 实例，并提供获准的站点配置路径。'}
- 请通过公司批准的渠道告知临时账号或运维通道、有效期和授权范围。请勿发送密码、私钥或令牌。

**临时部署权限（二选一，部署验收完成后立即收回）**

- 选项 A：仅对单台执行机的公网 IP 临时放行 SSH（TCP 22），为临时账号登记一次性部署公钥。优先授予限指定命令的受限 sudo 权限。仅在容器部署获批时临时授予 docker 权限（常规 docker 组等同 root 权限）。
- 选项 B：使用云厂商临时运维通道，如阿里云云助手或腾讯云 TAT。仅授权目标主机和本次任务，无需开放公网 SSH。

**IT 安全与收尾承诺清单**

- [ ] 不改动、不中断任何其他既有服务。遇到冲突先停止并联系 IT。
- [ ] 修改既有 Nginx/Caddy 配置前自动备份，仅增量合并案卷站点。通过 \`nginx -t\` 或 \`caddy validate\` 校验后再重载。
- [ ] 服务以非 root 账号运行，禁用 ANJIAN_UNSAFE_NO_AUTH。${trial ? '个人 HTTP 试用只对指定测试来源临时开放 TCP ' + port + '，试用结束即关闭。' : '不向公网暴露内部 3000 端口或宿主机监听端口，仅开放获准的 HTTPS 入口。'}
- [ ] 验收完成或部署中止后立即删除本次临时上传文件和服务器上的临时 SSH 公钥，提交清理回执，通知 IT 收回临时端口放行规则、账号权限或运维通道。`;

  const service = {
    compose: `生成 Docker Compose 配置，以 node 用户运行，将数据目录挂载到 ${base}，容器内 HOST=0.0.0.0、PORT=3000，宿主机仅发布 127.0.0.1:${port}:3000。`,
    systemd: `生成 systemd 单元，以 anjuan 用户运行 Node.js 22，仅绑定回环 HOST=127.0.0.1、PORT=${port}。`,
    trial: `以 anjuan 用户前台运行 Node.js 22，先在防火墙仅放行指定测试来源，再设置 HOST=0.0.0.0、PORT=${port}。`,
  }[mode];
  const validateProxy = proxy === 'Nginx' ? 'nginx -t' : 'caddy validate --config <反代配置路径>';
  const publish = trial ? '仅在隔离网络验收，不配置或重载反代。'
    : `随后自动备份 ${proxy} 原配置，记录备份路径，仅增量合并案卷站点。保留 Host，覆盖转发头，屏蔽 \`/internal/*\`。执行 \`${validateProxy}\` 校验，通过后才可重载。失败则恢复原配置并通知 IT。`;
  const prompt = `### 标准化一键代部署指令

请在公司 IT 批准的主机、时段和权限范围内部署案卷。缺少授权或参数时先停下询问。不得索取密码、私钥或令牌，不得接触真实案件。

- 目标 Linux 主机：\`<服务器 IP>\`
- 临时访问方式：\`<登录账号/通道>\`
- 站点文件：${trial ? '不适用，禁止改动反代' : '`<反代配置路径>`'}
${parameters}

**严格按以下顺序执行，任何一步失败都停止后续变更并执行收尾。**

1. 先只读探测宿主机资源、${environment}、监听端口、数据目录和已有反代站点。严禁覆盖或中断既有服务。发现冲突请报告 IT，不得擅自换端口或提权。
2. 仅使用经审计的 git archive 归档或官方 Release 源码包。在独立临时目录中对照 IT 提供的可信摘要校验 SHA-256，一致后再解包。严禁将 curl 或 wget 下载内容直接管道传给 bash 等解释器。将正式程序与临时目录分开。
3. 生成 .env，设置 NODE_ENV=production、ANJIAN_PUBLIC_ORIGIN=${origin}、ANJIAN_TRUST_PROXY=${trial ? 0 : 1}。禁用 ANJIAN_UNSAFE_NO_AUTH。${service}设置 DB_PATH=${base}/anjian.db 和 ANJIAN_FILES_ROOT=${base}/files。只运行一个非 root 实例。
4. 仅对空库，在相同服务身份和数据卷下运行 \`node tools/init-admin.js --password-stdin\` 初始化首位管理员。由管理员在安全终端关闭回显和命令跟踪后通过标准输入提供密码，严禁写入命令参数、历史记录、配置文件、对话或日志。无法安全输入则暂停交由管理员操作。
5. 启动服务，确认本机 \`/healthz\` 返回 \`{"ok":true}\`。${publish}
6. 用虚构案件在电脑和手机端到端验证 ${origin}。${trial ? 'HTTP 明文试用不带 Secure，仅用一次性密码，验证未获准来源无法访问。试用结束停服关端口。' : '核对 HTTPS 证书、登录会话 Cookie 属性 `HttpOnly; Secure; SameSite=Lax` 和其他站点可用性。'}确认只读账号写入返回 403，外部无法访问 \`/internal/*\`。
7. **强制收尾**：验收完成或任务中止后立即删除本次临时上传目录及服务器上的临时部署公钥，仅清理本次创建的内容。通知 IT 立即撤销临时权限、端口放行或云通道。输出可直接回复 IT 的《变更与清理回执》，列明修改的文件、备份路径、验收结果、清理结果、需收回的临时端口（SSH 方式为 TCP 22）及待办。未验证项如实标注。`;

  return [
    { title: '发给公司 IT', note: '先请 IT 核对部署计划，确认临时权限和回收时间。',
      blocks: [['最小信息与临时权限申请单', 'markdown', request]] },
    { title: '拿到信息后发给 AI 助手', note: '只在公司批准的环境中补齐占位符，再交给 Antigravity、Claude Code、Codex 等助手。不要粘贴密码、私钥或案件材料。',
      blocks: [['标准化一键代部署指令', 'markdown', prompt]] },
  ];
}

function upgradeStep({ mode, dir, port }) {
  const docker = mode === 'compose';
  const stop = docker ? 'docker compose stop anjuan' : 'sudo systemctl stop anjuan';
  const start = docker ? 'docker compose up -d --no-build --pull never anjuan' : 'sudo systemctl start anjuan';
  const health = `curl -fsS --retry 10 --retry-connrefused --retry-delay 2 http://127.0.0.1:${port}/healthz`;
  const config = docker ? '.env docker-compose.yml' : '.env';
  const saveImage = `image=$(docker inspect -f '{{.Image}}' "$(docker compose ps -q anjuan)")
  docker tag "$image" "anjuan:rollback-\${backup##*.}"`;
  const prepareSource = docker ? `sudo cp -a /opt/anjuan/docker-compose.yml .
  docker compose config --quiet` : `test "$(node -p 'require("./package.json").version')" = "$version"
  npm ci --omit=dev --ignore-scripts`;
  const buildImage = `docker compose build anjuan
  test "$(docker run --rm --pull never --network none anjuan:local node -p 'require("./package.json").version')" = "$version"`;
  const upgrade = `(
  set -eu
  cd /opt/anjuan
  read -rp '目标正式版号（不带 v）> ' version
  [[ "$version" =~ ^[0-9]+\\.[0-9]+\\.[0-9]+$ ]]
  test -f .env
  [[ "${dir}/" != /opt/anjuan/* ]]
  test ! -L ${dir}
  sudo test -f ${dir}/anjian.db
  backup=$(sudo mktemp -d /opt/anjuan-backup.XXXXXXXX)
  echo "记录回滚目录 $backup"
  ${docker ? saveImage + '\n  ' : ''}${stop}
  sudo cp -a ${dir} "$backup/data"
  sudo cp -a ${config} "$backup/"
  cd /opt/releases
  archive="anjuan-$version-src"
  test "$(awk 'NR == 1 { print $2 }' "$archive.zip.sha256")" = "*$archive.zip"
  sha256sum -c "$archive.zip.sha256"
  stage=$(sudo mktemp -d /opt/anjuan-stage.XXXXXXXX)
  sudo chown "$(id -u):$(id -g)" "$stage"
  unzip -q "$archive.zip" -d "$stage"
  cd "$stage/$archive"
  sudo cp -a /opt/anjuan/.env .
  ${prepareSource}
  cd /opt
  sudo mv -T anjuan "$backup/app"
  if ! sudo mv -T "$stage/$archive" anjuan; then
    sudo mv -T "$backup/app" anjuan
    exit 1
  fi
  cd anjuan
  ${docker ? buildImage + '\n  ' : ''}${start}
  ${health}
)`;
  const rollback = `(
  set -eu
  read -rp '本次回滚目录 > ' backup
  [[ "$backup" =~ ^/opt/anjuan-backup\\.[a-zA-Z0-9]{8}$ ]]
  sudo test -f "$backup/app/server.js"
  sudo test -f "$backup/data/anjian.db"
  sudo test ! -e "$backup/failed-app"
  cd /opt/anjuan
  ${stop}
  cd /opt
  sudo mv -T anjuan "$backup/failed-app"
  sudo mv -T ${dir} "$backup/failed-data"
  sudo cp -a "$backup/data" ${dir}
  sudo cp -a "$backup/app" anjuan
  cd anjuan
  ${docker ? 'docker tag "anjuan:rollback-${backup##*.}" anjuan:local\n  ' : ''}${start}
  ${health}
)`;
  return {
    title: '版本升级与回滚（常规变更）',
    note: '服务器禁止应用内自更新。管理员手动检查仅查询版本与日志。由 IT 在维护窗口暂停写入和同步，确认备份空间、独立数据目录（非挂载点）及 .env 权限。将经审核的官方源码 ZIP 和可信 SHA-256 校验文件放在 /opt/releases。以下命令仅适用于本清单配置，遇错即停。',
    blocks: [['停服、备份、校验并升级', 'bash', upgrade], ['切换后验收失败才执行回滚', 'bash', rollback]],
    checks: [
      '记录旧版、新版、摘要及回滚目录。完整备份包括数据库、密钥、辅助文件、附件及 .env。禁止重新初始化管理员。',
      '若尚未切换源码，排除故障后直接启动旧服务。切换后失败则保留故障现场，恢复同一批旧程序、配置和数据副本，禁止旧版直连升级后的库。',
      '升级或回滚后核对 /healthz 返回 {"ok":true}，在「关于」确认对应版本号及本地更新日志。抽查登录、权限与附件，通过后再恢复写入和同步。',
    ],
  };
}

export function deployment(input) {
  const url = validate(input);
  const { mode, proxy, port, dir, workflow = 'it' } = input;
  if (workflow !== 'it' && workflow !== 'ai') throw new Error('请选择有效的部署方式。');
  const trial = mode === 'trial';
  const docker = mode === 'compose';
  const base = docker ? '/app/data' : dir;
  const route = trial
    ? `仅限隔离试用 · ${url.origin} 直连，密码和会话为明文。请使用虚构数据与一次性密码。`
    : `${url.origin} → ${proxy} → 127.0.0.1:${port}` + (docker ? ' → 容器 3000' : ' → Node 22');
  const acceptance = {
    title: workflow === 'ai' ? '部署后共同验收清单' : '手机浏览器验收清单',
    note: '由 IT 与法务共同使用虚构案件验证。',
    blocks: [],
    checks: [
      `手机打开 ${url.origin}，${trial ? '确认仅获准设备可直连。' : '核对证书、域名和受信任的 HTTPS 连接。'}`,
      '登录后刷新页面，确认会话保留。' + (trial ? '试用 HTTP 会话不带 Secure。' : '确认会话 Cookie 带 Secure、HttpOnly 和 SameSite=Lax。'),
      '竖屏建案、选择币种并保存，核对统计总览。编辑备注，滑动分区栏与日历，检查输入框和弹窗。',
      '电脑端核对同一案件与统计总览，确认手机保存的修改可见。',
      '用只读账号确认无法写入，管理员核对操作审计。退出后重新打开业务页应要求登录。',
    ],
  };
  const plan = { workflow, mode: modes[mode], dir, route };
  if (workflow === 'ai') return { ...plan, steps: [...aiSteps(input, url.origin, base), acceptance] };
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
  const steps = [step1, step2, step3, acceptance];
  if (!trial) steps.push(upgradeStep(input));
  return { ...plan, steps };
}

export function markdown(plan) {
  const lines = [plan.workflow === 'ai' ? '# 案卷 · AI 代部署申请与指令包' : '# 案卷 · IT 交付清单',
    plan.mode, plan.route, '宿主机数据目录 · ' + plan.dir,
    '## 给公司 IT / 信息安全团队的安全与合规清单',
    ...audit.map(([label, text]) => '- [ ] **' + label + '**　' + text)];
  plan.steps.forEach(({ title, note, blocks, checks }, index) => {
    lines.push('## ' + (index + 1) + '. ' + title, note);
    for (const [file, language, code] of blocks) {
      if (language === 'markdown') lines.push(code);
      else lines.push('### ' + file, '~~~' + language + '\n' + code + '\n~~~');
    }
    if (checks) lines.push(...checks.map(text => '- [ ] ' + text));
  });
  return lines.join('\n\n') + '\n';
}
