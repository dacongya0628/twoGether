# 宝塔首次部署与 Nginx

仅用于尚未安装 TwoGether 的新站点。已有数据的站点使用 [服务器日常更新](SERVER_UPDATE.md)，不要删除 `.env` 或数据卷。桌面包另见 [桌面发布](DESKTOP_RELEASE.md)。

## 环境准备

- 安装 Docker 与 Compose v2.20+，确认 `docker info`、`docker compose version` 可用；可拉取 `node:22-bookworm-slim`、`mysql:8.4`、`redis:7.4-alpine`。
- 为 `twogether.dacongya.cn` 配置域名解析、HTTPS 和网站端口 80 / 443。
- 项目路径为 `/www/wwwroot/twogether.dacongya.cn`；宝塔运行目录设为 `/apps/say`，不能将源码根目录作为公开网站目录。
- 服务端由 Nginx 转发至本机 9424；MySQL 使用项目的 Docker 实例。连接与端口见 [数据库管理](DATABASE.md)。

## 首次安装

按 [日常更新文档的本地打包步骤](SERVER_UPDATE.md#服务器本地打包) 生成服务器 ZIP 与 SHA256，上传至 `/www/backup/twogether`。首次解压前核对目录没有已有部署数据；下方校验失败会停止。

```bash
(
set -e
cd /www/backup/twogether
archive="$(ls -1t TwoGether_*_baota_*.zip 2>/dev/null | head -n 1)"
test -n "$archive" || { echo '没有找到部署 ZIP'; exit 1; }
printf '本次首次部署：%s\n' "$archive"
sha256sum -c "$archive.sha256"
mkdir -p /www/wwwroot/twogether.dacongya.cn
test -z "$(ls -A /www/wwwroot/twogether.dacongya.cn)"
unzip -o "$archive" -d /www/wwwroot/twogether.dacongya.cn
cd /www/wwwroot/twogether.dacongya.cn
bash deploy/update.sh
)
```

宝塔已创建默认首页或 `.well-known` 的目录不满足空目录检查；先核对并通过文件管理整理后再执行，不删除不明文件。无需运行 `down -v` 或重新生成旧数据库密码。

脚本首次生成 `.env`、数据库与 JWT 密钥和初始管理员信息；容器启动前执行 Prisma 增量迁移。管理员登录后保存到 MySQL，后续修改账号优先于 `.env` 的初始值。

如需反馈邮件，在服务器 `.env` 配置 `SMTP_USER`、`SMTP_AUTH_CODE` 后再运行更新脚本；授权码不能使用邮箱登录密码。邮件失败仍保留数据库中的反馈正文和发送状态。

## Nginx

在现有 `server { ... }` 内配置以下内容，保留宝塔的证书、验证和其他必要配置；已有对应段落时修改原段，不重复添加。站点模板参见 [nginx-twogether.dacongya.cn.conf](nginx-twogether.dacongya.cn.conf)。

```nginx
client_max_body_size 1040m;
client_body_timeout 600s;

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

安装包使用网站 root 下的 `apps/say/downloads/`，不需要另建旧版 alias。角色图片与 ZIP 必须通过上述 `/downloads/content/` 代理交给 API 校验权限，禁止保留直接 `try_files` 或 alias 静态开放角色资源的旧规则。SSE 需要关闭代理缓冲；保留上传限制及超时。资源跨域由 API 统一处理。保存后检查并重载：

```bash
/www/server/nginx/sbin/nginx -t && /etc/init.d/nginx reload
```

## 验收与后续

健康检查、页面入口、日志和日常更新命令统一见 [服务器日常更新](SERVER_UPDATE.md)。首次管理员信息在服务器项目 `.env` 中自行查看，登录后在“账号设置”修改。角色发布与素材限制见 [项目说明](../docs/PROJECT.md#角色资源与桌面行为)。

首次部署尚未发布安装包时，下载页可以显示“暂未发布”；不要把缺少安装包当成数据库异常。按桌面发布文档上传并发布后，再测试公开下载与旧版更新。

备份与恢复统一见 [服务器备份与恢复](SERVER_UPDATE.md#备份与恢复)，不要使用历史上重置版本并清空数据的流程。
