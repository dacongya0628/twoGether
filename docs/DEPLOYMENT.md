# 部署与发布导航

服务器由维护者自行部署，无需向 AI 提供 SSH 凭据。操作步骤只在下列正文维护，本页作为入口。

2026-12-07发布**1.0.5**：修复桌面启动位置及Windows运行中显示缩放 / 分辨率变化适配。本次只需发布新版桌面安装包；服务器ZIP同时提供，按需用于同步服务器源码和文档。没有新增接口或数据库迁移，已正常运行的服务器不必为这两项修复重新部署。实际产物、验证及Git状态见[交接记录](HANDOFF.md)。

本次发布源码最新迁移仍为`20261119093000_desktop_user_admin_note`，旧迁移须保留。工作区未完成的留言回执及其`20261124000000_inbox_read_receipts`迁移未进入本次安装包、服务器ZIP或发布提交。服务器日常更新会应用包内全部待执行迁移；不要手动执行工作区草稿迁移。

此前角色库 / 草稿排序需要同时更新服务器与管理网页，桌面角色管理、近期动作缓存及独立首次引导需要新版桌面包。若尚未部署这批改动，先完成服务器日常更新，再发布桌面；排序复用原字段，无新增迁移。后续只调整角色顺序时，在管理端保存并发布资源即可。

先按是否保留线上数据选择流程，站点目录是否为空不影响选择：

| 场景 | 使用流程 | 数据处理 |
| --- | --- | --- |
| 测试阶段反复重新打包、完全覆盖，或首次安装 | [完全重新部署](../deploy/BAOTA_DEPLOY.md#完全重新部署) | 清空当前项目数据库与旧管理卷，归档旧项目和下载文件，重新生成 `.env`；保留 `.well-known` 等宝塔文件 |
| 稳定后的日常更新 | [服务器日常更新](../deploy/SERVER_UPDATE.md) | 保留数据库、账号、角色、授权、下载文件与 `.env` |

需要更新服务器时，将本次服务器ZIP与校验文件上传到`/www/backup/twogether`，按所选流程执行可复用命令。桌面1.0.5按[当前版本发布步骤](../deploy/DESKTOP_RELEASE.md#当前版本发布)操作；已有产物直接上传，不再运行递增打包命令。桌面版本与是否清空服务器数据是独立事项。

宝塔终端的两种部署命令都必须整块执行，包含开头的 `bash <<'...'` 与最后顶格的结束标记；中途失败按报错处理，不单独补执行剩余正文。日常更新缺少原 `.env` 时会停止，先恢复配置或明确选择完全重新部署。脚本不会自动修改宝塔 Nginx 配置。

| 任务 | 操作文档 |
| --- | --- |
| 首次安装、反复完全重新部署、宝塔与 Nginx | [BAOTA_DEPLOY.md](../deploy/BAOTA_DEPLOY.md) |
| 现有服务器更新、打 ZIP、验收、备份与恢复 | [SERVER_UPDATE.md](../deploy/SERVER_UPDATE.md) |
| Windows / Mac 本地打包、GitHub Actions、签名与管理端发布 | [DESKTOP_RELEASE.md](../deploy/DESKTOP_RELEASE.md) |
| 独立本地测试安装包，与正式数据和更新隔离 | [独立本地测试包](../deploy/DESKTOP_RELEASE.md#独立本地测试包) |
| 当前免费发布方案：EXE / DMG、临时签名与管理端发布 | [免费发布方案](../deploy/DESKTOP_RELEASE.md#当前采用的免费发布方案) |
| Mac提示无法检查恶意软件，首次打开与实机验收 | [Mac免费版安装](../deploy/DESKTOP_RELEASE.md#mac-免费版首次安装与验收) |
| 后续可选：Developer ID正式签名与公证 | [Apple正式签名与公证](../deploy/MACOS_SIGNING.md) |
| 旧数据迁移、Navicat、表用途与数据库测试 | [DATABASE.md](../deploy/DATABASE.md) |
| 角色可申请 / 仅邀请、旧受限角色迁移与上线顺序 | [角色申请与邀请升级](../deploy/DATABASE.md#角色申请与邀请升级) |
| 删除配置后 MySQL 1045、保留或清空数据的处理选择 | [DATABASE.md 故障处理](../deploy/DATABASE.md#删除配置后出现-mysql-1045) |
| 首页 / 管理端 / 网页图标403，公开网页权限修复 | [BAOTA_DEPLOY.md 网页权限](../deploy/BAOTA_DEPLOY.md#首页管理端或图标-403) |

## 线上入口与路径

| 项目 | 地址或路径 |
| --- | --- |
| 产品介绍 / 下载 | `https://twogether.dacongya.cn/` |
| 留言 | `/message.html?code=收件码`，收件码从桌面分享入口获取 |
| 管理端 | `/admin/` |
| API | `/api/v1`，版本检测 `/api/v1/content/update` |
| 服务器源码 | `/www/wwwroot/twogether.dacongya.cn` |
| 网站运行目录 | `/apps/say` |
| 资源与下载 | 项目内 `apps/say/downloads/` |
| 上传 ZIP / 备份 | `/www/backup/twogether` |

当前版本与部署状态查看 [交接说明](HANDOFF.md)。需要保留数据时使用日常更新；主动清空重装时使用完全重新部署，不混用命令。Mac 云端构建已合入桌面发布文档。
