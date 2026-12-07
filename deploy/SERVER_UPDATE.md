# 宝塔服务器日常更新

本文用于稳定后的日常更新，保留数据库、账号、角色、用户授权、下载文件和 `.env`。测试阶段需要反复清空旧数据、完全覆盖部署，或尚未安装服务时，使用 [宝塔完全重新部署](BAOTA_DEPLOY.md#完全重新部署)；站点目录是否为空不作为选择依据。

服务器目录固定为 `/www/wwwroot/twogether.dacongya.cn`，网站运行目录保持 `/apps/say`。

先按修改内容选择流程：

| 修改内容 | 要做的事 |
| --- | --- |
| 接口、网页留言、管理端 | 生成服务器 ZIP，上传宝塔，执行服务器更新命令 |
| 桌面人物、控制面板、提醒等桌面程序 | 运行一键工具，自动提高版本号并生成签名安装包，通过管理端发布 |
| 服务器和桌面程序都改了 | 两种流程都执行；先更新服务器，再发布桌面安装包 |
| 管理端增加角色、动作或修改安装说明 | 在管理端保存、发布，无需编译安装包或部署源码 |

2026-12-07新增网页「我的发送记录」：从包含本轮`apps/say/message.html`与`say.css`的源码生成新服务器ZIP，再按本页保留数据更新并刷新留言页。记录、图片及回执保存在发送者当前浏览器，按接口环境 / 收件码隔离；已有回执接口可直接复用，无新增数据库迁移、不需要重打桌面安装包。只有更新后的成功发送才会保存，清除网站数据或更换浏览器 / 设备后不能恢复；本机存储失败不会阻断留言发送。

2026-12-07的1.0.6包含留言回执及图片发送 / 桌面预览悬浮 / 保存 / 主动设为壁纸 / 独立点赞：上传本次服务器ZIP并按本页保留数据更新，自动执行`20261124000000_inbox_read_receipts`和`20261207000000_inbox_images`；再按[桌面发布](DESKTOP_RELEASE.md#当前版本发布)上传1.0.6安装包与签名，刷新留言网页后重新分享新版链接。旧6位链接兼容文字收件，但没有回执或图片。迁移字段与待验收边界见[留言回执升级](DATABASE.md#留言已读回执升级2026-12-07)及[图片留言升级](DATABASE.md#图片留言升级2026-12-07)，本次产物 / 验证结果见[交接记录](../docs/HANDOFF.md)。图片沿用现有管理数据卷，禁止把私有图片目录配置成静态下载目录；原API代理和上传上限继续适用。

同日之前已交付的桌面1.0.5仅修复启动位置及Windows显示变化适配，该批ZIP / EXE排除了当时未完成的回执及其迁移。请勿用这批旧产物部署回执。下列2026-11-19及更早的服务器调整，只有尚未部署时才需要补做本页流程。

2026-11-19用户管理更新：最新迁移`20261119093000_desktop_user_admin_note`增加管理员备注；安装时间使用首次联网登记的`DesktopUser.createdAt`，另支持删除备注与删除用户。只需本页服务器更新流程，自动应用全部待执行迁移并刷新管理网页；不需要仅为这批改动重打桌面包。字段与上线说明见 [用户管理员备注升级](DATABASE.md#用户管理员备注升级)。

同日修复「删除备注」连带保存未提交授权：管理网页改用独立的`DELETE /api/v1/admin/users/:id/note`。必须一并更新服务器与管理网页，再Ctrl+F5刷新；此修复没有新增迁移、无需重打桌面包或修改Nginx。部署后打开用户编辑弹窗，修改授权 / 开关但不保存，再删除备注，确认备注消失、编辑仍在；取消并重新打开后，授权 / 开关应保持原先已保存的值。

2026-11-19角色管理调整：一并更新服务器与管理网页以提供角色库与`PUT /api/v1/admin/character-order`，排序复用已有`sortOrder`，无新增迁移。管理端刷新后，在角色库「调整顺序 → 保存顺序 → 发布资源」，核对桌面及下载页的可见角色顺序。桌面独立角色管理、近期互动缓存与独立首次引导还需按[桌面发布](DESKTOP_RELEASE.md#当前版本发布)发布新版安装包；先完成本页服务器更新，再发布桌面。后续仅排序 / 上传动作不需要重新编译桌面。

首次上线分享语录：先更新服务器与管理网页，自动应用 `20261118150000_share_quotes`，再按 [桌面发布](DESKTOP_RELEASE.md#当前版本发布) 发布支持语录的桌面包。后续公用 / 角色语录仅在管理端保存并「发布资源」即可同步，不需要重打包；旧桌面继续使用内置语录。字段与兼容性见 [分享语录升级](DATABASE.md#分享语录升级)。

本文只讲服务器 ZIP。Windows `.exe` 和 Mac `.dmg` 的一键打包、输出目录及管理端发布，单独见 [桌面端一键打包](DESKTOP_RELEASE.md)。

## 服务器：本地打包

在项目根目录执行，后续每次打包都可以复用：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File deploy/package-release.ps1 -ServerOnly
```

ZIP 和同名 `.zip.sha256` 文件输出到项目同级的 `twoGether-releases` 目录，每次文件名带时间戳。

此命令会按 `deploy/pack-characters/nan|nv/<角色名>/<动作名>/` 准备初始角色资源和管理端依赖，包含源码、网页、原始测试素材及下载目录现有文件；不包含 node_modules、dist、Rust target、临时截图、Git 历史、本机 `.env`、管理数据目录和签名私钥。不启动服务、不执行构建或功能测试。首次打包需要先运行 `pnpm install`。`nan`/`nv` 区分性别，其后路径即角色名与动作名；目录为空也可打包（空种子），角色可在管理端创建。已上线库中的角色不会因种子变化自动删除。

脚本会收集当前目录中未被排除的未提交 / 未跟踪文件；先确认发布范围。本次1.0.6从独立发布快照打包，包含两份留言迁移，排除既有无关Prisma字段草稿、临时改写脚本及本机旧下载文件；线上角色与安装包仍由日常更新保留。后续直接从当前工作区打包前，先处理尚未完成的草稿。

`-ServerOnly` 不编译桌面端、不复制 Rust 构建目录里的旧安装包、不重写本地 `latest.json`。桌面程序功能改动需另行提高版本号、编译签名，并在管理端上传发布；本次服务器部署不会把源码变更写入已有安装包。

首次上线资源发布推送功能时，需要先更新服务器，再发布包含该功能的桌面安装包；已安装支持该功能的版本后，日常发布角色 / 动作无需重打安装包。新版桌面端使用 `/api/v1/content/events` SSE 长连接替代10分钟轮询，所选角色更新后自动同步并显示提示；没有修改的资源不会重新发布，未变化的动作继续复用本地资源。现有 Nginx `/api/` 配置已关闭代理缓冲，可直接承载该连接。

## 服务器：上传 ZIP

在宝塔文件管理中创建 `/www/backup/twogether`，将本次的两个文件一起上传到这里：

- `TwoGether_版本_baota_时间.zip`
- `TwoGether_版本_baota_时间.zip.sha256`

保留原文件名，确保两个文件属于同一次打包。ZIP 不要上传到公开的 `apps/say` 目录。

## 服务器：更新命令

在宝塔终端粘贴以下整个代码块，从 `bash <<'TWOGETHER_UPDATE'` 到最后顶格的 `TWOGETHER_UPDATE` 都要包含。后续每次上传后都可以原样复用，不用修改版本号或 ZIP 文件名。命令会选择 `/www/backup/twogether` 中修改时间最新的匹配 ZIP，先显示文件名、校验 SHA256，再备份和更新；旧包的重新上传会影响选择顺序。

```bash
bash <<'TWOGETHER_UPDATE'
(
set -Eeuo pipefail
trap 'printf "日常更新失败（第 %s 行），请提供上方报错。\n" "$LINENO" >&2' ERR
umask 077
cd /www/backup/twogether
archive="$(ls -1t TwoGether_*_baota_*.zip 2>/dev/null | head -n 1)"
test -n "$archive" || { echo '没有找到部署 ZIP，已停止。'; exit 1; }
printf '本次部署：%s\n' "$archive"
sha256sum -c "$archive.sha256"
archive="/www/backup/twogether/$archive"

cd /www/wwwroot/twogether.dacongya.cn
test -f .env || { echo '缺少原 .env，已停止。请先恢复与现有数据库匹配的配置，或选择完全重新部署。'; exit 1; }
backup_dir="/www/backup/twogether/before-$(date +%Y%m%d-%H%M%S)-$$"
mkdir -p "$backup_dir"
tar --exclude='./node_modules' --exclude='*/node_modules' --exclude='*/target' --exclude='*/dist' --exclude='./.git' --exclude='./releases' --exclude='./tmp' --exclude='./temp' -czf "$backup_dir/project.tar.gz" .

# 管理数据卷不在项目目录中；运行中的管理端存在时，另外备份。
if docker compose -f docker-compose.yml -f docker-compose.prod.yml exec -T server test -d /var/lib/twogether/admin; then
  docker compose -f docker-compose.yml -f docker-compose.prod.yml exec -T server tar -C /var/lib/twogether/admin -czf - . > "$backup_dir/admin-data.tar.gz"
else
  printf '管理数据卷未单独备份：当前服务未运行，或该版本尚无管理目录。\n'
fi

# 下载文件只补充缺失项，保留线上已有更新清单、安装包和动作资源。
if unzip -Z1 "$archive" | grep '^apps/say/downloads/' >/dev/null; then
  unzip -n "$archive" 'apps/say/downloads/**' -d .
fi
unzip -o "$archive" -d . -x 'apps/say/downloads/**'
bash deploy/update.sh
printf '\n源码、下载文件及已有 .env 备份：%s\n' "$backup_dir"
)
TWOGETHER_UPDATE
```

命令不依赖反斜杠续行，正文交给独立 Bash 执行，失败后停止；若粘贴出错，先按 `Ctrl+C`，不要把剩余正文逐行补执行。缺少原 `.env` 时不会继续生成新密码；恢复配置或清空重装的选择见 [MySQL 1045 故障处理](DATABASE.md#删除配置后出现-mysql-1045)。空种子 ZIP 没有下载文件时跳过下载补充，其余更新照常进行。

出现 `Deployment complete` 且健康接口返回 `status: ok`、`database: up` 表示更新脚本已完成。数据库和 `.env` 的另一份备份位置由 `deploy/update.sh` 在最后输出。

新版更新脚本同时恢复公开网页的读取 / 目录遍历权限，防止私有解压后首页、管理端及图标403；配置、隐藏文件与鉴权角色素材保留原权限。旧包已出现403时，按 [网页权限修复](BAOTA_DEPLOY.md#首页管理端或图标-403) 处理，不需要清空数据。

本流程沿用现有 `.env`、Compose 项目目录、数据库卷和管理数据卷；保留线上账号、角色、更新备注和已发布的 Windows/macOS 下载信息。下载目录已有同名文件不会被本地副本覆盖。新增安装包应通过管理端发布，不能只依赖这个解压命令切换线上版本。

本次数据库调整会在首次启动时自动把旧管理 JSON 数据和管理员账号导入 MySQL，原文件保留供备份，之后业务读写统一使用数据库。Navicat 连接、表说明及迁移检查见 [数据库管理](DATABASE.md)。

日常更新不要删除原项目后重新建目录，也不要执行 `docker compose down -v`。原站点已正确配置时无需重新修改 Nginx；需要主动清空重装时，单独使用 [完全重新部署](BAOTA_DEPLOY.md#完全重新部署)，不要混用两种命令。首次配置或需要检查代理时参阅 `BAOTA_DEPLOY.md`。

## 手动确认结果

部署后由你执行：

```bash
curl -fsS https://twogether.dacongya.cn/api/v1/health
curl -fsS https://twogether.dacongya.cn/api/v1/content/catalog
curl -fsSI https://twogether.dacongya.cn/
curl -fsSI https://twogether.dacongya.cn/admin/
curl -fsSI 'https://twogether.dacongya.cn/logo.png?v=20261116'
(cd /www/wwwroot/twogether.dacongya.cn && docker compose -f docker-compose.yml -f docker-compose.prod.yml ps)
```

浏览器打开介绍下载页 `https://twogether.dacongya.cn/`、带收件码的留言页 `/message.html?code=收件码` 和管理端 `/admin/`，按 Ctrl+F5 刷新。正式环境接口使用 `https://twogether.dacongya.cn/api/v1`。验收管理员登录、旧角色和下载保留、资源发布推送、网页留言与反馈入库。

2026-11-18用户汇总：确认迁移 `20261118110000_desktop_user_presence` 成功，先部署支持省略累计字段的服务器，再按 [当前版本发布](DESKTOP_RELEASE.md#当前版本发布)发布桌面。人物窗联网运行至少一个上报周期后，刷新管理端核对系统、版本及最近活动；默认不上报累计，开启「上报累计使用信息」后再核对时长和天数，关闭后服务器保留旧汇总。旧桌面空值不能当作新功能失败。在线为列表查询时最近2分钟的活动快照，详细口径见 [用户在线与汇总升级](DATABASE.md#用户在线与汇总升级)。本轮构建与测试及原生待验收见 [交接记录](../docs/HANDOFF.md)；服务器ZIP不会自动生成桌面安装包。

首次部署用户角色权限功能：确认迁移 `20261116130000_desktop_users_access` 已执行；在宝塔网站配置中按 [Nginx 规则](BAOTA_DEPLOY.md) 更新 `/downloads/content/` 并检查重载。此路径必须转发到 `/api/v1/content/files/`，直接静态读取会绕过权限检查，不能继续沿用旧规则。更新脚本不会替你修改宝塔站点配置。服务端和代理更新后，再发布新版桌面安装包。旧版桌面仍可使用公开角色；受限角色需要新版。可在管理端创建受限角色，先用未授权桌面确认不可见、资源地址返回404，再授权该用户确认可见、可下载；撤销后联网同步移除，断网期间保留此前已下载的角色。

若更新失败，在宝塔终端查看日志：

```bash
(cd /www/wwwroot/twogether.dacongya.cn && docker compose -f docker-compose.yml -f docker-compose.prod.yml logs --tail=100 server)
```

本地不能验证服务器的 Nginx、网络、Docker 镜像下载和实际数据库状态；这些以服务器执行结果为准。

## Docker 构建时 APT 签名校验失败

出现 `At least one invalid signature was encountered` 或 `The repository ... is not signed` 时，失败点是构建镜像内的 `apt-get update`。旧命令里的 `sed: can't read /etc/apt/sources.list` 已被 `|| true` 跳过，并非本次退出原因。仅凭这些日志不能确定是镜像站响应、代理缓存、Docker磁盘 / inode耗尽还是其他服务器问题。

2026-12-07修正后的`docker/server/Dockerfile`只处理实际存在的源文件，要求全部索引更新成功，禁用HTTP代理缓存并重试下载；阿里云源失败后清除本次APT索引并尝试Debian官方源，始终保留签名校验。当前基础镜像未预装CA证书，不能只把源地址改成HTTPS，否则会先遇到证书验证失败。不要使用`trusted=yes`、`--allow-unauthenticated`或关闭TLS校验。

先在宝塔终端完整执行以下只读检查：

```bash
bash <<'TWOGETHER_APT_CHECK'
set -eu
docker_root="$(docker info --format '{{.DockerRootDir}}')"
df -h / "$docker_root"
df -i / "$docker_root"
docker system df
date -u
TWOGETHER_APT_CHECK
```

磁盘空间或inode耗尽时先释放相应空间；若`docker system df`显示构建缓存占用较大，可运行`docker builder prune --filter 'until=24h'`并确认，清除超过24小时未使用的构建缓存。此命令作用于当前Docker构建器，其他项目的缓存也会受影响；不删除业务数据卷。不要用`docker compose down -v`或清理数据库卷来处理构建错误。

空间 / inode正常后，上传含修正的服务器ZIP及其配套SHA256，重新执行本页[更新命令](#服务器更新命令)。若已单独替换服务器的`docker/server/Dockerfile`，可直接续跑：

```bash
(cd /www/wwwroot/twogether.dacongya.cn && bash deploy/update.sh)
```

仍然失败时提供新的完整APT报错和上述检查结果。仅在怀疑构建缓存损坏时额外执行以下无缓存构建，成功后再续跑`update.sh`：

```bash
bash <<'TWOGETHER_APT_REBUILD'
set -eu
cd /www/wwwroot/twogether.dacongya.cn
docker compose -f docker-compose.yml -f docker-compose.prod.yml build --no-cache server
bash deploy/update.sh
TWOGETHER_APT_REBUILD
```

该错误发生在`update.sh`的镜像构建阶段，本次尝试尚未执行后面的MySQL备份、服务替换及数据库迁移；上传解压步骤已执行的网页 / 源码会保留。此修正不改接口、数据库或桌面代码，不需要重打1.0.6桌面安装包。

## 备份与恢复

上传覆盖前的 `before-*` 目录保存项目源码、下载文件、原 `.env` 和可用时的旧管理文件；`update.sh` 另将迁移前 MySQL、`.env` 及旧管理目录备份至最后输出的目录。数据库业务数据、`apps/say/downloads/` 和环境配置需要一起保留，不能仅备份 Git。Navicat 与表结构说明见 [数据库管理](DATABASE.md)。

回滚前先核对备份时间、数据文件及目标数据库结构；备份之后的写入不会包含在旧备份内。先停止服务端，按实际备份路径恢复代码与需要的文件：

```bash
(
set -e
cd /www/wwwroot/twogether.dacongya.cn
docker compose -f docker-compose.yml -f docker-compose.prod.yml stop server
tar -xzf /www/backup/twogether/before-实际时间/project.tar.gz -C /www/wwwroot/twogether.dacongya.cn
)
```

若需要一并恢复数据库，使用与该代码兼容的备份；此操作恢复备份中的数据，不会保留之后的业务写入：

```bash
(cd /www/wwwroot/twogether.dacongya.cn && docker compose -f docker-compose.yml -f docker-compose.prod.yml exec -T mysql sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot "$MYSQL_DATABASE"' < /www/backup/twogether/实际备份目录/database.sql)
```

确认环境配置和下载文件也已恢复，再启动并检查健康、页面及业务数据：

```bash
(cd /www/wwwroot/twogether.dacongya.cn && docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build --no-deps --wait --wait-timeout 180 server)
```

不能只回退代码就假定迁移已回退；涉及表结构变化时按对应版本的数据兼容性核对。生产恢复需由维护者在确认备份后执行。
