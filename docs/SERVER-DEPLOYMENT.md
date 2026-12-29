# 案卷服务器部署与手机浏览器访问

选择 Ubuntu 直装或 Docker 其中一种。手机与电脑浏览器直接共用服务端的数据库和案件夹；Windows 桌面端默认固定监听回环地址保持 100% 离线，如需把本机桌面端已有数据推送至服务器并持续双向同步，可在桌面端「用户中心 → 双向数据同步」中手动配对启用。以下域名和 IP 均为文档示例，部署时替换为自己的访问地址。

## 在案卷中准备交付材料

登录后从「用户中心」或「关于」打开「部署至服务器」。两种方式共用部署参数和六项安全与合规清单，切换时保留本页填写的值。页面仅在本地生成 Markdown，不连接目标主机或 AI 服务。

- **交由公司 IT 部署**（默认）。填写参数后下载 `案卷-IT交付清单.md`，交给 IT 审核配置、初始化管理员并验收。
- **申请临时权限后交由 AI 助手代部署**。先将《最小信息与临时权限申请单》交给 IT。获批后在公司允许的环境中补齐《标准化一键代部署指令》中的主机、账号或通道及适用的站点路径。不要把密码、私钥、令牌或案件材料写进对话。两份文档可分别复制或下载，也可下载含审核和验收项的 `案卷-AI代部署申请与指令包.md`。

IT 与法务用虚构案件在电脑和手机上共同验收。验收完成或中止后，核对《变更与清理回执》中的备份路径、临时目录与部署公钥清理结果，并请 IT 确认临时放行规则与授权已收回。

## 部署前核对

- `ANJIAN_PUBLIC_ORIGIN` 填浏览器地址栏的源，例如 `https://legal.example.com`。允许以逗号分隔多个源，非默认端口须写明。只接受 HTTP(S)，可带末尾斜杠，不带账号、路径、查询或片段。不同白名单源之间也不能交叉提交。
- 未配置时服务只允许回环监听。独立服务可用 `HOST=127.0.0.1` 配合同机反代，容器内用 `HOST=0.0.0.0`。不需要旧的 `ANJIAN_INTERNAL_KEY`。禁止同时使用 `ANJIAN_UNSAFE_NO_AUTH=1`。
- 正式环境只开放 HTTPS 入口，限制可访问的客户端。以下配置假定同机单层代理，3000 仅供本机访问。代理须覆盖转发头，避免直连者自行声明来源。参见 [Express 代理配置](https://expressjs.com/en/guide/behind-proxies/)。
- 建号与服务必须使用同一个 `DB_PATH` 或同一个 Docker 卷。以下命令在 Bash 中执行，密码按 8–20 个 Unicode 字符校验。可指定 `--username`（默认 `admin`）、`--display-name`（默认同用户名）。自动化可省略 `--password-stdin`，仅向建号进程注入 `ANJIAN_INIT_PASSWORD`。不要把密码放进命令参数、镜像、服务配置或仓库。已有账号或需旧凭据验证的库会拒绝初始化。

## Ubuntu 22.04 直装

准备 [Node.js 22 的最新补丁版](https://nodejs.org/dist/latest-v22.x/)，按对应架构安装并验证校验和。示例假设 `node` 位于 `/usr/bin/node`，请按 `command -v node` 调整服务路径。把本分支源码放在 `/opt/anjuan`，以源码目录所有者安装依赖，服务账号只需读取源码。

```bash
cd /opt/anjuan
node -v
command -v node
npm ci --omit=dev --ignore-scripts
sudo useradd --system --home-dir /var/lib/anjuan --shell /usr/sbin/nologin anjuan
sudo install -d -m 0700 -o anjuan -g anjuan /var/lib/anjuan /var/lib/anjuan/files

# 首次建号，先完成 sudo 验证
sudo -v
read -rsp '首位管理员密码 > ' P && printf '\n'
printf '%s\n' "$P" | sudo -u anjuan env DB_PATH=/var/lib/anjuan/anjian.db \
  /usr/bin/node tools/init-admin.js --username admin --display-name 管理员 --password-stdin
unset P
```

确认建号成功后，将以下内容保存到 `/etc/systemd/system/anjuan.service`。

```ini
[Unit]
Description=AnJuan
After=network.target

[Service]
User=anjuan
Group=anjuan
WorkingDirectory=/opt/anjuan
Environment=NODE_ENV=production TZ=Asia/Shanghai HOST=127.0.0.1 PORT=3000
Environment=DB_PATH=/var/lib/anjuan/anjian.db ANJIAN_FILES_ROOT=/var/lib/anjuan/files
Environment=ANJIAN_PUBLIC_ORIGIN=https://legal.example.com ANJIAN_TRUST_PROXY=1
ExecStart=/usr/bin/node server.js
Restart=on-failure
UMask=0077
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now anjuan
sudo systemctl status anjuan
curl -fsS http://127.0.0.1:3000/healthz
```

正常应返回 `{"ok":true}`。修改单元后执行 `sudo systemctl daemon-reload && sudo systemctl restart anjuan`。用 `journalctl -u anjuan -n 50` 核对实际监听地址与远程源数量。

## Docker

在本分支根目录构建。镜像以 `node` 用户运行，默认数据目录为 `/app/data`，其中包含 `anjian.db` 和 `files/`。使用新命名卷，若改用宿主机目录，须预建可写的文件夹并核对权限。

```bash
docker build -t anjuan:local .
docker volume create anjuan-data
read -rsp '首位管理员密码 > ' P && printf '\n'
printf '%s\n' "$P" | docker run --rm -i -v anjuan-data:/app/data \
  anjuan:local node tools/init-admin.js --password-stdin
unset P

# 确认建号成功再启动。保留容器内的 3000 端口供健康检查使用。
docker run -d --name anjuan --restart unless-stopped \
  -v anjuan-data:/app/data -p 127.0.0.1:3000:3000 \
  -e ANJIAN_PUBLIC_ORIGIN=https://legal.example.com -e ANJIAN_TRUST_PROXY=1 \
  anjuan:local
docker logs --tail 20 anjuan
docker inspect --format '{{.State.Health.Status}}' anjuan
curl -fsS http://127.0.0.1:3000/healthz
```

健康检查每 30 秒查询容器内的 `http://127.0.0.1:3000/healthz`。首次状态可能为 `starting`。同一数据卷只运行一个服务实例。升级前停服并备份整个数据目录或卷，保留旧代码、配置与密钥。回退时使用匹配的旧版本和备份副本。

## HTTPS 反向代理

将域名解析到服务器，部署在网站根目录。两种代理任选一种，不将 3000 发布到公网。对外只提供应用域名对应的虚拟主机，拒绝未知域名。保留真实 Host 与非默认端口，HTTPS 登录应返回带 `Secure`、`HttpOnly` 和 `SameSite=Lax` 的会话 Cookie。

### Nginx

先准备有效证书，将下列配置放入已启用的站点文件，替换证书路径。用 `sudo nginx -t && sudo systemctl reload nginx` 验证并加载。[Nginx 代理头说明](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_set_header)

```nginx
server {
    listen 443 ssl;
    server_name legal.example.com;
    ssl_certificate /etc/nginx/tls/fullchain.pem;
    ssl_certificate_key /etc/nginx/tls/privkey.pem;
    client_max_body_size 60m;

    location /internal/ { return 403; }
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header X-Forwarded-Host $http_host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_buffering off;
        proxy_read_timeout 1h;
    }
}
```

### Caddy

将以下站点加入 `/etc/caddy/Caddyfile`，确保域名及证书签发所需端口可用。执行 `sudo caddy validate --config /etc/caddy/Caddyfile && sudo systemctl reload caddy`。[Caddy 代理头说明](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#defaults)

```caddyfile
legal.example.com {
    respond /internal/* 403
    reverse_proxy 127.0.0.1:3000
}
```

## 裸 IP 试用

HTTP 明文传输密码、会话与案件，只用于隔离网络、一次性密码和虚构数据。先在云安全组或上游防火墙把 TCP 3000 限制到测试来源。仅设置来源白名单不能限制客户端 IP。试用结束关闭端口并弃用试用账号和数据库。

Ubuntu 复用前文创建的系统账号，确保 3000 端口空闲。在源码目录为试用单独建库，确认建号成功后前台启动。

```bash
sudo install -d -m 0700 -o anjuan -g anjuan /var/lib/anjuan-trial /var/lib/anjuan-trial/files
read -rsp '一次性试用密码 > ' P && printf '\n'
printf '%s\n' "$P" | sudo -u anjuan env DB_PATH=/var/lib/anjuan-trial/anjian.db \
  /usr/bin/node tools/init-admin.js --password-stdin
unset P

sudo -u anjuan env NODE_ENV=production TZ=Asia/Shanghai HOST=0.0.0.0 PORT=3000 \
  DB_PATH=/var/lib/anjuan-trial/anjian.db ANJIAN_FILES_ROOT=/var/lib/anjuan-trial/files \
  ANJIAN_PUBLIC_ORIGIN=http://203.0.113.10:3000 ANJIAN_TRUST_PROXY=0 \
  /usr/bin/node server.js
```

Docker 试用时，在上面的建号命令中换用独立的 `anjuan-trial` 卷，然后仅启动以下容器：

```bash
docker run --rm --name anjuan-trial -p 3000:3000 -v anjuan-trial:/app/data \
  -e ANJIAN_PUBLIC_ORIGIN=http://203.0.113.10:3000 -e ANJIAN_TRUST_PROXY=0 anjuan:local
```

手机打开 `http://203.0.113.10:3000` 对应的实际地址，HTTP 会话不带 `Secure`。遇到 `403 request_origin_invalid`，核对浏览器协议、域名、端口、代理保留的 Host 与白名单。登录后反复跳转时核查 Cookie 和代理协议头。

## 手机验收清单

- [ ] Safari / Chrome 竖屏登录，刷新后仍能访问案件，退出后原会话失效。
- [ ] 在 360–430px 下检查页面无整页横向滚动，输入框聚焦不放大，键盘收起后仍可提交。
- [ ] 新建虚构案件，展开三组字段，切换币种、填金额并保存，核对统计总览。
- [ ] 在详情页滑动分区栏，编辑备注、记程序事件，确认按钮可见且可点。
- [ ] 横滑日历至周末，星期与日期保持对齐。用只读账号确认写入受限。

## 桌面端与服务器端双向同步（可选）

部署好服务器后，如需将本机 Windows 桌面端已有数据推送到服务器并在后续保持双向同步（桌面端离线可用，服务器端供手机/管理层远程查看或偶发编辑）：

1. **首次配对**：在桌面端以管理员登录，打开「用户中心 → 双向数据同步（桌面端 ↔ 服务器）」，填写服务器根地址（如 `https://legal.example.com`）和服务器管理员账号密码，点击「配对并获取同步令牌」（或在服务器端手工生成同步令牌后粘贴至桌面端）。令牌以 AES-256-GCM 加密保存在本机，不保存管理员明文密码。
2. **首次推送与日常同步**：
   - 全新空服务器首次点击「立即同步」，桌面端会自动将本机数据库快照与全部案件夹附件推送至服务器，服务器无需重启即生效；
   - 日常支持**手动一键同步**与**变更后自动防抖同步**（默认 8 秒，可在 3–300 秒内调整），附件按 SHA-256 哈希差量传输，已存在同哈希附件 0 字节秒传；
   - 若服务器端有偶发编辑且桌面端无未同步改动，桌面端会自动拉取最新数据库与差量附件并热切换本地连接。
3. **冲突保护与自动归档**：若双端同时有未同步修改，系统会暂停自动同步并在界面展示双端对比摘要，由管理员明确选择「以桌面端为准」或「以服务器端为准」；每次覆盖前均会自动将另一端的数据库和差异附件完整归档至 `dataDir/sync-archive/`（默认保留最近 10 份）。
4. **反代单文件上限提示**：若案件夹中存在超过 60 MB 的单个附件，请在 Nginx 配置中适当调大 `client_max_body_size`（同步引擎默认单文件上限 256 MB）。
