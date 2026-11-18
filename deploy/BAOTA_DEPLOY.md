# 宝塔完全重新部署与 Nginx

本文用于首次部署，或测试阶段反复清空旧数据、完全重新部署。站点目录可以已存在且非空，保留 `.well-known`、`.user.ini` 等宝塔文件。稳定后需要保留数据时，改用 [服务器日常更新](SERVER_UPDATE.md)。桌面包另见 [桌面发布](DESKTOP_RELEASE.md)。

## 环境准备

- 安装 Docker 与 Compose v2.20+，确认 `docker info`、`docker compose version` 可用；可拉取 `node:22-bookworm-slim`、`mysql:8.4`、`redis:7.4-alpine`。
- 为 `twogether.dacongya.cn` 配置域名解析、HTTPS 和网站端口 80 / 443。
- 项目路径为 `/www/wwwroot/twogether.dacongya.cn`；宝塔运行目录设为 `/apps/say`，不能将源码根目录作为公开网站目录。
- 服务端由 Nginx 转发至本机 9424；MySQL 使用项目的 Docker 实例。连接与端口见 [数据库管理](DATABASE.md)。

## 完全重新部署

1. 在本机项目根目录按 [服务器本地打包](SERVER_UPDATE.md#服务器本地打包) 生成服务器 ZIP 与同名 `.zip.sha256`，两种部署方式使用同一打包命令。
2. 将两个文件上传到 `/www/backup/twogether`，保留原文件名，不要先手动覆盖站点文件，也不要删除站点目录。
3. 在宝塔终端的任意目录执行下方整个命令块，从 `bash <<'TWOGETHER_REDEPLOY'` 到最后单独一行的 `TWOGETHER_REDEPLOY` 都要包含；最后的结束标记必须顶格。每次重新上传后都可以原样复用，命令选择修改时间最新的匹配 ZIP；重新上传旧包也会改变选择顺序，先核对输出的包名。

**本流程会永久清空当前项目的数据库和旧管理数据卷**，包括账号、角色、用户授权、留言、反馈及安装包发布记录。旧源码、下载目录和 `.env` 移到 `/www/backup/twogether/redeploy-时间-编号/project/`，不带回新站点；该文件归档不包含被删除的数据库，不能据此恢复旧记录。需要保留这些记录时使用日常更新。

```bash
bash <<'TWOGETHER_REDEPLOY'
(
set -Eeuo pipefail
trap 'printf "重新部署失败（第 %s 行），请提供上方报错。\n" "$LINENO" >&2' ERR
umask 077
cd /www/backup/twogether
archive="$(ls -1t TwoGether_*_baota_*.zip 2>/dev/null | head -n 1)"
test -n "$archive" || { echo '没有找到部署 ZIP'; exit 1; }
printf '本次完全重新部署（清空旧数据）：%s\n' "$archive"
sha256sum -c "$archive.sha256"
archive="/www/backup/twogether/$archive"

mkdir -p /www/wwwroot/twogether.dacongya.cn
cd /www/wwwroot/twogether.dacongya.cn
reset_backup="/www/backup/twogether/redeploy-$(date +%Y%m%d-%H%M%S)-$$"
mkdir -p "$reset_backup/project" "$reset_backup/release"
unzip -q "$archive" -d "$reset_backup/release"
test -f "$reset_backup/release/docker-compose.yml"
test -f "$reset_backup/release/docker-compose.prod.yml"
test -f "$reset_backup/release/deploy/update.sh"

# 沿用站点目录确定 Compose 项目；配置丢失时也可清理该项目的旧卷。
if [[ ! -f .env ]]; then touch .env; fi
docker compose --project-directory "$PWD" -f "$reset_backup/release/docker-compose.yml" -f "$reset_backup/release/docker-compose.prod.yml" down --volumes

# 仅归档项目文件，不清空站点根目录或移动宝塔文件。
for entry in apps packages docker deploy docs tests .github node_modules admin-data downloads .env .env.example .dockerignore .gitattributes .gitignore AGENTS.md README.md build-desktop.cmd build-desktop-major.cmd build-desktop-minor.cmd docker-compose.yml docker-compose.dev.yml docker-compose.prod.yml package.json pnpm-lock.yaml pnpm-workspace.yaml; do
  if [[ -e "$entry" || -L "$entry" ]]; then
    mv -- "$entry" "$reset_backup/project/"
  fi
done
shopt -s dotglob nullglob
for incoming in "$reset_backup/release/"*; do
  case "${incoming##*/}" in .well-known|.user.ini|.htaccess|.htpasswd) continue ;; esac
  mv -- "$incoming" .
done

# 实际网页运行目录中的宝塔文件也沿用原内容。
for entry in .well-known .user.ini .htaccess .htpasswd; do
  if [[ -e "$reset_backup/project/apps/say/$entry" || -L "$reset_backup/project/apps/say/$entry" ]]; then
    if [[ -e "apps/say/$entry" || -L "apps/say/$entry" ]]; then
      mkdir -p "$reset_backup/packaged-webroot"
      mv -- "apps/say/$entry" "$reset_backup/packaged-webroot/"
    fi
    cp -a -- "$reset_backup/project/apps/say/$entry" apps/say/
  fi
done

# 不导入本机下载目录中残留的旧安装包发布清单。
if [[ -f apps/say/downloads/latest.json ]]; then
  mv -- apps/say/downloads/latest.json "$reset_backup/packaged-latest.json"
fi
bash deploy/update.sh
printf '\n旧项目文件归档：%s/project\n' "$reset_backup"
)
TWOGETHER_REDEPLOY
```

该命令不使用反斜杠续行，粘贴时插入空行不会拆断命令；正文交给独立 Bash 执行，失败后停止，不会将剩余正文继续作为宝塔终端的独立命令运行。若曾出现 `.env` 附近的语法错误、`build-desktop.cmd: command not found`、归档路径变成 `/project` 等连续报错，先按 `Ctrl+C` 回到正常提示符，再执行上方完整命令，不要只执行旧命令的后半段。重新执行仍会清空当前项目数据，已生成的旧归档目录保留。

命令先校验并在私有目录完整解压 ZIP，确认必需文件存在后，删除当前 Compose 项目的数据卷，将已知旧项目文件整体归档，再移入新项目；旧 `apps/` 内已从源码删除的文件不会残留。站点根目录的 `.well-known`、`.user.ini`、`.htaccess` 和 `.htpasswd` 保持原样，新包内有同名项也会跳过；实际网页目录 `apps/say/` 原有的这四项也会复制回来，优先沿用线上内容。未列入归档名单且不与新包同名的其他站点文件保留；无需满足空目录条件，不使用清空整个站点的命令。默认使用本项目固定站点目录对应的 Compose 项目；未改过项目名的部署可以直接复用。历史上手动使用过 `-p` / `COMPOSE_PROJECT_NAME` 的部署，需先核对项目名一致。

出现 `Deployment complete` 且健康检查为 `status: ok`、`database: up` 表示脚本完成。新 `.env` 会重新生成数据库密码、JWT 密钥和初始管理员信息；在宝塔文件管理中自行查看 `ADMIN_USERNAME` / `ADMIN_PASSWORD`，不要发送配置内容。角色按本次 ZIP 的种子清单初始化，安装包需要在管理端重新上传并发布，用户授权需重新配置。旧下载文件在归档目录，不能用恢复整个旧目录的方式重新带回旧更新清单。

本流程可在测试阶段反复使用，但每次都会重新初始化数据。它不重置桌面版本、更新签名私钥或用户电脑上的缓存；无需为服务器重部署反复生成签名密钥。稳定后保留现有 `.env` 与数据卷，改用日常更新命令。中途失败先检查报错；从头重跑本命令仍表示同意再次清空数据。

如需反馈邮件，在服务器 `.env` 配置 `SMTP_USER`、`SMTP_AUTH_CODE` 后再运行更新脚本；授权码不能使用邮箱登录密码。邮件失败仍保留数据库中的反馈正文和发送状态。

## Nginx

在现有 `server { ... }` 内配置以下内容，保留宝塔的证书、验证和其他必要配置；已有对应段落时修改原段，不重复添加。站点模板参见 [nginx-twogether.dacongya.cn.conf](nginx-twogether.dacongya.cn.conf)。

```nginx
root /www/wwwroot/twogether.dacongya.cn/apps/say;
index index.html index.htm;

client_max_body_size 1040m;
client_body_timeout 600s;

location ^~ /api/ {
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
    proxy_send_timeout 600s;
}

location ^~ /downloads/content/ {
    proxy_pass http://127.0.0.1:9424/api/v1/content/files/;
    proxy_set_header Authorization $http_authorization;
    proxy_hide_header Cache-Control;
    add_header Cache-Control "private, no-store" always;
}

location = /downloads/latest.json {
    default_type application/json;
    add_header Cache-Control "no-store" always;
    try_files $uri =404;
}
```

安装包使用网站 root 下的 `apps/say/downloads/`，不需要另建旧版 alias。角色图片与 ZIP 必须通过上述 `/downloads/content/` 代理交给 API 校验权限，禁止保留直接 `try_files` 或 alias 静态开放角色资源的旧规则。SSE 需要关闭代理缓冲；保留上传限制及超时。资源跨域由 API 统一处理。

`/api/` 必须保留 `^~`，防止宝塔的 PNG / JPG 等静态文件正则规则抢先匹配管理端预览接口。只将原有 `location /api/ {` 替换为 `location ^~ /api/ {`，原代理内容保持不变，不重复新增同路径规则。保存后检查并重载：

```bash
/www/server/nginx/sbin/nginx -t && /etc/init.d/nginx reload
```

### 首页、管理端或图标 403

先确认宝塔站点运行目录为 `/apps/say`，配置中的 `root` 与上方一致，默认文档包含 `index.html`；源码根目录没有网站首页，不能作为运行目录。

部署命令的 `umask 077` 用于保护配置与备份，但新解压的网页目录也会缺少 Nginx 的读取 / 遍历权限。新版 [update.sh](update.sh) 自动调用 [fix-web-permissions.sh](fix-web-permissions.sh) 恢复公开网页权限；不修改 `.env`、备份、隐藏文件或通过 API 鉴权的 `downloads/content/`，也不修改文件所有者。

已经部署旧 ZIP 且静态页面均为403时，可先执行下面的修复块，不需重置数据库或重新安装桌面端。它与上述脚本使用相同规则；从起始标记到结束标记整体粘贴：

```bash
bash <<'TWOGETHER_WEB_PERMISSIONS'
set -Eeuo pipefail
cd /www/wwwroot/twogether.dacongya.cn
test -f apps/say/index.html
test -f apps/say/admin/index.html
mkdir -p apps/say/downloads
chmod a+x -- . apps
chmod a+rx -- apps/say
find apps/say -mindepth 1 \( -name '.*' -o -path apps/say/downloads/content \) -prune -o -type d -exec chmod a+rx -- {} +
find apps/say -mindepth 1 \( -name '.*' -o -path apps/say/downloads/content \) -prune -o -type f -exec chmod a+r -- {} +
curl -fsSI https://twogether.dacongya.cn/
curl -fsSI https://twogether.dacongya.cn/admin/
curl -fsSI 'https://twogether.dacongya.cn/logo.png?v=20261116'
TWOGETHER_WEB_PERMISSIONS
```

修复文件权限本身不需要重载 Nginx。若还修改了站点 `root` / `index`，按上方命令检查并重载。若仍403，提供 `tail -n 40 /www/wwwlogs/twogether.dacongya.cn.error.log` 输出，区分上级目录权限、错误运行目录与访问规则；不要反复清空数据库。API 健康检查通过只说明后端正常，不代表 Nginx 能读取页面。

首页、留言页、管理端统一引用 `/logo.png?v=20261116` 作为网页图标，沿用当前品牌图片并更新缓存地址；部署后强制刷新，再确认该图片请求返回200。

### 管理端素材预览 404

如果 `/api/v1/admin/files/<哈希>.png` 返回 Nginx 的 HTML 404，而普通管理接口能正常访问，先检查上述 `/api/` 是否缺少 `^~`。修改宝塔站点配置并执行上述检查 / 重载命令即可，不需要重新打包桌面端或重建数据库；更新项目 ZIP 不会自动修改宝塔配置。

重载后登录管理端并刷新，检查图片请求是否返回 200。直接在浏览器地址栏打开管理图片接口不会携带管理端的 Bearer 凭据，正常会返回后端的 JSON 401，不能用这个结果判断文件丢失。若登录后的请求仍返回后端 JSON 404，或已通过鉴权但文件读取返回 404，再核对角色草稿引用及 `apps/say/downloads/content/` 对应文件是否存在，不要通过开放静态资源绕过鉴权。

## 验收与后续

健康检查、页面入口、日志和日常更新命令统一见 [服务器日常更新](SERVER_UPDATE.md)。完全重新部署验收新账号、种子角色和重新发布的安装包；日常更新才检查旧数据保留。新管理员信息在服务器项目 `.env` 中自行查看，登录后在“账号设置”修改。角色发布与素材限制见 [项目说明](../docs/PROJECT.md#角色资源与桌面行为)。

首次部署尚未发布安装包时，下载页可以显示“暂未发布”；不要把缺少安装包当成数据库异常。按桌面发布文档上传并发布后，再测试公开下载与旧版更新。

需要保留数据的备份与恢复见 [服务器备份与恢复](SERVER_UPDATE.md#备份与恢复)。本文重部署中的文件归档不等同于完整数据库备份。
