# TwoGether 0.1.1 宝塔部署与更新

正式域名：`https://twogether.dacongya.cn`。
网页端和桌面端 API：`https://twogether.dacongya.cn/api/v1`。
桌面更新清单：`https://twogether.dacongya.cn/downloads/latest.json`。

部署包包含完整源码、素材、网页、已构建的 JS 文件、Windows 安装包和更新签名；不含 node_modules、Rust target、Git 历史、缓存、本机 .env、签名私钥。Linux 依赖由 Docker 安装，不要复制本机 Windows 的 node_modules。

## 一、宝塔准备

1. 在宝塔安装 Docker 和 Docker Compose v2.20+，终端确认 `docker info`、`docker compose version` 可用。需能拉取 `node:22-bookworm-slim`、`mysql:8.4`、`redis:7.4-alpine`。
2. 网站域名使用 `twogether.dacongya.cn`，解析至阿里云服务器 IP，申请并启用 HTTPS。已有网站保留证书及原有配置。
3. 项目目录固定为 `/www/wwwroot/twogether.dacongya.cn`；宝塔网站设置的“运行目录”为该目录下的 `/apps/say`，即 Nginx root 为 `/www/wwwroot/twogether.dacongya.cn/apps/say`。
4. 宝塔及阿里云安全组放行网站 80、443；API 由 Nginx 转发到本机 9424。MySQL/Redis 使用容器内部网络，不占用宝塔的 3306/6379。
5. 本部署沿用项目已有的 Docker MySQL。不要改接宝塔 MySQL，也不要在已有数据库上重新生成密码。更新必须在原项目目录执行，沿用原 Compose 项目名、`.env` 和数据卷。

## 二、上传与解压

宝塔文件管理中创建 `/www/backup/twogether`，把 ZIP 和同名 `.sha256` 文件上传到这里。不要把 ZIP 放到 `apps/say` 公共目录。

进入宝塔终端。把下方 `TwoGether_0.1.1_baota_*.zip` 换成这次上传的完整 ZIP 文件名；同一目录只保留一份本次 ZIP 时可直接使用通配符。

```bash
mkdir -p /www/backup/twogether /www/wwwroot/twogether.dacongya.cn
cd /www/backup/twogether
sha256sum -c TwoGether_0.1.1_baota_*.zip.sha256

# 更新旧项目时，在覆盖代码前备份；首次安装可跳过这两行。
cd /www/wwwroot/twogether.dacongya.cn
tar --exclude='./node_modules' --exclude='*/node_modules' --exclude='*/target' --exclude='./.git' --exclude='./releases' -czf "/www/backup/twogether/code-$(date +%Y%m%d-%H%M%S).tar.gz" .

# ZIP 内直接是 apps、deploy、docker 等目录，无多套一层项目目录。
unzip -o /www/backup/twogether/TwoGether_0.1.1_baota_*.zip -d /www/wwwroot/twogether.dacongya.cn
cd /www/wwwroot/twogether.dacongya.cn
bash deploy/update.sh
```

如果服务器没有 `unzip`，也可用宝塔文件管理将 ZIP 解压到上述项目目录，再执行 `bash deploy/update.sh`。

更新脚本会：保留原 `.env`，构建生产镜像，启动 MySQL/Redis，备份数据库和 `.env` 到 `/www/backup/twogether/日期-时间-进程号/`，运行 Prisma 增量迁移，更新服务并等待健康检查通过。不会删除旧下载文件或数据库卷。构建失败时不会主动停止旧服务。

首次安装且没有 `.env` 时，脚本自动生成数据库及 JWT 密钥。若需要意见反馈邮件，在项目根 `.env` 中填写 `SMTP_AUTH_CODE=你的QQ邮箱SMTP授权码`，保留其他配置，然后再次执行更新脚本。已有 `.env` 不会补写或替换任何密钥；已有站点缺少 SMTP 配置时也需自行补充 `SMTP_USER=605756936@qq.com` 和 `SMTP_AUTH_CODE`。

不要执行 `docker compose down -v`，它会删除数据库卷。不要把新生成的数据库密码套用到旧数据卷。

## 三、宝塔 Nginx 配置

网站 → 设置 → 配置文件，在当前 `server { ... }` 内确认下面两段存在。已有 `/api/` 段则更新原段，不要重复添加；保留宝塔 SSL、证书验证及其他配置。完整现有模板见 `deploy/nginx-twogether.dacongya.cn.conf`，无需整份覆盖宝塔配置。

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

location = /downloads/latest.json {
    default_type application/json;
    add_header Cache-Control "no-store" always;
    try_files $uri =404;
}
```

宝塔保存配置后重载 Nginx，或执行：

```bash
/www/server/nginx/sbin/nginx -t && /etc/init.d/nginx reload
```

本包下载链接为 `/downloads/TwoGether_0.1.1_x64-setup.exe`，文件已放在 `apps/say/downloads/`；无需另建 API 下载接口。网站运行目录必须是 `apps/say`，不可将项目根目录直接暴露为网站根目录。

## 四、验证和后续更新

```bash
cd /www/wwwroot/twogether.dacongya.cn
docker compose -f docker-compose.yml -f docker-compose.prod.yml ps
curl -fsS https://twogether.dacongya.cn/api/v1/health
curl -fsS https://twogether.dacongya.cn/downloads/latest.json
curl -I https://twogether.dacongya.cn/downloads/TwoGether_0.1.1_x64-setup.exe
```

健康接口应返回 `status: "ok"`、`database: "up"`；清单应返回 `version: "0.1.1"`；安装包应为 HTTP 200。浏览器强制刷新网页，检查下载版本、留言及动作；在已支持更新器的旧客户端点击“检查更新”。尚未启用更新器的旧安装包需要手动安装一次新版。包内签名使用原有私钥，服务器不需要也不应接收该私钥。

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

macOS 需要在 Mac 上构建并实机验证后再发布。本包只提供 Windows 0.1.1 安装包；未提供 macOS 更新条目。
