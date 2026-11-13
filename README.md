# TwoGether 双人桌面虚拟陪伴应用
## V1.0 开发实施文档

> 本文档用于指导开发人员或 AI 编程工具完成 TwoGether 第一版。项目不绑定 Codex、Cursor 或任何特定开发工具。  
> 核心原则：**服务端及基础设施 Docker 化；桌面客户端在宿主机原生运行；Windows 优先，架构兼容 macOS。**

### 本地检查（Docker Desktop）

项目根目录保留 `.env`。首次运行可执行以下命令，已有配置不会被覆盖：

```powershell
if (!(Test-Path .env)) { Copy-Item .env.example .env }
```

在 `.env` 中设置 `ADMIN_USERNAME`、`ADMIN_PASSWORD` 和 `ADMIN_JWT_SECRET`，再启动 Docker Desktop 并执行：

```powershell
pnpm docker:up
```

只检查网页和管理端，执行到这里即可。检查桌宠时，再打开一个项目终端执行：

```powershell
pnpm dev:desktop
```

首次启动桌宠前先执行 `pnpm install`，并安装 Rust、Visual Studio C++ Build Tools 和 WebView2。

网页：`http://127.0.0.1:5926/`；管理端：`http://127.0.0.1:5926/admin/`；健康检查：`http://127.0.0.1:9424/api/v1/health`。
开发环境初始管理员为 `admin` / `TwoGether-local-2026`；首次登录使用 `.env` 中的 `ADMIN_USERNAME`、`ADMIN_PASSWORD`（未配置时使用开发默认值）。登录后可在“账号设置”直接修改账号和密码，需验证当前密码，保存后重新登录。保存的账号优先于环境变量，保存在管理数据卷，重启和更新部署后继续生效。
桌面开发模式自动使用本地接口，正式构建继续使用 `.env.production` 中的线上地址。
开发版的业务接口、素材和版本检测均使用 `http://127.0.0.1:5926`；`pnpm dev:desktop` 自动加载 `tauri.dev.conf.json`。正式构建不加载该配置，使用线上 HTTPS 地址。版本接口按当前部署重写下载地址，本地不会使用清单中遗留的线上安装包地址。
本地检查完成后再按 `deploy/BAOTA_DEPLOY.md` 打包，ZIP 输出到项目同级的 `twoGether-releases` 文件夹。

### macOS 安装包

当前下载目录只有 Windows `.exe`，尚未生成 Mac 安装包。网页只提供一个 macOS 通用版 `.dmg`，适用于 Intel 和苹果 M 系列芯片；`.app.tar.gz` 和 `.sig` 仅供自动更新使用，不展示在公开下载页。
在已安装 Xcode 命令行工具、Rust、Node.js 和 pnpm 的 Mac 上，配置原有更新签名私钥环境变量 `TAURI_SIGNING_PRIVATE_KEY` 及其密码后构建：

```bash
pnpm install
rustup target add aarch64-apple-darwin x86_64-apple-darwin
pnpm --filter @twogether/desktop tauri build --target universal-apple-darwin --bundles app,dmg
```

产物位于 `apps/desktop/src-tauri/target/universal-apple-darwin/release/bundle/`。管理端选择“macOS 通用版”，一次上传 `.dmg`、同次构建的 `.app.tar.gz` 和更新包对应的 `.sig` 后发布；服务端自动为两种芯片写入更新清单。Mac 版本须在 Mac 上构建并实机验证后才能提供下载。

### 阶段一快速启动（Windows）

前置：Node.js 20+、pnpm、Rust、Visual Studio C++ Build Tools、WebView2。

```bash
pnpm install
pnpm dev:desktop
```

打包：

```bash
pnpm build:desktop
```

桌面端位于 `apps/desktop`。系统托盘可打开控制面板、显示/隐藏角色、退出。

控制面板已支持：**登录/注册 → 创建角色 → 生成/接受邀请码绑定**（需先 `pnpm docker:up` 启动后端）。

### 阶段二快速启动（Docker 服务端）

前置：Docker Desktop、Node.js 20+、pnpm。先复制环境变量：

```bash
copy .env.example .env
```

启动 MySQL + Redis + NestJS：

```bash
pnpm install
pnpm docker:up
```

健康检查：

```bash
curl http://127.0.0.1:3000/api/v1/health
```

常用命令：

```bash
pnpm docker:logs
pnpm docker:ps
pnpm docker:down
```

说明：`docker:down` 默认保留 MySQL named volume（`mysql_data`），数据不会因停止容器丢失。若要清空数据，需显式执行 `docker compose down -v`。

本地（非 Docker）开发服务端时，请把 `.env` 中 `DATABASE_URL` 主机改为 `127.0.0.1`，并先 `pnpm docker:up` 只起依赖或自行映射端口。

### 阶段三 API 验收示例（用户 / 角色 / 绑定）

服务启动后（`pnpm docker:up`），可用以下流程验证：

```bash
# 1) 注册用户 A
curl -s -X POST http://127.0.0.1:3000/api/v1/auth/register ^
  -H "Content-Type: application/json" ^
  -d "{\"username\":\"alice\",\"password\":\"secret12\",\"nickname\":\"Alice\"}"

# 2) 注册用户 B（同样方式，username=bob）
# 3) 用返回的 accessToken 创建角色
curl -s -X POST http://127.0.0.1:3000/api/v1/characters ^
  -H "Authorization: Bearer <ACCESS_TOKEN>" ^
  -H "Content-Type: application/json" ^
  -d "{\"appearance\":{\"gender\":\"female\",\"hairstyleId\":\"h1\",\"hairColorId\":\"c1\",\"outfitId\":\"o1\",\"resourceVersion\":\"v1\"}}"

# 4) A 生成邀请码
curl -s -X POST http://127.0.0.1:3000/api/v1/bindings/invitations ^
  -H "Authorization: Bearer <A_ACCESS_TOKEN>"

# 5) B 接受邀请码
curl -s -X POST http://127.0.0.1:3000/api/v1/bindings/accept ^
  -H "Authorization: Bearer <B_ACCESS_TOKEN>" ^
  -H "Content-Type: application/json" ^
  -d "{\"code\":\"<INVITE_CODE>\"}"

# 6) 双方查询搭档角色
curl -s http://127.0.0.1:3000/api/v1/characters/partner ^
  -H "Authorization: Bearer <ACCESS_TOKEN>"
```

主要接口：`/auth/*`、`/users/me`、`/characters/*`、`/bindings/*`。未绑定用户访问 `/characters/partner` 会返回 `NOT_BOUND`。

---

## 1. 项目概述

### 1.1 产品定位

TwoGether 是一款 Windows/macOS 双人桌面虚拟陪伴应用。两个人分别安装客户端、创建自己的虚拟角色并完成绑定后，双方桌面都会显示同一对角色。

- A 的电脑显示 A 和 B 两个角色。
- B 的电脑也显示 A 和 B 两个角色。
- 每个人只能直接控制自己的角色。
- 一方控制自己的角色做动作，另一方桌面同步播放该动作。
- 双方可以发送文字和图片，由角色通过动画呈现消息。
- 双方可以发起挥手、比心、拥抱、跳舞等互动邀请；接收方接受后，双方角色再执行互动。

产品重点不是做一个普通聊天软件，而是让两个人的虚拟角色共同出现在彼此的桌面上，形成持续、轻量、有趣的陪伴体验。

### 1.2 V1.0 核心目标

第一版必须实现一个完整、可验证的双人体验闭环：

1. 用户安装桌面客户端并创建角色。
2. 两个用户通过邀请码绑定。
3. 双方桌面都能显示两个角色。
4. 一方操作自己的角色，另一方能够实时看到动作。
5. 双方可以互发文字和图片。
6. 双方可以发起互动邀请，并由接收方确认。
7. 离线期间发送的消息不会丢失，重新上线后可以收到。

### 1.3 第一版明确不做

- 多人房间、多搭档关系。
- 用户社区、动态广场。
- 角色商城、付费装扮、交易系统。
- 复杂角色成长系统。
- AI 自动聊天。
- 语音和视频通话。
- 复杂 3D 角色。
- 高级 Live2D 模型。
- 复杂实时物理互动。

---

## 2. 已确定的技术方案

### 2.1 桌面客户端

| 项目 | 技术 |
|---|---|
| 桌面框架 | Tauri 2 |
| 前端框架 | Vue 3 |
| 语言 | TypeScript |
| 构建工具 | Vite |
| 状态管理 | Pinia |
| 桌面原生能力 | Tauri 2 + Rust |
| 本地配置 | Tauri Store 或 SQLite |
| 角色表现 | 2D 序列帧动画 |

### 2.2 服务端

| 项目 | 技术 |
|---|---|
| 运行环境 | Node.js |
| 服务端框架 | NestJS |
| 语言 | TypeScript |
| ORM | Prisma |
| 数据库 | MySQL |
| 实时通信 | NestJS WebSocket Gateway |
| 缓存/在线状态 | Redis（按实际需要启用） |
| 图片存储 | 对象存储；本地开发可使用 MinIO |

### 2.3 工程与环境管理

- 使用 pnpm 管理 JavaScript/TypeScript 依赖。
- 使用 pnpm workspace 管理 Monorepo。
- 使用 Docker Compose 管理后端、数据库和其他基础设施。
- 提供开发、测试、生产环境配置。
- 使用 `.env.example` 描述环境变量，不提交真实密钥。
- 使用锁文件固定依赖版本。
- 为 Windows 和 macOS 分别提供桌面端构建流程。

---

## 3. Docker 化边界与运行原则

### 3.1 必须运行在 Docker 中的服务

- NestJS 服务端。
- MySQL。
- Redis（如果启用）。
- 本地开发用 MinIO（如果采用）。
- 其他确有必要的基础设施服务。

前端开发依赖、服务端依赖和构建工具应提供容器化运行方案，避免依赖开发人员电脑上未记录的环境。

### 3.2 不放入 Docker 运行的程序

Tauri 桌面客户端在 Windows/macOS 宿主机原生运行。原因是它需要访问宿主机的：

- 原生桌面窗口。
- 透明窗口和窗口层级。
- 鼠标穿透与输入事件。
- 系统托盘。
- 开机启动。
- 本地文件选择器及系统通知。

桌面端可以通过 Docker 提供统一的依赖或辅助构建环境，但不能把运行中的桌面窗口当作普通 Linux 容器服务处理。

### 3.3 跨平台构建要求

- Windows 安装包必须在 Windows 对应的原生构建环境中构建。
- macOS 安装包必须在 macOS 对应的原生构建环境中构建。
- 不得假设一个 Linux Docker 容器能够直接构建所有平台的 Tauri 安装包。
- CI 可以分别使用 Windows Runner 和 macOS Runner。
- 必须记录 Rust、Tauri CLI、Node.js、pnpm 及系统构建依赖版本。

### 3.4 环境一致性目标

Docker 的目标是让服务端和基础设施的开发、测试、部署环境尽可能一致。它不能消除操作系统差异，因此桌面原生能力仍需分别测试。

必须固定并记录：

- Node.js 版本。
- pnpm 版本。
- NestJS 及相关依赖版本。
- Prisma CLI 和 Client 版本。
- MySQL 镜像版本。
- Redis 镜像版本（如启用）。
- Rust 工具链版本。
- Tauri 版本。
- Vue、Vite 及相关依赖版本。

生产镜像应固定明确版本或 digest，不使用不可控的 `latest` 标签。

---

## 4. 总体系统架构

```text
                    互联网 / 局域网
                           |
                 HTTPS / WebSocket
                           |
              +-----------------------+
              |       Docker          |
              |                       |
              |  +-----------------+  |
              |  | NestJS API      |  |
              |  | REST + WebSocket|  |
              |  +--------+--------+  |
              |           |           |
              |     +-----+-----+     |
              |     |           |     |
              |  +--v---+   +---v--+  |
              |  |MySQL |   |Redis |  |
              |  +------+   +------+  |
              |                       |
              |  +-----------------+  |
              |  | MinIO（开发可选）|  |
              |  +-----------------+  |
              +-----------------------+
                           |
              +------------+------------+
              |                         |
        Windows 宿主机             macOS 宿主机
        +-------------+             +-------------+
        | Tauri 客户端 |             | Tauri 客户端 |
        | Vue 3       |             | Vue 3       |
        | 角色渲染    |             | 角色渲染    |
        | 原生窗口    |             | 原生窗口    |
        +-------------+             +-------------+
```

### 4.1 服务端职责

- 用户身份认证。
- 用户资料管理。
- 角色资料管理。
- 邀请码与绑定关系管理。
- 角色动作权限校验。
- 角色事件分发。
- 消息存储、投递和已读状态。
- 互动邀请管理。
- WebSocket 连接和在线状态。
- 上传凭证签发与文件元数据校验。

### 4.2 桌面端职责

- 登录与身份管理。
- 创建和编辑自己的角色。
- 透明悬浮窗口。
- 角色渲染与动画播放。
- 本地角色拖动和位置映射。
- 控制面板。
- 消息发送和展示。
- 互动邀请处理。
- WebSocket 连接、重连和事件去重。
- 本地设置持久化。

### 4.3 核心权限原则

- 用户只能修改自己的角色资料和角色状态。
- 用户不能直接修改搭档角色。
- 远程互动必须经过邀请和接收方确认。
- 服务端不能信任客户端传来的 userId，应从已验证的 Token/会话中获取身份。
- 所有消息、互动和角色事件都必须校验有效绑定关系。

---

## 5. 产品功能需求

### 5.1 注册、登录与用户资料

第一版提供基础注册、登录、退出和会话恢复能力。

用户资料字段：

- 用户 ID。
- 用户名或登录标识。
- 密码哈希（如采用密码登录）。
- 昵称。
- 头像。
- 创建时间、更新时间。

要求：

- 密码不得明文存储。
- 访问令牌应有合理有效期。
- 刷新令牌应安全存储和轮换。
- 桌面端退出登录后清理本地敏感会话数据。
- 所有需要登录的 API 和 WebSocket 连接均须鉴权。

具体注册方式（邮箱、手机号或其他方式）可在实现前确定，不要为了第一版引入不必要的复杂认证体系。

### 5.2 角色创建与外观

首次登录后引导用户创建自己的角色。

第一版采用 2D Q 版卡通角色，支持基础组合：

- 性别表现：男、女。
- 发型。
- 发色。
- 服装。

角色外观通过资源 ID 和配置组合保存，不将图片二进制直接写入数据库。

角色配置示例：

```ts
interface CharacterAppearance {
  gender: 'male' | 'female'
  hairstyleId: string
  hairColorId: string
  outfitId: string
  resourceVersion: string
}
```

一个用户第一版只拥有一个主角色。角色外观数据保存到服务端，换电脑登录后能够恢复。

### 5.3 桌面悬浮角色

启动应用后显示透明悬浮窗口。

要求：

- 无边框。
- 背景透明。
- 默认置顶，可配置。
- 角色可拖动。
- 可调整角色大小。
- 可隐藏和重新显示。
- 可设置鼠标穿透。
- 可以记住位置和大小。
- 可以通过系统托盘打开控制面板。
- 可配置开机启动。
- 控制面板与角色悬浮窗口分离。

窗口交互建议：

- 鼠标穿透关闭：允许点击角色、打开动作菜单和拖动。
- 鼠标穿透开启：鼠标事件穿过角色窗口，不影响其他软件。
- 可通过托盘菜单或快捷键切换穿透状态。
- 不允许角色悬浮窗口长期拦截用户正常桌面操作。

### 5.4 双人绑定

第一版限定一对一绑定，一个用户最多拥有一个有效搭档。

流程：

1. A 生成邀请码。
2. A 将邀请码发送给 B。
3. B 输入邀请码。
4. 服务端校验邀请码状态、有效期和使用限制。
5. B 确认接受。
6. 服务端创建绑定关系。
7. 双方客户端收到绑定成功事件。
8. 双方获取对方角色资料并显示。

支持：

- 生成邀请码。
- 邀请码过期。
- 邀请码拒绝或取消。
- 接受邀请。
- 查看当前搭档。
- 主动解除绑定。

解除绑定后，双方不能再互相发送消息或发起互动。历史消息可按产品规则保留，但必须停止新的消息和事件推送。

### 5.5 双角色显示与归属

双方客户端显示同一对角色：

| 客户端 | 显示角色 | 可直接控制 |
|---|---|---|
| A 的电脑 | A、B | A |
| B 的电脑 | A、B | B |

每个角色应带有明确的 ownerUserId。客户端根据角色归属决定是否显示本地控制菜单，服务端仍须再次校验权限。

### 5.6 角色动作

第一版内置动作：

基础动作：

- `idle`：待机。
- `walk`：行走。
- `wave`：挥手。
- `sit`：坐下。
- `sleep`：睡觉。
- `read`：看书。
- `drink`：喝茶。

互动动作：

- `dance`：跳舞。
- `heart`：比心。
- `hug`：拥抱。
- `happy`：开心。
- `shy`：害羞。

每个动作需要定义：

- 唯一 actionId。
- 对应动画资源。
- 帧率。
- 持续时间。
- 是否循环。
- 是否允许打断。
- 优先级。
- 结束后的默认状态。

动画通过状态机管理，避免多个动作同时争抢同一个角色。

建议优先级：

1. 已接受的互动动作。
2. 用户主动触发的动作。
3. 日常行为动作。
4. 待机动作。

动作结束后回到合理状态，通常为 `idle`。

### 5.7 动作事件同步

禁止通过网络传输每一帧动画。

当 A 点击跳舞：

1. A 客户端发送动作请求。
2. 服务端鉴权并检查 A 是否拥有该角色。
3. 服务端创建动作事件及序号。
4. 服务端推送给绑定双方。
5. 双方客户端分别播放本地动画资源。

事件类型建议：

```ts
interface CharacterActionEvent {
  eventId: string
  actorUserId: string
  characterId: string
  actionId: string
  params?: Record<string, unknown>
  duration?: number
  sequence: number
  createdAt: number
}
```

客户端必须处理：

- 事件去重。
- 事件顺序。
- 网络延迟。
- 断线重连。
- 过期动作。
- 状态快照恢复。

不同电脑性能不一样，不要求逐帧完全同步；要求动作事件一致、播放结果合理。

### 5.8 角色位置同步

不能直接同步本机屏幕像素坐标。使用统一虚拟场景坐标，再映射到各自屏幕。

```ts
interface CharacterPosition {
  x: number
  y: number
  scale: number
}
```

要求：

- 定义统一虚拟场景宽高和坐标原点。
- 角色位置保存在虚拟场景坐标中。
- 各客户端按本地窗口尺寸、屏幕缩放和显示区域映射。
- 用户拖动自己的角色时发送位置更新事件。
- 只有角色主人可以修改该角色位置。
- 远端角色的位置通过服务端事件更新。
- 对异常坐标、极端缩放值进行范围校验。

第一版可采用固定虚拟场景和简单归一化坐标，避免引入复杂场景编辑器。

### 5.9 文字消息

用户可向搭档发送文字。

流程：

1. 客户端提交消息。
2. 服务端验证用户身份和绑定关系。
3. 服务端保存消息。
4. 接收方在线时通过 WebSocket 推送。
5. 接收方桌面角色播放消息送达表现。
6. 接收方可以在气泡或消息中心查看内容。

消息状态：

- `pending`：待投递。
- `delivered`：已送达客户端。
- `read`：已读。
- `failed`：发送失败。

第一版文字长度建议限制为 500 个字符。消息必须先持久化，再进行实时推送，不能仅依赖 WebSocket。

### 5.10 图片消息

图片上传采用对象存储，不将图片二进制写入 MySQL。

流程：

1. 客户端请求上传凭证。
2. 服务端校验用户身份和文件限制。
3. 客户端使用短时上传凭证上传对象存储。
4. 上传完成后客户端提交消息元数据。
5. 服务端校验文件归属及上传结果。
6. 服务端保存图片消息并推送给接收方。

要求：

- 限制图片格式和大小。
- 校验文件 MIME 类型，不只依赖扩展名。
- 上传凭证短时有效。
- 客户端不得持有对象存储长期密钥。
- 数据库保存 URL/对象 key、格式、大小等元数据。
- 生产环境对象存储权限与访问策略必须明确。

本地开发可使用 MinIO；生产环境可使用兼容 S3 的对象存储或其他云对象存储。

### 5.11 远程互动邀请

支持：

- 邀请跳舞。
- 邀请比心。
- 邀请拥抱。
- 邀请挥手。

流程：

1. A 选择互动动作。
2. A 向 B 发起邀请。
3. 服务端检查绑定关系和动作白名单。
4. B 收到邀请。
5. B 接受或拒绝。
6. B 接受后，服务端创建正式互动事件。
7. 双方客户端收到事件并播放互动动画。

要求：

- 未经接受，不得直接控制对方角色。
- 邀请默认 60 秒过期，可配置。
- 过期邀请不能再接受。
- 同一邀请不能被重复处理。
- 服务端必须校验邀请接收人。
- 双方断线时，互动状态仍以服务端记录为准。

### 5.12 离线消息

- 接收方离线时，消息仍然保存。
- 接收方重新登录后拉取未投递消息。
- 客户端确认收到后更新送达状态。
- 已读状态由客户端显式上报。
- 重连后先恢复绑定关系和角色快照，再处理未投递消息。
- 消息投递应具备幂等性，避免重连造成重复展示。

### 5.13 控制面板

第一版页面：

- 首页：自己的角色、搭档角色、在线状态。
- 角色设置：基础外观配置。
- 互动中心：动作列表、邀请操作。
- 消息中心：文字、图片、历史消息。
- 搭档管理：邀请码、绑定状态、解除绑定。
- 桌面设置：大小、位置、置顶、鼠标穿透。
- 通知设置：提示音、桌面提醒。
- 关于：版本信息。

---

## 6. 数据库设计

使用 MySQL + Prisma。下列为逻辑模型，实施时补齐 Prisma 关系、索引、唯一约束、枚举和迁移。

### 6.1 users 用户表

建议字段：

- `id`
- `username` 或登录标识
- `passwordHash`
- `nickname`
- `avatar`
- `createdAt`
- `updatedAt`

### 6.2 characters 角色表

建议字段：

- `id`
- `userId`（第一版唯一）
- `gender`
- `appearanceJson`
- `positionX`
- `positionY`
- `scale`
- `createdAt`
- `updatedAt`

角色当前动作不建议作为长期权威状态长期保存；短时动作通过事件管理，必要时保存可恢复的持久状态。

### 6.3 couple_bindings 绑定关系表

建议字段：

- `id`
- `userAId`
- `userBId`
- `status`
- `createdAt`
- `updatedAt`
- `endedAt`

需要防止同一用户同时存在多个有效绑定。应通过事务和数据库约束/锁策略保证并发绑定安全。

### 6.4 couple_invitations 邀请码表

建议字段：

- `id`
- `inviterUserId`
- `codeHash` 或安全存储后的邀请码
- `status`
- `expiresAt`
- `usedAt`
- `createdAt`

邀请码应有过期时间、使用状态和防暴力猜测机制。不要将无限期有效的邀请码当作永久凭证。

### 6.5 messages 消息表

建议字段：

- `id`
- `senderUserId`
- `receiverUserId`
- `bindingId`
- `type`
- `content`
- `mediaObjectKey`
- `mediaUrl`（如确有需要）
- `mediaMetadata`
- `status`
- `createdAt`
- `deliveredAt`
- `readAt`

消息列表按会话和时间建立索引，并使用游标分页或稳定的时间/ID 组合分页。

### 6.6 interaction_invitations 互动邀请表

建议字段：

- `id`
- `bindingId`
- `senderUserId`
- `receiverUserId`
- `actionId`
- `params`
- `status`
- `expiresAt`
- `createdAt`
- `handledAt`

状态：`pending`、`accepted`、`rejected`、`expired`。

### 6.7 character_events 角色事件表

建议字段：

- `id`
- `bindingId`
- `actorUserId`
- `characterId`
- `eventType`
- `payload`
- `sequence`
- `createdAt`

只保存需要追踪、恢复或审计的业务事件。不要把每帧动画写入数据库。对事件表设置合理保留策略，避免无限增长。

---

## 7. REST API 设计

统一前缀：

```text
/api/v1
```

### 7.1 认证与用户

```text
POST   /api/v1/auth/register
POST   /api/v1/auth/login
POST   /api/v1/auth/refresh
POST   /api/v1/auth/logout
GET    /api/v1/users/me
PATCH  /api/v1/users/me
```

### 7.2 角色

```text
POST   /api/v1/characters
GET    /api/v1/characters/me
PATCH  /api/v1/characters/me
GET    /api/v1/characters/partner
```

### 7.3 绑定

```text
POST   /api/v1/bindings/invitations
POST   /api/v1/bindings/accept
POST   /api/v1/bindings/reject
GET    /api/v1/bindings/current
DELETE /api/v1/bindings/current
```

### 7.4 消息

```text
POST   /api/v1/messages
GET    /api/v1/messages
POST   /api/v1/messages/read
GET    /api/v1/messages/unread-count
```

### 7.5 上传

```text
POST   /api/v1/uploads/presign
POST   /api/v1/uploads/complete
```

### 7.6 互动

```text
POST   /api/v1/interactions/invitations
POST   /api/v1/interactions/:id/accept
POST   /api/v1/interactions/:id/reject
GET    /api/v1/interactions/pending
```

### 7.7 API 通用要求

- 统一响应结构和错误码。
- DTO 参数校验。
- 登录态校验。
- 绑定关系校验。
- 资源归属校验。
- 写操作考虑事务和幂等。
- 列表接口分页。
- 时间统一按 UTC 存储，客户端本地化展示。
- 关键操作记录审计日志。
- Swagger 文档随代码维护。

---

## 8. WebSocket 事件协议

建议 WebSocket 命名空间或路径：`/ws`。具体实现方式由 NestJS Gateway 决定。

鉴权应使用安全的连接认证方式。避免把长期有效的敏感 Token 暴露在 URL 查询参数及代理日志中。

### 8.1 通用事件结构

```ts
interface SocketEvent<T = unknown> {
  eventId: string
  type: string
  timestamp: number
  data: T
}
```

### 8.2 客户端上行事件

```text
character.action
character.position.update
message.send
interaction.invite
interaction.accept
interaction.reject
client.heartbeat
```

### 8.3 服务端下行事件

```text
binding.created
binding.removed

partner.online
partner.offline

character.action
character.position.updated
character.state.snapshot

message.received
message.delivered
message.read

interaction.invited
interaction.accepted
interaction.rejected
interaction.expired
```

### 8.4 动作事件示例

客户端请求：

```json
{
  "type": "character.action",
  "data": {
    "characterId": "character_001",
    "actionId": "dance",
    "duration": 5000,
    "params": {}
  }
}
```

服务端必须自行确定当前用户身份，校验角色归属和绑定关系，生成 eventId、sequence 和服务端时间，再向双方推送。

服务端推送示例：

```json
{
  "eventId": "event_001",
  "type": "character.action",
  "timestamp": 1793600000000,
  "data": {
    "actorUserId": "user_A",
    "characterId": "character_001",
    "actionId": "dance",
    "duration": 5000,
    "sequence": 12
  }
}
```

示例仅用于说明协议结构。实现时应为所有事件定义完整 TypeScript 类型和参数校验规则。

### 8.5 在线状态和重连

- 服务端通过连接建立、断开和心跳维护在线状态。
- 同一账号可能有多个连接，不能一个连接断开就直接判定账号离线。
- 使用 Redis 时，在线连接信息应设置 TTL，并通过心跳续期。
- Redis 重启后在线状态允许短暂重建，不应影响数据库中的绑定和消息数据。
- 客户端采用指数退避或带抖动的重连策略。
- 重连成功后重新鉴权。
- 重连后拉取绑定信息、角色快照和离线消息。
- 使用 eventId 去重、sequence 检查事件缺失。

---

## 9. 桌面端实现要求

### 9.1 窗口职责拆分

至少区分：

1. **角色悬浮窗口**：透明、无边框，只负责角色显示和交互。
2. **控制面板窗口**：普通应用窗口，负责设置、消息、绑定等功能。

### 9.2 Tauri 能力封装

不要在 Vue 页面中散落大量 Tauri API 调用。建立桌面能力封装层，例如：

```text
apps/desktop/src/desktop/
  window.ts
  tray.ts
  startup.ts
  storage.ts
  events.ts
```

业务组件调用统一封装，平台差异集中处理。

### 9.3 必须验证的原生能力

- 透明窗口。
- 无边框窗口。
- 窗口置顶。
- 窗口拖动。
- 鼠标穿透开关。
- 窗口显示/隐藏。
- 系统托盘。
- 开机启动。
- 位置和尺寸记忆。
- 控制面板与悬浮窗口通信。

Windows 优先实现，但要在设计上隔离平台相关代码。macOS 必须单独验证窗口层级、权限、签名和安装包行为。

---

## 10. 角色资源与动画规范

### 10.1 第一版资源形式

采用 2D 序列帧动画。资源缺失时可以先用占位素材完成技术验证，但必须将占位资源与正式资源区分。

目录示例：

```text
assets/
  characters/
    base/
      idle/
      walk/
      wave/
      sit/
      sleep/
      read/
      drink/
      dance/
      heart/
      hug/
```

### 10.2 动画配置

```ts
interface AnimationConfig {
  actionId: string
  frames: string[]
  fps: number
  loop: boolean
  duration?: number
  anchorX?: number
  anchorY?: number
}
```

统一动画控制器：

```ts
interface CharacterAnimationController {
  play(actionId: string, options?: Record<string, unknown>): void
  stop(): void
  setIdle(): void
}
```

角色渲染、角色状态、网络事件和动画播放器必须分层，不要把动画逻辑写进消息页面或 WebSocket 回调中。

---

## 11. Monorepo 项目结构建议

```text
twogether/
├── apps/
│   ├── desktop/
│   │   ├── src/
│   │   │   ├── api/
│   │   │   ├── assets/
│   │   │   ├── components/
│   │   │   ├── composables/
│   │   │   ├── desktop/
│   │   │   ├── stores/
│   │   │   ├── services/
│   │   │   ├── router/
│   │   │   ├── views/
│   │   │   ├── character/
│   │   │   └── types/
│   │   └── src-tauri/
│   │
│   └── server/
│       ├── src/
│       │   ├── auth/
│       │   ├── users/
│       │   ├── characters/
│       │   ├── bindings/
│       │   ├── messages/
│       │   ├── interactions/
│       │   ├── uploads/
│       │   ├── websocket/
│       │   └── common/
│       └── prisma/
│
├── packages/
│   └── shared/
│       ├── types/
│       ├── events/
│       └── constants/
│
├── docker/
│   ├── server/
│   │   └── Dockerfile
│   ├── mysql/
│   ├── redis/
│   └── minio/
│
├── docker-compose.yml
├── docker-compose.dev.yml
├── docker-compose.prod.yml
├── .dockerignore
├── .env.example
├── pnpm-workspace.yaml
├── pnpm-lock.yaml
├── README.md
└── docs/
    ├── architecture.md
    ├── api.md
    ├── websocket-events.md
    └── deployment.md
```

可以根据实际工程调整，但必须保持桌面端、服务端、共享协议和基础设施配置边界清晰。

---

## 12. Docker 与环境配置交付要求

### 12.1 必须交付的文件

```text
docker-compose.yml
docker-compose.dev.yml
docker-compose.prod.yml
apps/server/Dockerfile
.dockerignore
.env.example
README.md
```

如使用 Redis、MinIO，应提供对应配置或官方镜像配置说明。

### 12.2 Compose 环境职责

- `docker-compose.yml`：公共服务定义和默认配置。
- `docker-compose.dev.yml`：开发环境覆盖配置，支持源码挂载、热更新、调试端口。
- `docker-compose.prod.yml`：生产环境覆盖配置，使用构建镜像、生产环境变量和持久化卷。

开发和生产尽量复用同一 Dockerfile，通过不同构建目标或启动命令区分。不要维护两套完全独立、长期漂移的运行环境。

### 12.3 数据持久化

- MySQL 使用 Docker named volume 或明确的持久化目录。
- MinIO 数据目录持久化。
- Redis 是否持久化根据其保存的数据类型决定；在线状态可通过 TTL 重建，不能把 Redis 当作唯一业务数据源。
- 容器重建和升级不能导致数据库及用户上传文件丢失。
- 生产环境必须提供备份和恢复说明。

### 12.4 网络与端口

- 服务端容器之间使用 Compose 内部网络通信。
- MySQL、Redis 不应无必要地暴露公网。
- 开发环境可按需映射端口到宿主机。
- 生产环境通过反向代理或网关暴露 HTTPS 和 WebSocket。
- WebSocket 反向代理必须正确支持 Upgrade/Connection。

### 12.5 环境变量

提供 `.env.example`，至少说明：

```dotenv
NODE_ENV=development
PORT=3000

DATABASE_URL=

REDIS_URL=

JWT_ACCESS_SECRET=
JWT_REFRESH_SECRET=

OBJECT_STORAGE_ENDPOINT=
OBJECT_STORAGE_BUCKET=
OBJECT_STORAGE_ACCESS_KEY=
OBJECT_STORAGE_SECRET_KEY=

DESKTOP_API_BASE_URL=
```

以上为变量名称示例，实际变量按实现调整。真实 `.env` 不得提交版本库。生产密钥不得写入镜像或桌面客户端。

### 12.6 开发命令文档

README 必须明确给出：

- 启动 Docker 基础服务。
- 启动后端开发服务。
- 启动桌面客户端。
- 执行 Prisma Generate。
- 执行数据库迁移。
- 查看容器日志。
- 停止服务。
- 清理开发容器（明确说明是否会删除数据）。
- 构建 Windows 安装包。
- 构建 macOS 安装包。
- 生产部署与备份恢复步骤。

新开发人员应能按照 README 从干净环境完成启动，不依赖某台开发电脑上未记录的全局工具或手工配置。

---

## 13. 开发阶段与验收标准

采用分阶段开发。每个阶段完成后必须构建、运行和验收，再进入下一阶段。

### 阶段一：Windows 单机桌面原型

目标：先验证桌面宠物体验，不开发账号和服务端业务。

开发内容：

- 初始化 Tauri 2 + Vue 3 + TypeScript。
- 创建透明悬浮窗口。
- 显示 2D 占位角色。
- 实现 idle、wave、dance 等基础动画。
- 实现拖动和大小调整。
- 实现置顶。
- 实现鼠标穿透开关。
- 实现控制面板窗口。
- 实现系统托盘。
- 实现本地位置记忆。

验收标准：

- Windows 可正常启动。
- 角色显示在真实桌面上。
- 窗口背景透明。
- 角色可拖动。
- 动作切换正常。
- 鼠标穿透开关有效。
- 重启后恢复位置。
- 控制面板和角色窗口互不干扰。

### 阶段二：Docker 基础设施与服务端骨架

开发内容：

- 建立 Monorepo。
- 建立 NestJS 服务端。
- 建立 Dockerfile 和 Compose 配置。
- 启动 MySQL。
- 按需启动 Redis。
- 配置 Prisma。
- 配置迁移和初始化脚本。
- 配置健康检查和日志。
- 建立共享类型包。

验收标准：

- 按 README 可以从干净环境启动基础服务。
- 服务端在 Docker 中正常运行。
- 数据库数据在容器重建后仍保留。
- Prisma Generate 和迁移流程可重复执行。
- 不需要在宿主机安装数据库。
- 环境变量和密钥管理清晰。

### 阶段三：用户、角色与双人绑定

开发内容：

- 注册登录。
- 用户资料。
- 角色创建和外观保存。
- 邀请码生成和接受。
- 绑定关系管理。
- 解除绑定。

验收标准：

- 两个用户可分别注册并创建角色。
- A 能邀请 B，B 能接受。
- 双方能查询对方角色。
- 一对一绑定约束有效。
- 未绑定用户不能读取搭档数据。

### 阶段四：WebSocket 与角色同步

开发内容：

- WebSocket 鉴权。
- 在线状态。
- 心跳和断线重连。
- 动作事件。
- 位置事件。
- 角色状态快照。
- 去重和序号处理。

验收标准：

- 双方桌面都显示 A、B 两个角色。
- A 操作 A，B 能看到。
- B 操作 B，A 能看到。
- 用户不能控制对方角色。
- 网络恢复后状态能够恢复。
- 重复事件不会造成重复播放。

### 阶段五：消息系统

开发内容：

- 文字消息。
- 图片上传和对象存储。
- 消息历史。
- 未读数量。
- 已送达和已读状态。
- 离线消息。

验收标准：

- 双方可以互发文字和图片。
- 在线时实时收到。
- 离线期间消息不丢失。
- 重新上线后能补拉消息。
- 消息权限和文件权限校验有效。

### 阶段六：远程互动

开发内容：

- 互动动作列表。
- 发起邀请。
- 接受和拒绝。
- 邀请超时。
- 双端互动动画同步。

验收标准：

- A 能邀请 B 拥抱。
- B 接受后双方播放对应动画。
- B 拒绝后不执行互动。
- 过期邀请无法接受。
- 未绑定用户不能发起互动。

### 阶段七：体验完善与 macOS 适配

开发内容：

- 外观自定义完善。
- 角色资源管理。
- 提示音和通知设置。
- 开机启动。
- 版本更新。
- 日志与异常处理。
- macOS 原生窗口能力验证。
- Windows/macOS 安装包构建。

验收标准：

- Windows 安装、升级、卸载流程可用。
- macOS 适配不影响 Windows 主流程。
- 网络异常有明确反馈。
- 角色动画资源加载失败时有降级表现。
- 应用运行稳定，资源占用合理。

---

## 14. 测试要求

### 14.1 服务端测试

至少覆盖：

- 用户注册登录。
- 角色归属校验。
- 一对一绑定并发场景。
- 邀请码过期和重复使用。
- 消息权限。
- 图片上传凭证权限。
- 互动邀请状态流转。
- WebSocket 鉴权。
- 断线重连与重复事件。
- 离线消息投递。

### 14.2 桌面端测试

至少覆盖：

- 透明窗口。
- 置顶。
- 拖动。
- 鼠标穿透。
- 多显示器和不同 DPI。
- 分辨率变化后的角色位置。
- 角色动画切换。
- 控制面板打开和关闭。
- 网络断开和恢复。
- 应用退出与重新启动。

### 14.3 双端联调测试

至少使用两套独立客户端账号验证：

- 双方绑定。
- 双方角色显示。
- 双向动作同步。
- 双向位置同步。
- 双向文字和图片消息。
- 离线消息补投。
- 互动邀请接受和拒绝。
- 解除绑定后的权限限制。

---

## 15. 安全、可靠性与维护要求

1. 密码使用安全哈希算法存储。
2. Token 不得写入普通日志。
3. 所有接口都要验证身份和资源权限。
4. 客户端传入的 userId 不作为身份依据。
5. 上传凭证短时有效，限制文件类型和大小。
6. 生产环境密钥通过安全环境变量或密钥管理机制注入。
7. 数据库不直接暴露公网。
8. 消息先持久化，再实时推送。
9. 关键写操作考虑事务和幂等。
10. WebSocket 事件需要 eventId 和顺序控制。
11. 记录关键业务日志，但避免记录密码、Token 等敏感数据。
12. 提供数据库备份与恢复说明。
13. 容器健康检查不能只检查进程存在，还应检查服务可用性。
14. 数据库迁移必须可追踪，禁止生产环境随意执行破坏性重置。
15. 对解绑、账号注销等操作制定数据保留规则。

---

## 16. 开发执行规则

本项目不指定必须使用哪一种 AI 编程工具或 IDE。开发人员可以使用 Codex、Cursor、VS Code 或其他工具，但必须遵循同一份工程规范。

执行规则：

1. 开始前先检查仓库和现有代码，不覆盖已有有效实现。
2. 先输出项目结构和实施计划，再开始修改。
3. 按阶段开发，不一次性生成全部功能。
4. 每个阶段结束后运行构建、类型检查和相关测试。
5. 修复错误后再进入下一阶段。
6. 不得猜测 Tauri 2 API；应依据当前安装版本的官方文档和实际编译结果实现。
7. 共享事件协议应集中定义，避免前后端各写一套不一致的类型。
8. Docker 配置必须随代码维护。
9. README 中的命令必须经过实际验证。
10. 不得把占位动画、假数据或未完成接口描述为已完成。
11. 每阶段交付时列出完成内容、修改文件、运行命令、测试结果和已知问题。
12. 未经确认，不擅自扩大当前阶段范围。

### 当前启动任务

**只执行阶段一：Windows 单机桌面原型。**

先完成透明悬浮窗口、角色显示、基础动画、拖动、鼠标穿透、控制面板和位置记忆。

同时建立项目的 Docker 化基础规划，但不要为了“所有东西都进 Docker”而将 Tauri 桌面窗口强行容器化。

阶段一验收通过后，再进入 Docker 基础设施与服务端骨架阶段。

---

## 17. 最终产品体验标准

用户打开电脑后，桌面上出现两个可爱的角色：一个代表自己，一个代表远方的那个人。

自己可以控制自己的角色喝茶、跳舞、挥手、睡觉；对方也能在自己的电脑上看到这些动作。

想念对方时，可以发送一条消息，让自己的小角色把消息送过去。对方接受拥抱邀请后，两个小角色可以在彼此的桌面上完成一次拥抱。

**V1.0 的核心成功标准不是功能数量，而是两个人确实能够在各自电脑桌面上，看到同一对角色共同生活和互动。**
