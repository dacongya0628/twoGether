# 数据库管理与旧数据迁移

服务端业务数据统一保存在 MySQL。图片、动画 ZIP 和安装包仍保存为文件，数据库保存对应路径、签名和校验值。桌面端的本机设置和缓存继续保存在用户电脑。

## 已有部署升级

按 [服务器日常更新](SERVER_UPDATE.md) 更新，保留原 `.env`、MySQL 数据卷、管理数据卷及下载目录，禁止使用清空数据的全新部署命令。

启动过程先执行 Prisma 表结构迁移，然后自动导入：

- 原管理数据卷 `state.json`：角色草稿、已发布角色及动作、发布历史、安装说明和开发者资料。
- 原管理数据卷 `account.json`：管理员用户名、密码哈希及盐，原密码继续有效。没有该文件时使用现有 `.env` 的初始管理员配置。
- 原下载目录 `latest.json`：当前桌面更新及下载信息，并补齐缺失的发布历史。
- 无旧管理数据时，使用内置角色清单初始化。

角色数据导入在一个数据库事务中完成。只有事务成功才标记初始化完成；导入失败会阻止服务启动并回滚该事务，修复原数据后可重试。管理员账号单独原子导入。原文件保留，不删除、不重写；后续启动以数据库为准，不再导入旧文件或覆盖数据库修改。

`deploy/update.sh` 在迁移前备份 MySQL、`.env` 和已有容器中的管理目录，最后输出备份位置。更新清单 `latest.json` 只是发布后的兼容导出文件，更新检测接口直接读取数据库。

历史网页留言和反馈此前没有服务端持久记录，无法追溯补回；升级后的新记录会写入数据库。留言仍只实时发送给在线客户端，不增加离线补发。

## Navicat 连接

生产 Compose 将 MySQL 绑定到服务器本机 `127.0.0.1:13306`，不开放公网数据库端口。端口被占用时，在项目 `.env` 添加 `MYSQL_LOCAL_PORT=其他空闲端口` 后重新运行更新脚本。

在 Navicat 新建 MySQL 连接：

| 设置 | 值 |
| --- | --- |
| 常规 / 主机 | `127.0.0.1` |
| 常规 / 端口 | `13306`，或自定义的 `MYSQL_LOCAL_PORT` |
| 常规 / 用户名 | `twogether` |
| 常规 / 密码 | 服务器项目 `.env` 的 `MYSQL_PASSWORD` |
| 数据库 | `twogether` |
| SSH | 启用 SSH 通道，填写自己的服务器地址、实际 SSH 端口和登录凭据 |

无需打开宝塔或云安全组的 13306 公网端口，也不要将数据库密码提供给其他人。`.env` 中的初始密码只用于创建新 MySQL 数据卷，已有数据库密码以实际数据库账号为准。

## 数据表

| 表 | 用途 |
| --- | --- |
| `AdminAccount` | 管理员账号，固定 `id=1`；密码采用带盐哈希，不能直接填写明文 |
| `SiteSettings` | 安装说明、开发者资料、内容版本及首次导入标记，固定 `id=1` |
| `ContentCharacter` | 角色；`stage=draft` 为草稿，`stage=published` 为已发布内容 |
| `ContentAction` | 动作配置、资源路径、校验值；通过 `stage` 和 `characterId` 关联角色 |
| `DesktopRelease` | 桌面安装包及发布历史 |
| `DesktopUpdate` | 当前更新版本及发布文案，固定 `id=1` |
| `DesktopUpdateArtifact` | 各平台更新包和安装包地址，`kind=update/installer` |
| `InboxEvent` | 网页留言与动作请求，以及服务端发送结果 |
| `Feedback` | 反馈正文、来源及邮件发送状态 |
| `DownloadCounter` / `Installation` | 下载和安装统计 |
| 其他原有表 | 用户、绑定关系等原有业务 |

`InboxEvent.status=dispatched` 表示服务端已写入在线连接，不等同于客户端确认展示；`offline` 表示发送时没有可用接收端。`Feedback.mailStatus=failed` 时反馈正文仍然保留。

接口每次读取数据库。通过 Navicat 编辑草稿后，在管理端发布，才能更新客户端资源并发送 SSE 通知；直接修改已发布表不会自动触发发布通知。不要修改 `SiteSettings.initialized`，否则下次启动会尝试重新导入旧数据。图片和安装包需与数据库一起备份。

## 本地验证

仅针对专用测试 MySQL 设置 `TEST_DATABASE_URL`。测试会创建并删除随机命名的 `twogether_test_*` 数据库，需要建库权限，不会使用生产 `.env`：

```powershell
$env:TEST_DATABASE_URL = 'mysql://测试账号:测试密码@127.0.0.1:测试端口/mysql'
pnpm --filter @twogether/server prisma:generate
pnpm --filter @twogether/server build
node --test tests/*.test.cjs
```
