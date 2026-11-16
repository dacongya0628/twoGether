# 当前项目说明

核对日期：2026-11-16。打包角色目录见下文；当前任务状态见 [交接说明](HANDOFF.md)。

## 定位与实际边界

TwoGether 提供桌面人物陪伴、提醒、网页留言和角色资源管理。桌面端自行选择人物，通过 SSE 接收留言与资源发布通知，只同步选中人物的素材；下载介绍页与留言页分开。

仓库存在用户、角色、绑定等服务端接口，当前桌面界面未接入账号登录和关系绑定；完整双人互动、离线补送和已读回执尚未交付。当前公开留言只实时转发给在线桌面端；保存服务端记录不等于实现离线补发。

桌面端现在另有自动用户身份：首次联网分配随机用户码与昵称，无需注册或输入密码；控制面板「偏好设置 → 我的身份」可复制用户码、编辑昵称。公开用户码用于管理员查找，实际身份由保存在本机应用数据的独立随机凭据识别，服务端仅保存其 SHA256。身份按 API 环境隔离；清空应用数据或换电脑后生成新用户，需要重新授权。

## 技术与目录

| 路径 | 职责 |
| --- | --- |
| `apps/desktop/` | Tauri 2、Rust、Vue 3、TypeScript、Vite；人物窗口与控制面板 |
| `apps/server/src/` | NestJS API、管理端业务、SSE、反馈和统计 |
| `apps/server/prisma/` | Prisma 数据模型及版本化迁移 |
| `apps/say/index.html` | 产品介绍与下载页 |
| `apps/say/message.html` | 带收件码的公开留言页 |
| `apps/say/admin/` | 管理端静态网页、脚本与样式 |
| `packages/shared/` | 共享类型与协议 |
| `docker/`、`docker-compose*.yml` | 服务端镜像、MySQL 8.4、Redis 7.4、开发网页代理 |
| `deploy/` | 部署、打包脚本与专项操作文档 |
| `tests/` | Node 测试；数据库测试使用独立测试库 |
| `docs/` | 项目入口、交接说明和每日记录 |

桌面版本以 `apps/desktop/package.json`、`apps/desktop/src-tauri/tauri.conf.json` 和 `Cargo.toml` 为准，当前均为 **0.0.1**（本地测试基线）。根 `package.json` 的 `0.1.0` 和网页包的版本不代表桌面发布版本。依赖使用 `pnpm-lock.yaml`；pnpm 固定为 `9.15.0`，Docker 与 Mac CI 使用 Node.js 22。

## 数据保存

- 服务端业务数据由 MySQL 管理：管理员、站点资料、角色与动作草稿/发布数据、安装包记录、当前更新、留言事件、反馈及统计。
- 角色图片、动画 ZIP、二维码及安装包仍为文件，元数据在数据库；备份必须包含数据库与文件。
- 原 `state.json`、`account.json`、`latest.json` 用于旧数据首次迁移或兼容导出，不再是运行时业务数据源。迁移标记完成后不重复导入。
- 桌面设置、角色缓存、勿扰展示队列和本地留言保存在用户设备，不会因服务器业务入库而自动跨电脑同步。
- 桌面设置按字段保存，兼容原 `pet-settings.json` 中的整份设置；当天留言使用 IndexedDB 事务协调人物窗与面板的并发操作，首次读取自动导入原 `inbox-mail.json`，清空后不会重复导入。
- 下载介绍页按 Windows / macOS 分别显示下载与安装次数，累计数保留无法分类的历史记录。下载数是可用安装包的网页发起次数；安装数是桌面首次成功联网后按本机安装 ID 去重的记录，不代表安装器执行次数。旧桌面不报平台时仍计入累计数，新版再次上报可补齐安装平台而不重复计数。

完整表说明、旧数据导入与 Navicat 连接见 [数据库管理](../deploy/DATABASE.md)。

## 本地启动

以下为 Windows PowerShell，从项目根目录执行。前置：Node.js 22、pnpm 9.15.0、Docker Desktop；运行桌面还需要 Rust、Visual Studio C++ Build Tools 和 WebView2。

```powershell
pnpm install --frozen-lockfile
if (!(Test-Path .env)) { Copy-Item .env.example .env }
node deploy/prepare-content.cjs
```

自行配置 `.env` 中的管理员和密钥项，再启动 Docker Desktop 并执行：

```powershell
pnpm docker:up
pnpm --filter @twogether/shared build
pnpm dev:desktop
```

`prepare-content.cjs` 读取 `deploy/pack-characters/`，生成角色种子、下载 ZIP，并同步桌面素材镜像与管理端依赖。开发网页在 `http://127.0.0.1:5926/`，管理端在 `/admin/`，留言页在 `/message.html?code=收件码`；API 为 `http://127.0.0.1:5926/api/v1`。收件码从桌面分享入口获取，不提交真实私人分享链接。

`pnpm docker:ps` 查看服务，`pnpm docker:logs` 查看后端日志，`pnpm docker:down` 停止并保留数据卷。开发 Compose 映射宿主机 MySQL 3306、Redis 6379；生产部署使用独立的端口与代理配置，见部署导航。

## 构建与验证入口

```powershell
pnpm --filter @twogether/shared build
pnpm --filter @twogether/server prisma:generate
pnpm --filter @twogether/server build
pnpm --filter @twogether/desktop build
```

回归测试：配置专用测试 MySQL 的 `TEST_DATABASE_URL` 后运行 `node --test tests/*.test.cjs`。测试账号需要建库权限；测试会创建、删除随机 `twogether_test_*` 库。未配置连接时数据库测试会跳过，不能据此声称完整回归通过；操作见 [数据库测试说明](../deploy/DATABASE.md#本地验证)。

`tests/desktop-storage-browser.test.cjs` 使用真实浏览器验证双窗口留言并发与下载页的平台统计。显式设置 `TEST_BROWSER_MODULE` 为现有 Playwright 模块路径后执行；当前使用本机 Microsoft Edge 无头模式，没有配置时跳过，不增加项目运行依赖。

上述是代码对应的操作入口，不代表每次文档修改都已重新执行。具体运行结果记录在当天变更中。前端构建通过也不代表 Rust 编译、签名安装、升级及系统权限实机验收通过。

## 角色资源与桌面行为

- 打包角色素材放在 `deploy/pack-characters/nan|nv/<角色名>/<动作名>/*.png`：`nan` 男生、`nv` 女生；角色名与动作名即标识与显示名（如 `nan/xiaoming/huishou`）。角色名 / 动作名须小写字母开头，仅字母数字下划线短横线；每个角色必须有 `idle`。允许空目录打出空种子，角色可在管理端创建；增删目录即可控制种子；`prepare-content.cjs` 同步镜像到 `apps/desktop/src/assets/characters/`（生成物，不入库）。桌面运行时仍从服务器同步已发布资源。旧版本指纹迁移逻辑仍保留。
- 动作通过管理端上传 PNG 序列帧 ZIP：最多 512 帧，上传 ZIP 最大 256 MiB、有效帧累计最大 512 MiB，规范化后的动作包须不超过桌面下载上限 270 MiB；超限会在保存素材前拒绝上传。单帧最大 20 MiB、宽高各不超过 2048px，同动作尺寸一致，按文件名数字顺序播放。此前已发布的超限动作须压缩 PNG 或减少帧数后重新上传发布。
- 角色 / 动作标识使用小写字母、数字、下划线、短横线，首位为字母；每个启用角色必须有启用且循环的默认动作。上传保存后点击“发布资源”，未变化的内容不新增修订。动作素材与预览文件在 `apps/say/downloads/content/`，桌面缓存到 IndexedDB。
- 服务启动及管理内容成功保存后，自动清理素材目录内草稿与已发布内容均不再引用的哈希命名 ZIP / PNG。删除已发布角色、动作或替换素材时，旧文件保留至发布后；共用文件保留至最后一个引用移除。未发布过的独占素材删除后立即清理，历史无引用素材在启动时回收；不删除目录、其他命名文件、二维码或安装包。清理失败记录日志，下次保存或启动重试；不修改用户电脑上的离线缓存。
- 角色开放范围在管理端设为「公开」或「受限」，发布后生效；「用户管理」按用户码 / 昵称查找，独立保存角色授权或停用受限资源，无需再次发布。公开角色无需登录始终可见；受限角色的目录、PNG 预览、ZIP 下载及桌面留言连接都校验授权，管理员使用独立鉴权接口预览草稿。
- 授权角色下载后可离线运行；离线时无法即时撤销权限。桌面下次成功取得在线目录后移除不再授权的角色，后续下载失败也不能恢复被撤销角色。此机制不提供对已下载图片的加密或防拷贝。分享留言码会向该链接访问者展示在线伙伴及动作名称，不赋予素材下载权限。
- 上线该功能必须应用迁移 `20261116130000_desktop_users_access`、更新服务端与管理网页，并按 [宝塔配置](../deploy/BAOTA_DEPLOY.md) 将 `/downloads/content/` 从静态文件改为鉴权代理。旧桌面端仍可用公开角色，受限角色需要新版桌面端；新客户端也应在服务端与 Nginx 更新后发布。
- 首次使用打开控制面板，由用户选角，不自动选第一个；卡片展示默认动作首帧。发布后通过 SSE 通知桌面同步所选人物，重连补查，失败保留上次完整缓存，并按 1 秒起、最长 60 秒的退避间隔重试；关闭订阅时取消重试。
- 默认播放 24 FPS，保存的用户设置优先。Canvas 按全部动作的可见边界统一比例和脚底基线，标准显示高度 274px、最大宽度 280px；替换分辨率后需重新上传发布，无需手填尺寸。
- 单击人物随机播放当前角色的一个非默认动作，跳过无帧动作；随机动作只播放一遍后回到默认循环，没有其他动作时保持原样。拖动只移动人物；头顶不再展示动作按钮，指定动作仍从控制面板选择，双击 / 右键仍打开面板。
- 提醒支持间隔、指定时间、每周重复；不选日期时暂停该提醒。时间按本机时区，应用退出时不执行计时；勿扰暂存队列与当天留言列表分别保存。
- 悬停显示当天陪伴与键盘计数，跨日清零、重启接续；陪伴不含睡眠、锁屏和退出时间。键盘计数默认关闭，只记次数、不记录内容；macOS 输入监控授权后需重启。
- 开发者资料由管理端维护，介绍下载页、留言页及桌面“关于与联系”展示。安装说明在安装包表单内按版本和平台选填，留空采用平台默认步骤，点击“发布更新”后与更新备注分别展示；编辑草稿不会影响公开内容。Windows / macOS 独立保留当前下载，新版本保留历史记录。新增说明无需重新打包；桌面按平台读取更新需要包含平台参数的新客户端配置，详见[桌面发布](../deploy/DESKTOP_RELEASE.md)。

## 品牌 Logo 与应用图标

- 界面 Logo（控制面板、网页、管理端、留言页）：`apps/desktop/src/assets/logo/logo.png` 与 `apps/say/logo.png`（两处内容保持一致）。
- 桌面安装包 / 任务栏等图标：`apps/desktop/src-tauri/icons/`（含 `icon.ico`、`icon.icns`、各尺寸 PNG 等）。
- 更换 Logo：替换上述两份 `logo.png` 后，在 `apps/desktop` 执行 `pnpm exec tauri icon src/assets/logo/logo.png` 重生成 icons；安装包内图标需重新打包后才会更新。

软件打包和更新发布统一见 [桌面发布](../deploy/DESKTOP_RELEASE.md)；后续玩法与素材预算见 [产品规划](PRODUCT_EVOLUTION.md)。
