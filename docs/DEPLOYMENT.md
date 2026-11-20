# 部署与发布导航

服务器由维护者自行部署，无需向 AI 提供 SSH 凭据。操作步骤只在下列正文维护，本页作为入口。

2026-11-19复核：当前最新迁移为 `20261119093000_desktop_user_admin_note`，新增单条管理员备注，管理网页另增加安装时间与删除用户 / 删除备注操作，详见 [用户管理员备注升级](../deploy/DATABASE.md#用户管理员备注升级)。按服务器日常更新应用全部待执行迁移并刷新管理网页即可，这批改动无需重打桌面包。此前分享语录、presence及审核结果迁移均须保留；字段分别见 [分享语录升级](../deploy/DATABASE.md#分享语录升级)、[用户在线与汇总升级](../deploy/DATABASE.md#用户在线与汇总升级)。本地角色导入及离线教程仍随桌面包交付，见[本地角色导入](LOCAL_CHARACTERS.md)。

2026-11-20本次更新：播放速度百分比与同画布动作坐标修复仅修改桌面，无新增接口或数据库迁移，无需重新部署服务器或上传原素材。当前桌面源码为1.0.1，根项目 / server / say / shared仍为1.0.0；已安装1.0.1的用户要自动升级，应按 [当前版本发布](../deploy/DESKTOP_RELEASE.md#当前版本发布)运行递增打包入口，生成1.0.2，再通过管理端发布。只有重打已确定版本或失败重试才用`--current-version`。主 / 次 / 补丁入口见 [本机打包](../deploy/DESKTOP_RELEASE.md#本机打包)，Mac构建前先[同步打包后的版本文件](../deploy/DESKTOP_RELEASE.md#打包后同步版本)。本轮未打包或部署，实际提交与验证见 [交接记录](HANDOFF.md)。

此前角色库 / 草稿排序需要同时更新服务器与管理网页，桌面角色管理、近期动作缓存及独立首次引导需要新版桌面包。若尚未部署这批改动，先完成服务器日常更新，再发布桌面；排序复用原字段，无新增迁移。后续只调整角色顺序时，在管理端保存并发布资源即可。

先按是否保留线上数据选择流程，站点目录是否为空不影响选择：

| 场景 | 使用流程 | 数据处理 |
| --- | --- | --- |
| 测试阶段反复重新打包、完全覆盖，或首次安装 | [完全重新部署](../deploy/BAOTA_DEPLOY.md#完全重新部署) | 清空当前项目数据库与旧管理卷，归档旧项目和下载文件，重新生成 `.env`；保留 `.well-known` 等宝塔文件 |
| 稳定后的日常更新 | [服务器日常更新](../deploy/SERVER_UPDATE.md) | 保留数据库、账号、角色、授权、下载文件与 `.env` |

两种流程都先本地生成同一类型服务器 ZIP 与校验文件，再上传到 `/www/backup/twogether`，各自的服务器命令可原样复用。当前桌面源码为1.0.1，按[当前版本发布步骤](../deploy/DESKTOP_RELEASE.md#当前版本发布)操作。桌面版本与是否清空服务器数据是独立事项。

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
