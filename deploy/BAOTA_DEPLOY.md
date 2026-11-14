# TwoGether 0.1.4 宝塔部署与更新

日常覆盖更新请使用 [服务器日常更新流程](SERVER_UPDATE.md)，其中的命令每次上传新包后都可复用，并保留线上下载文件及更新清单。以下保留首次部署和 Nginx 配置说明。

## 0.1.4 管理端更新步骤

此次新增管理端：`https://twogether.dacongya.cn/admin/`。
客户端需先升级到 0.1.4，之后新增或替换角色、PNG 动作、帧率和动作名称，只需在管理端上传并发布，无需重新编译客户端。程序功能变更仍需在本机编译签名。

1. ZIP 上传到 `/www/backup/twogether`。在原项目目录备份后解压覆盖，不要删除 `.env` 或 Docker 数据卷：

```bash
mkdir -p /www/backup/twogether
cd /www/wwwroot/twogether.dacongya.cn
tar --exclude='./node_modules' --exclude='*/node_modules' --exclude='*/target' --exclude='./.git' --exclude='./releases' -czf "/www/backup/twogether/code-$(date +%Y%m%d-%H%M%S).tar.gz" .
unzip -o /www/backup/twogether/TwoGether_0.1.4_baota_*.zip -d /www/wwwroot/twogether.dacongya.cn
bash deploy/update.sh
```

2. 宝塔网站运行目录继续使用 `/apps/say`。在 Nginx 当前 `server { ... }` 中添加上传大小设置；在现有 `/api/` 段补充上传超时，保存并重载：

```nginx
client_max_body_size 1040m;
client_body_timeout 600s;

# 放在已有 location /api/ { ... } 内
proxy_send_timeout 600s;
```

已有 `/downloads/` alias 必须指向 `/www/wwwroot/twogether.dacongya.cn/apps/say/downloads/`；`latest.json` 继续配置 `Cache-Control no-store`。不要改回项目根目录的 downloads。
角色资源同步需要在下方 `/downloads/` 段添加跨域响应头 `add_header Access-Control-Allow-Origin "*" always;`，保存并重载 Nginx。

3. 更新脚本首次自动生成管理员账号配置，不覆盖已有值。首次用宝塔文件管理打开项目根 `.env`，查看 `ADMIN_USERNAME`、`ADMIN_PASSWORD`，登录管理端；`ADMIN_JWT_SECRET` 不需要输入。之后可在“账号设置”直接修改账号和密码，验证当前密码后保存并重新登录，无需重新部署。保存的账号优先于 `.env`，保存在 Docker 管理数据卷的 `account.json` 中（仅保存密码摘要），重启和后续更新继续生效。

4. 初始资源包含男生、女生各自的待机动作。旧版内置的男生挥手、比心及女生挥手会在升级时按原始资源指纹移除，已上传替换过的素材保留。角色标识和动作标识仅用小写字母、数字、下划线、短横线，首位为字母；每个启用角色必须有启用且循环播放的默认动作，可在管理端设置。新增角色、编辑动作后点击“发布资源”；没有修改时不产生新修订号。新版桌面端通过 SSE 接收发布通知并同步所选角色，断线重连会补查目录，控制面板仍可手动同步。

5. 动作上传为 PNG 帧序列 ZIP，文件名按数字顺序播放；最多512帧，ZIP ≤ 256MB，解压后 ≤ 512MB，单帧 ≤ 20MB、宽高 ≤ 2048px，同一动作各帧尺寸一致。管理端可预览、改名、改帧率、改循环、停用或删除。发布前的编辑不会改变在线客户端；下载失败保留原资源，离线使用本地缓存。

6. “安装包与更新”上传本机已签名的安装包、对应 `.sig` 文件、版本号、更新标题和备注，先保存，再“发布更新”。Windows 上传 `.exe`；macOS 选择“通用版”，上传同次通用构建的 `.dmg`、`.app.tar.gz` 和更新包对应的 `.sig`；Linux 上传 `.AppImage.tar.gz`。每个文件最多512MB，Nginx 请求上限为1040MB。网页 Mac 下载只显示一个通用版 DMG，更新清单自动覆盖 Intel 和苹果 M 系列芯片。同版本分平台发布会合并更新清单，其他版本会创建新的清单。服务器校验更新包签名，不接受签名不匹配的文件；不要上传 `.tauri-updater.key` 私钥。更新标题和备注同步到网页和桌面更新确认框，保留自动安装和确认后安装两种模式。

7. “安装说明”保存后立即出现在公开下载区域，不需要重新发程序版本。网页留言从在线桌面端能力中显示对应角色动作。

管理数据保存在 Docker `admin_data` 卷；上传资源和安装包保存在 `apps/say/downloads`。后续备份须同时包含此卷和 downloads。覆盖源码不会覆盖管理数据，资源 ZIP 使用内容哈希命名。不要执行 `docker compose down -v`。

验证命令：

```bash
curl -fsS https://twogether.dacongya.cn/api/v1/health
curl -fsS https://twogether.dacongya.cn/api/v1/content/catalog
curl -fsS https://twogether.dacongya.cn/downloads/latest.json
curl -I https://twogether.dacongya.cn/admin/
```

仅更新服务器时执行 `powershell -NoProfile -ExecutionPolicy Bypass -File deploy/package-release.ps1 -ServerOnly`，无需构建桌面端。桌面程序功能变更时双击项目根目录的 `build-desktop.cmd` 或执行 `pnpm release:desktop`，自动递增版本号、签名构建并整理上传文件，再通过管理端发布。完整步骤见 [桌面端一键打包](DESKTOP_RELEASE.md)。

部署 ZIP 和 SHA256 校验文件输出到项目同级的 `twoGether-releases` 文件夹，不放入项目目录。先按 README 的本地检查步骤验证，再执行上述打包命令。

---

以下为原有部署配置说明，旧版文件名仅用于说明首次部署流程；本次使用上述 0.1.4 文件名。

正式域名：`https://twogether.dacongya.cn`。
网页端和桌面端 API：`https://twogether.dacongya.cn/api/v1`。
桌面版本检测：`https://twogether.dacongya.cn/api/v1/content/update`；无版本时返回204。旧版客户端仍可使用 `/downloads/latest.json`。新接口按 `PUBLIC_ORIGIN` 返回当前部署的安装包地址，本地开发使用 `http://127.0.0.1:5926`，正式部署使用线上 HTTPS 域名。

0.1.3 默认播放帧率为 24 FPS，升级保留已保存的帧率；旧客户端若显示 12 FPS，可在控制面板调整为 24。男女角色自动读取全部动作的可见边界并统一显示比例，无需为新分辨率手填尺寸；女生已支持待机和挥手，网页按客户端能力显示动作。

部署包包含完整源码、素材、网页、Windows 安装包和更新签名；不含 node_modules、dist、Rust target、Git 历史、缓存、本机 .env、签名私钥。服务端和共享包由 Docker 重新构建；从部署包首次启动本地桌宠时，先按 README 构建共享包。Linux 依赖由 Docker 安装，不要复制本机 Windows 的 node_modules。

## 一、宝塔准备

1. 在宝塔安装 Docker 和 Docker Compose v2.20+，终端确认 `docker info`、`docker compose version` 可用。需能拉取 `node:22-bookworm-slim`、`mysql:8.4`、`redis:7.4-alpine`。
2. 网站域名使用 `twogether.dacongya.cn`，解析至阿里云服务器 IP，申请并启用 HTTPS。已有网站保留证书及原有配置。
3. 项目目录固定为 `/www/wwwroot/twogether.dacongya.cn`；宝塔网站设置的“运行目录”为该目录下的 `/apps/say`，即 Nginx root 为 `/www/wwwroot/twogether.dacongya.cn/apps/say`。
4. 宝塔及阿里云安全组放行网站 80、443；API 由 Nginx 转发到本机 9424。MySQL/Redis 使用容器内部网络，不占用宝塔的 3306/6379。
5. 本部署沿用项目已有的 Docker MySQL。不要改接宝塔 MySQL，也不要在已有数据库上重新生成密码。更新必须在原项目目录执行，沿用原 Compose 项目名、`.env` 和数据卷。

## 二、上传与解压

宝塔文件管理中创建 `/www/backup/twogether`，把 ZIP 和同名 `.sha256` 文件上传到这里。不要把 ZIP 放到 `apps/say` 公共目录。

进入宝塔终端。把下方 `TwoGether_0.1.3_baota_*.zip` 换成这次上传的完整 ZIP 文件名；同一目录只保留一份本次 ZIP 时可直接使用通配符。

```bash
mkdir -p /www/backup/twogether /www/wwwroot/twogether.dacongya.cn
cd /www/backup/twogether
sha256sum -c TwoGether_0.1.3_baota_*.zip.sha256

# 更新旧项目时，在覆盖代码前备份；首次安装可跳过这两行。
cd /www/wwwroot/twogether.dacongya.cn
tar --exclude='./node_modules' --exclude='*/node_modules' --exclude='*/target' --exclude='./.git' --exclude='./releases' -czf "/www/backup/twogether/code-$(date +%Y%m%d-%H%M%S).tar.gz" .

# ZIP 内直接是 apps、deploy、docker 等目录，无多套一层项目目录。
unzip -o /www/backup/twogether/TwoGether_0.1.3_baota_*.zip -d /www/wwwroot/twogether.dacongya.cn
cd /www/wwwroot/twogether.dacongya.cn
bash deploy/update.sh
```

如果服务器没有 `unzip`，也可用宝塔文件管理将 ZIP 解压到上述项目目录，再执行 `bash deploy/update.sh`。

更新脚本会：保留原 `.env`，构建生产镜像，启动 MySQL/Redis，备份数据库和 `.env` 到 `/www/backup/twogether/日期-时间-进程号/`，运行 Prisma 增量迁移，更新服务并等待健康检查通过。不会删除旧下载文件或数据库卷。构建失败时不会主动停止旧服务。

首次安装且没有 `.env` 时，脚本自动生成数据库及 JWT 密钥。若需要意见反馈邮件，在项目根 `.env` 中填写 `SMTP_AUTH_CODE=你的QQ邮箱SMTP授权码`，保留其他配置，然后再次执行更新脚本。已有 `.env` 不会补写或替换任何密钥；已有站点缺少 SMTP 配置时也需自行补充 `SMTP_USER=605756936@qq.com` 和 `SMTP_AUTH_CODE`。

不要执行 `docker compose down -v`，它会删除数据库卷。不要把新生成的数据库密码套用到旧数据卷。

## 三、宝塔 Nginx 配置

网站 → 设置 → 配置文件，在当前 `server { ... }` 内确认下面三段存在。已有 `/api/` 段则更新原段，不要重复添加；保留宝塔 SSL、证书验证及其他配置。完整现有模板见 `deploy/nginx-twogether.dacongya.cn.conf`，无需整份覆盖宝塔配置。

```nginx
location /api/ {
    proxy_pass http://127.0.0.1:9424;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Connection "";
    proxy_buffering off;
    proxy_cache off;
    chunked_transfer_encoding off;
    proxy_read_timeout 3600s;
}

location ^~ /downloads/ {
    alias /www/wwwroot/twogether.dacongya.cn/apps/say/downloads/;
    add_header Access-Control-Allow-Origin "*" always;
}

location = /downloads/latest.json {
    alias /www/wwwroot/twogether.dacongya.cn/apps/say/downloads/latest.json;
    default_type application/json;
    add_header Cache-Control "no-store" always;
}
```

宝塔保存配置后重载 Nginx，或执行：

```bash
/www/server/nginx/sbin/nginx -t && /etc/init.d/nginx reload
```

本包下载链接为 `/downloads/TwoGether_0.1.3_x64-setup.exe`，文件已放在 `apps/say/downloads/`；无需另建 API 下载接口。网站运行目录必须是 `apps/say`，不可将项目根目录直接暴露为网站根目录。

## 四、验证和后续更新

```bash
cd /www/wwwroot/twogether.dacongya.cn
docker compose -f docker-compose.yml -f docker-compose.prod.yml ps
curl -fsS https://twogether.dacongya.cn/api/v1/health
curl -fsS https://twogether.dacongya.cn/downloads/latest.json
curl -I https://twogether.dacongya.cn/downloads/TwoGether_0.1.3_x64-setup.exe
```

健康接口应返回 `status: "ok"`、`database: "up"`；清单应返回 `version: "0.1.3"`；安装包应为 HTTP 200。浏览器强制刷新网页，检查下载版本、留言及动作；在已支持更新器的旧客户端点击“检查更新”。尚未启用更新器的旧安装包需要手动安装一次新版。包内签名使用原有私钥，服务器不需要也不应接收该私钥。

后续收到新 ZIP，仍按“先备份代码 → 解压覆盖 → `bash deploy/update.sh`”更新。只改网页文件时保存即生效，无需重建服务；本次完整更新建议执行脚本。

查看故障日志：

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml logs --tail=100 server
docker compose -f docker-compose.yml -f docker-compose.prod.yml logs --tail=100 mysql
```

## 五、回滚

代码备份保存于第二步生成的 `code-日期时间.tar.gz`；数据库和 `.env` 备份保存在更新脚本最后打印的目录。

```bash
cd /www/wwwroot/twogether.dacongya.cn
docker compose -f docker-compose.yml -f docker-compose.prod.yml stop server
# 用实际备份文件替换下面的路径。
tar -xzf /www/backup/twogether/code-日期时间.tar.gz -C /www/wwwroot/twogether.dacongya.cn
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build --no-deps --wait --wait-timeout 180 server
```

本次已存在的 Prisma 迁移均未修改，已有站点只会执行未应用的迁移。若之后的版本需要恢复数据库，先停止 server，再将备份导入；恢复会覆盖备份之后写入的数据，应先核实备份时间：

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml exec -T mysql sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot "$MYSQL_DATABASE"' < /www/backup/twogether/实际备份目录/database.sql
```

## 六、本机重新制作部署包

Windows 在项目根目录执行，私钥仅保存在本机：

```powershell
$env:TAURI_SIGNING_PRIVATE_KEY = (Resolve-Path apps/desktop/.tauri-updater.key).Path
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ''
pnpm --filter @twogether/shared build
pnpm --filter @twogether/server prisma:generate
pnpm --filter @twogether/server build
pnpm --filter @twogether/desktop tauri build --bundles nsis
powershell -NoProfile -ExecutionPolicy Bypass -File deploy/package-release.ps1
```

发布下一版本时同步修改桌面 `package.json`、`src-tauri/Cargo.toml`、`tauri.conf.json` 及网页版本号/下载链接，再重新构建。打包脚本从 Tauri 版本号生成 `latest.json`、复制安装包及 `.sig`、生成完整 ZIP 和 SHA256。

macOS 需要在 Mac 上构建并实机验证后再发布。本包只提供 Windows 0.1.3 安装包；未提供 macOS 更新条目。
