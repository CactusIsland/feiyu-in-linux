# 部署

以下步骤对应参考实现（Ubuntu 24.04 + Node 24 + DSH + NapCat + Caddy，2C2G）。路径用 `$DSH_HOME`（示例 `/var/lib/dsh`）和 `YOUR_*` 占位，按自己的环境替换。

## 0. 前置条件

- Ubuntu 24.04，2C2G 起步；50GB 磁盘更从容。
- Node.js 24（DSH 与 `node:sqlite` 的 FTS5 需要较新的 Node）。
- 一个 QQ 小号（机器人号）和一个主人 QQ 号。
- 一个能跑 NapCat 的 Linux 环境（Xvfb）。
- 一个域名或公网 IP（面板用；裸 IP 用自签证书也可以）。

## 1. 用户与目录

```bash
sudo useradd --system --create-home --shell /usr/sbin/nologin dsh
sudo mkdir -p /var/lib/dsh /var/lib/dsh/workspace /opt/fish/media/qq-chats
sudo chown -R dsh:dsh /var/lib/dsh /opt/fish/media
sudo chmod 750 /var/lib/dsh
```

不要把运行数据放在 `/root`：参考实现已经把 `DSH_HOME` 迁到 `/var/lib/dsh`，并用 systemd 沙箱限制写路径。

## 2. 安装 DSH

按 DeepSeek Harness 的官方方式安装，确认：

```bash
which dsh
dsh --version
```

先执行 `export DSH_HOME=/var/lib/dsh`。把 `DSH_HOME` 指到 `/var/lib/dsh`，并准备 web profile。参考实现的 profile 目录是：

```text
/var/lib/dsh/profiles/web/
```

## 3. 安装宿主插件

把 `aurabot-src/` 放到：

```text
$DSH_HOME/profiles/web/node_modules/dsh-aurabot-qq/
```

使用本仓库的宿主代码并检查 `package.json` 的 `main` 为 `src/host.js`。投递回执、统一作息和记忆整理依赖本分支接口。在 DSH 的 profile 里启用这个插件，并确认运行服务明确设置了 `DSH_HOME`。

## 4. 安装自定义模块

```bash
sudo mkdir -p $DSH_HOME/plugins-data/aurabot/modules
sudo cp -r modules/* $DSH_HOME/plugins-data/aurabot/modules/
sudo chown -R dsh:dsh $DSH_HOME/plugins-data
```

注意：

- 不要复制 `.aurabot-cache/`（热重载缓存）。
- 模块目录里不要放 `modules-data`、日志或数据库。
- 自定义模块通过目录名识别；`index.mjs` 是入口。
- 如果某个模块覆盖内置模块（例如 `douyin`），在配置的 `modules` 里写 `useBuiltin: false`。

## 5. 配置

```bash
sudo cp conf/config.example.json $DSH_HOME/plugins-data/aurabot/config.json
sudo chown dsh:dsh $DSH_HOME/plugins-data/aurabot/config.json
sudo chmod 640 $DSH_HOME/plugins-data/aurabot/config.json
```

至少替换：

- `botQQ`、`ownerQQ`
- `allow.private` / `allow.groups`
- `snowluma.httpToken` 和 `snowluma.wsToken` 与所用网关对应，NapCat OneBot 也使用这两个字段。守护脚本单独使用本机令牌文件。
- `bridge.token`（如果用桥接）
- 模型 provider / model
- `imageGen` / `bili` / `heybox` / `song` 的密钥（不用就保持空）

安全默认值：

```json
{
  "enabled": false,
  "dryRun": true,
  "security": { "dangerConfirm": true },
  "diary": { "visibility": "friends" },
  "speakUp": { "enabled": false },
  "ext": {
    "auto-allow": { "enabled": false, "includeFriends": false, "includeGroups": false },
    "session-budget": { "autoRotate": false, "warnTokens": 20000, "rotateTokens": 35000 }
  }
}
```

先保持关闭并核对机器人账号和本人私聊范围。完成试运行后再开启实际投递。

## 5.5 抖音（可选，高风险，默认关闭）

**不建议在主服务器/共享服务器上登录抖音。** 抖音自动化可能触发风控，已有 3 年封禁案例。参考配置把三处开关都设为 `false`：

```json
{
  "douyin": { "enabled": false },
  "modules": { "douyin": { "enabled": false, "useBuiltin": false } },
  "ext": { "douyin": { "enabled": false } }
}
```

开源版只保留热榜、搜索、只读评论、豆包总结；评论/点赞/收藏/关注/自动召唤已移除。如果你已经登录过，请在抖音 App 里退出登录，并删除服务器上的 `/opt/douyin/data/home/.dy/cookies/`。确实要跑，请用独立设备、独立小号、低频只读，风险自负。

## 5.6 B 站（可选）

B 站能力见 [bilibili.md](bilibili.md)。登录/vlog/投稿脚本在 `tools/bili-data/`：

```bash
cd tools/bili-data
npm install
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
BILI_DATA_DIR=/opt/bili-data node login.mjs
```

`cookies.txt` 权限 600，不要提交到 Git。`bili_publish` 需要 `confirm=true`；点赞/关注/评论/私信属于写操作，建议独立小号、低频。

## 6. NapCat

安装 NapCat Linux 版本（官方包或你自己的部署），让 QQ 在 Xvfb 下运行：

```bash
xvfb-run -a /opt/napcat/opt/QQ/qq --no-sandbox -q YOUR_BOT_QQ
```

OneBot 11 配置：

- HTTP：`127.0.0.1:3000`
- WS：`127.0.0.1:3001`
- WebUI：`127.0.0.1:6099`（只用 SSH 隧道访问）

把 HTTP/WS token 写到 `/root/.napcat-token`（600），并让 `guard.sh` 能读到。不要把 3000/3001/6099 暴露到公网。

参考 `conf/systemd/napcat.service`；NapCat 仍以 root 运行，这是 QQ NT 的限制，用防火墙和回环监听隔离。

## 7. systemd

先核对两份服务文件中的用户名、可执行文件路径、账号、工作目录和占位字段，再安装并启动。

```bash
sudo cp conf/systemd/dsh-web.service /etc/systemd/system/
sudo cp conf/systemd/napcat.service /etc/systemd/system/
sudo cp conf/systemd/fish-guard.service /etc/systemd/system/
sudo cp conf/systemd/fish-guard.timer /etc/systemd/system/
sudo cp conf/systemd/fish-backup.service /etc/systemd/system/
sudo cp conf/systemd/fish-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now dsh-web napcat
```

`dsh-web.service` 已经包含：

- `User=dsh` / `Group=dsh`
- `DSH_HOME=/var/lib/dsh`
- `NoNewPrivileges=yes`、`PrivateTmp=yes`、`ProtectSystem=strict`、`ProtectHome=read-only`
- `ReadWritePaths=/var/lib/dsh /opt/fish/media /tmp`
- `MemoryHigh=500M`、`MemoryMax=800M`、`CPUQuota=150%`

如果启用抖音模块，`dy-cli` 可能需要写 `/opt/douyin/data`，把该路径加进 `ReadWritePaths`，或者把 `DOUYIN_DATA_DIR` 指到 `$DSH_HOME` 下。

## 8. Caddy 面板

请在**首次开放站点前**以运行 DSH 的账号初始化面板。命令从终端隐式读取两次密码，不接受明文密码参数，不会覆盖现有账号。示例配置关闭了 Caddy 管理接口，需在配置校验成功后重启。已有部署不要重新初始化。

```sh
sudo -u dsh env DSH_HOME=/var/lib/dsh python3 tools/init_panel.py --user YOUR_PANEL_USER
```

```bash
sudo cp conf/caddy/Caddyfile.example /etc/caddy/Caddyfile
sudo mkdir -p /etc/caddy/certs
sudo openssl req -x509 -newkey rsa:2048 -nodes -days 825 \
  -keyout /etc/caddy/certs/panel.key \
  -out /etc/caddy/certs/panel.crt \
  -subj "/CN=YOUR_DOMAIN_OR_IP"
sudo chown -R caddy:caddy /etc/caddy/certs
sudo chmod 600 /etc/caddy/certs/panel.key
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl restart caddy
```

初始化完成再访问 `https://YOUR_DOMAIN_OR_IP/panel/ui`。小家复用面板登录。账号验证数据保存在以下位置。

```text
$DSH_HOME/plugins-data/aurabot/modules-data/panel/auth.json   (600)
```

未登录访问 `/panel/data` 与 `/room/` 均应返回 401。示例只转发这两个前缀，DSH 内部接口保持在回环地址。

## 9. 防火墙与 SSH

```bash
sudo ufw default deny incoming
sudo ufw allow 22/tcp
sudo ufw allow 443/tcp
sudo ufw enable
```

不要开放 `5043`、`3000`、`3001`、`6099`、`2019`。

SSH：

```bash
sudo cp conf/ssh/99-dafeiyu.conf /etc/ssh/sshd_config.d/
sudo sshd -t
sudo systemctl reload ssh
```

改之前先确认你的公钥已经在 `/home/ubuntu/.ssh/authorized_keys`；参考配置会关闭密码登录和 root 登录。

## 10. 守护与备份

完成实际收发验证后再启用守护任务。它独立于聊天回复，可按告警条件发给已配置的主人。先验证收件人、网关和辅助服务，避免误报。

```bash
sudo mkdir -p /opt/fish/scripts /opt/fish/backup
sudo cp conf/scripts/guard.sh conf/scripts/backup.sh /opt/fish/scripts/
sudo chmod 755 /opt/fish/scripts/*.sh
sudo chmod 700 /opt/fish/backup
sudo install -m 0644 conf/logrotate/dafeiyu /etc/logrotate.d/dafeiyu
sudo logrotate --debug /etc/logrotate.conf
sudo systemctl enable --now fish-guard.timer fish-backup.timer
```

- `guard.sh`：每 5 分钟检查 `napcat/dsh-web/caddy`、QQ 网关、可用内存、磁盘；异常通过 NapCat 私聊告警。
- `backup.sh` 在 04:30 备份并保留 7 份。默认必须有混合检索与消息索引两个库。按需用服务环境变量 `FISH_REQUIRED_DBS` 指定完整的必需库清单，用逗号分隔，例如 `memory-hybrid/hybrid.db,message-index/messages.db,memewiki/memes.db`。先启动模块创建本地数据，清单以外的数据库也会被备份。
- 开源配置中语音识别和模型代理为选配。部署相应服务后可给守护服务设置 `FISH_CHECK_ASR=1`、`FISH_CHECK_LLM=1` 并核实 `ASR_URL`、`LLM_PROXY_URL` 返回成功状态和 `ok=true`。没有单独安装这两项服务时保持默认关闭。
- 备份包含密钥和聊天数据，必须异地再存一份（COS/S3/另一台机器），并定期演练恢复。

## 11. 验证

```bash
systemctl is-active dsh-web napcat caddy
curl -s http://127.0.0.1:5043/aurabot/api/state | jq '{version,onebot:.onebot.state,modules:(.modules|length)}'
curl -k -s -o /dev/null -w '%{http_code}\n' https://YOUR_DOMAIN_OR_IP/panel/ui
curl -k -s -o /dev/null -w '%{http_code}\n' https://YOUR_DOMAIN_OR_IP/panel/data   # 期望 401
journalctl -u dsh-web -n 50 --no-pager
tail -n 50 /var/log/napcat.log
```

在主人私聊里发一条消息，确认能收到回复；再发 `/预算`、`/存档` 等命令确认模块加载。

## 12. 升级与回滚

1. 先触发一次备份：`sudo systemctl start fish-backup`。
2. 替换 `modules/` 下的模块文件；热加载会自动生效。
3. 查看 `journalctl -u dsh-web` 和 `tail -n 50 /var/log/dsh-web.log`。加载器会清理旧缓存，需要回滚时使用发布前备份或 Git 里的上一个完整版本。
4. 大版本升级 DSH 前，先在测试目录验证 `node --check` 和模块 API 兼容性。
