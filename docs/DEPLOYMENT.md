# 部署与发布导航

服务器由维护者自行部署，无需向 AI 提供 SSH 凭据。操作步骤只在下列正文维护，本页作为入口。

当前以 `0.0.1` 作为初始版本发布，请从 [初始发布操作清单](../deploy/DESKTOP_RELEASE.md#以-001-作为初始发布) 开始，包含桌面包、服务器 ZIP、宝塔配置、管理端上传与发布顺序。已有站点更新和空站点首次安装的命令分别链接到原操作正文。

| 任务 | 操作文档 |
| --- | --- |
| 新站点首次安装、宝塔与 Nginx | [BAOTA_DEPLOY.md](../deploy/BAOTA_DEPLOY.md) |
| 现有服务器更新、打 ZIP、验收、备份与恢复 | [SERVER_UPDATE.md](../deploy/SERVER_UPDATE.md) |
| Windows / Mac 本地打包、GitHub Actions、签名与管理端发布 | [DESKTOP_RELEASE.md](../deploy/DESKTOP_RELEASE.md) |
| 旧数据迁移、Navicat、表用途与数据库测试 | [DATABASE.md](../deploy/DATABASE.md) |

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

当前版本与部署状态查看 [交接说明](HANDOFF.md)。服务器升级保留原数据；首次安装不等于重置现有站点。旧的 `FRESH_DEPLOY.md` 版本重置流程已移除，Mac 云端构建已合入桌面发布文档。
