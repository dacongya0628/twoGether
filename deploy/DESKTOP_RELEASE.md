# 桌面端打包与发布

本文维护Windows / Mac正式包、独立测试包及管理端发布的一套流程。服务器操作从[部署导航](../docs/DEPLOYMENT.md)选择[完全重新部署](BAOTA_DEPLOY.md#完全重新部署)或[日常更新](SERVER_UPDATE.md)。旧版本逐次发布步骤已移除，历史事实见[每日记录](../docs/changelog/)。

## 当前采用的免费发布方案

Windows发布EXE；Mac通过GitHub Actions构建通用DMG，在自己的管理端上传发布。Mac使用ad-hoc临时应用签名，当前未配置Apple Developer ID或公证；保留Tauri自动更新签名与.sig校验。无需增加MSI或GitHub Release发布流程。

Mac首次安装按[免费版安装指引](#mac-免费版首次安装与验收)确认来源后放行。正式签名与公证的可选教程见[MACOS_SIGNING.md](MACOS_SIGNING.md)，不作为当前发布前置条件。GitHub Actions构建及Artifact存储仍受仓库额度限制。

## 版本与签名

2026-12-07桌面package、Tauri、Cargo及Cargo.lock为**1.0.6**；根项目、server、say、shared仍为1.0.0。版本以`apps/desktop/package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`及Cargo.lock为准；打包工具只更新桌面版本。源码版本不能证明安装包已生成或线上已发布，交付状态见[交接记录](../docs/HANDOFF.md)。

原更新私钥放在`apps/desktop/.tauri-updater.key`，或安全配置`TAURI_SIGNING_PRIVATE_KEY`；有密码时设置`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。私钥和密码不提交Git、不上传服务器、不进入ZIP；换电脑或另一平台沿用同一密钥。它是更新签名密钥，与管理员密码、Apple签名证书不同。

## 当前版本发布

1.0.6在1.0.5窗口修复上接入留言回执、图片发送 / 自动悬浮、保存 / 主动设为壁纸及独立点赞，并调整留言详情样式。需要先更新服务器并应用两份迁移，再发布1.0.6桌面；旧1.0.5安装包不含这些功能。本次产物与验证记录见[交接记录](../docs/HANDOFF.md)，不要把打包成功当作线上或原生功能验收通过。

1. 新电脑先按[本地准备](../docs/PROJECT.md#本地启动)安装工具和锁定依赖，放回原签名私钥。已有环境可直接使用；不要为重试重建密钥。
2. 本地专用MySQL迁移已通过回归；按[服务器日常更新](SERVER_UPDATE.md)上传本次1.0.6 ZIP与SHA256并部署接口与留言网页，自动应用待执行迁移。保留已有数据；仅首次安装或明确清空数据时使用完全重新部署。
3. 本次Windows产物位于项目同级`twoGether-releases/desktop/1.0.6/windows-x64/`，包含EXE与对应`.exe.sig`。重试或重打当前1.0.6，在项目根目录PowerShell执行：

   ```powershell
   .\build-desktop.cmd --current-version
   ```

   下次修改代码需要发布新版本时，执行无参数的`.\build-desktop.cmd`，由1.0.6递增为1.0.7。先核对工作区，不把无关未完成草稿混入正式包；本次已生成的文件无需为部署重复打包。
4. 在Windows检查EXE：新版链接可发文字 / 图片，收到图片自动悬浮且不打断其他软件输入；连续收图复用窗口并保留位置，勿扰时不弹出，自动展示不回执。主动打开单条详情才回执，图片可拖动 / 缩放 / 关闭、手动重开和单独点赞；详情与悬浮窗口均可保存图片、主动设为壁纸，测试保存取消及失败重试，保存 / 设置不触发回执。关闭图片接收后网页不可上传，已缓存图片当天可离线重开 / 保存 / 设为壁纸；清空留言同步清理图片缓存，但已设置的壁纸文件保留。旧链接兼容无回执，断网错误可重试，并保留窗口适配回归。管理端“安装包与更新”选择Windows x64，版本填写构建后的**1.0.6**，同时上传EXE和同次`.exe.sig`，填写更新说明，保存后发布。可用备注：`新增留言已读回执与图片留言，支持图片自动悬浮、保存、设为壁纸和点赞反馈，优化留言弹窗。`
5. 按[打包后同步版本](#打包后同步版本)提交并推送Gitee / GitHub。需要Mac时，再按[GitHub Actions](#github-actions-构建-mac)从同一提交构建，正式包不要勾选`test-build`。Windows包与Mac包使用同一桌面版本，Mac不再递增；本机Windows不能生成Mac安装包。
6. 完成目标系统[实机验收](../docs/HANDOFF.md#验证结果与待验收)，再按[管理端发布](#管理端发布)发布对应平台文件。旧版用户检查更新并确认升级至新版本，核对身份、角色和设置保留；同版本替换不会触发自动更新。升级后重新分享新版链接，历史6位链接继续收件但没有回执。

最新播放速度、动作对齐、角色管理、近期互动缓存与独立引导需要新桌面包；仅服务器 / 管理网页变更无需单独重打桌面。后续只调整角色、动作、顺序或分享语录时，在管理端保存并发布资源即可，不需要重新编译。公开角色需有可用默认动作，受限角色仍需授权。

## 打包后同步版本

打包工具会更新桌面版本文件，但不会自动提交或推送。Windows成功打包后，在项目根目录核对并提交这些文件，确保Mac工作流读到与EXE一致的版本：

```powershell
git diff -- apps/desktop/package.json apps/desktop/src-tauri/tauri.conf.json apps/desktop/src-tauri/Cargo.toml apps/desktop/src-tauri/Cargo.lock
git add apps/desktop/package.json apps/desktop/src-tauri/tauri.conf.json apps/desktop/src-tauri/Cargo.toml apps/desktop/src-tauri/Cargo.lock
git commit -m "chore: prepare desktop release"
git push origin HEAD:master
```

当前`origin`配置为同时推送Gitee与GitHub，须确认两个地址均成功；失败的一端处理后单独重试。更换电脑后先核对实际远程配置。Mac工作流不会读取本机未提交的版本改动；若已提交且无新版本改动，不重复创建空提交。构建产物和更新私钥不加入Git。

## 独立本地测试包

在项目根目录执行，Windows可用现有入口：

```powershell
.\build-desktop.cmd --test
```

或在Windows / Mac执行 `pnpm release:desktop --test`。工具使用当前源码版本，不递增版本、不改版本文件、不读取更新签名私钥；输出在项目同级 `twoGether-releases/desktop-test/版本/windows-x64/` 或 `macos-universal/`。Windows得到独立EXE，Mac得到独立通用DMG；本机Windows不能构建Mac包，Mac云端工作流勾选`test-build`也可构建测试包，Artifact名为`TwoGether-macos-universal-test`。

测试版名称为 `TwoGether Dev`，应用标识为 `com.twogether.desktop.dev`，可执行文件名与正式版区分；设置、用户身份、安装统计 ID、角色缓存、留言、勿扰队列与陪伴统计使用独立数据。开发启动 `pnpm dev:desktop` 也使用该配置，不自动导入之前未隔离的开发数据。

测试包连接 `http://127.0.0.1:5926/api/v1` 和本地网页；运行前先按 [本地启动](../docs/PROJECT.md#本地启动) 启动本地服务。测试用户及安装上报仅发送到本地服务。测试版不检查或安装正式自动更新，更新测试程序时重新执行带 `--test` 的命令并安装；不要把测试包上传到正式管理端。

正式发布继续使用下方常规命令，标识保留 `com.twogether.desktop`，默认连接线上接口并沿用原签名密钥与已有用户数据。测试 / 正式同时安装、卸载及开机自启的实际系统行为，仍须分别在Windows / macOS验收。

## 本机打包

Windows 需要 Node.js 22、pnpm 9.15.0、Rust、Visual Studio C++ Build Tools 与 WebView2。在项目根目录双击 `build-desktop.cmd`，或执行：

```powershell
pnpm release:desktop
```

工具安装锁定依赖、同步桌面版本文件并编译签名。Windows入口可双击；下表以1.0.6为示例，实际读取运行时版本：

| 入口 | 版本变化 | 等价命令 |
| --- | --- | --- |
| `build-desktop.cmd` | C加一：1.0.6 → 1.0.7 | `pnpm release:desktop` |
| `build-desktop-minor.cmd` | B加一、C清零：1.0.6 → 1.1.0 | `pnpm release:desktop --minor` |
| `build-desktop-major.cmd` | A加一、B / C清零：1.0.6 → 2.0.0 | `pnpm release:desktop --major` |

打包已确定的1.0.6、同版本重打、失败后重试或构建同版本另一平台时执行：

```powershell
pnpm release:desktop --current-version
```

失败前已写入的版本不会自动回退。只使用工具报告成功、文件齐全且内容非空的产物。

`--major`、`--minor`、`--current-version`与`--test`只能选择一种；冲突时停止，不修改版本或开始构建。各CMD也接受`--help`查看帮助；重试应使用原`build-desktop.cmd --current-version`，不要再次双击递增入口。

输出在项目同级 `twoGether-releases/desktop/版本/`：

| 平台目录 | 需要发布的文件 |
| --- | --- |
| `windows-x64/` | `TwoGether_版本_x64-setup.exe` 与对应 `.exe.sig` |
| `macos-universal/` | 对应版本 `.dmg`、`TwoGether.app.tar.gz`、`TwoGether.app.tar.gz.sig` |

Mac 本机构建需要 Xcode 命令行工具、Rust、Node.js 与 pnpm；同步源码及原私钥后，执行同一命令。工具自动安装 Intel 和 Apple Silicon Rust 目标。Windows 已确定版本时，Mac 使用 `--current-version`，避免同一发布多加一次版本号。

## GitHub Actions 构建 Mac

没有 Mac 时，使用 `.github/workflows/build-macos.yml`。需把对应版本的已提交代码推送到 GitHub；先用 `git remote get-url --push --all origin` 核对实际推送目标，远程名称本身不代表推送范围。当前仓库的 `origin` 同时配置 Gitee 与 GitHub 推送地址，`github` 远程可单独推送 GitHub；更换电脑后以实际配置为准，分别确认两端是否成功，不在文档中保存含凭据的地址。

1. 在 GitHub 仓库 `Settings → Secrets and variables → Actions` 配置 `TAURI_SIGNING_PRIVATE_KEY`，值为与 Windows 相同的原签名私钥完整内容。有密码再配置 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。
2. 在 `Actions` 选择 `Build macOS Installer`，点击 `Run workflow`，选择已推送对应版本的分支。正式包不要勾选`test-build`；独立测试包才勾选，使用本地接口、不需要更新私钥。
3. 成功后下载 `TwoGether-macos-universal` Artifact 并解压，正式包得到[本机打包](#本机打包)所列三个Mac文件，测试包Artifact带`-test`后缀且只有DMG。不要把外层 ZIP 当安装包上传。

工作流沿用源码版本，不自动递增、不自动发布网站；测试包不读取更新签名。产物保留期为工作流中配置的 14 天；构建前检查自己的 Actions 用量。

当前工作流使用 ad-hoc 应用签名，未配置 Apple Developer ID 与公证；项目更新签名只用于校验更新包。构建后使用 `codesign --verify --deep --strict` 检查应用签名完整性，通过不代表已经公证或不再出现系统拦截。Mac 首次运行、键盘输入监控权限、角色显示和升级需要实机验证。

## Mac 免费版首次安装与验收

1. 从官网下载本次管理端已发布的 `.dmg`，打开后把 `TwoGether.app` 拖入「应用程序」，不要在 DMG 中直接运行。
2. 尝试打开一次。如果提示「无法检查是否包含恶意软件」或「无法验证开发者」，关闭提示，打开「系统设置 → 隐私与安全性」，找到 TwoGether 的拦截记录，点击「仍要打开」，按提示验证并再次打开。旧版 macOS 对应「系统偏好设置 → 安全性与隐私」。仅对已确认来源的安装包操作。
3. 如果系统明确提示包含恶意软件或应用已损坏，停止打开并联系开发者，不将该错误当作普通未公证提示。
4. 不要求用户关闭全局安全检查，也不将 `sudo xattr` 作为默认安装步骤。具体入口见 [Apple 官方说明](https://support.apple.com/zh-cn/102445)。
5. 发布前请真实 Mac 用户通过浏览器下载，验证首次放行、启动、角色同步、留言、权限及旧版自动更新至新版；CI 的签名校验不能代替这些验收。保留失败日志，失败包不发布。

下载页安装指引随服务器网页部署，修改指引不要求重打桌面包。Mac构建前先推送确定版本的源码，使用同次DMG、更新归档和签名；已有用户自动升级要求更高版本。

## Apple 正式签名与公证

此项为以后采用付费会员时的可选方案，当前未启用。完整步骤见[Apple正式签名与公证](MACOS_SIGNING.md)。

## 管理端发布

1. 在对应系统安装检查产物。
2. 打开 `https://twogether.dacongya.cn/admin/` 的“安装包与更新”。
3. 选择 Windows x64 或 macOS 通用版，填写工具输出的版本，上传对应文件，填写更新标题与备注。同一表单的“安装说明”选填，留空使用该平台默认步骤；特殊安装要求填写在这里。
4. 保存后点击“发布更新”；上传、替换安装包或修改备注 / 说明均先保存草稿，正式发布才对用户生效。

服务器校验签名。每个文件最大 512 MiB，Nginx 请求上限为 1040 MiB。安装说明按“版本 + 平台”保存，与更新备注分开；发布新版本保留旧版本记录。各平台独立发布，例如 Windows 发布 0.1.4 后，macOS 的 0.1.3 下载及说明继续保留。下载页可切换平台查看对应安装说明与更新内容。

需要替换同版本安装包时使用管理端替换入口，上传同次构建的包与签名，保存后再次发布。发布前用户继续下载原文件；发布后清理已被替换且不再引用的旧文件，其他历史版本继续保留。

所有发布记录均提供“删除”，包括草稿、曾发布和当前发布。删除当前记录会立即撤下该平台的下载与自动更新入口，不自动回退旧版本；其他平台保持原发布。删除同版本替换草稿时，如果该记录仍对应旧的公开文件，也会撤下原链接。数据库提交后清理不再被任何记录或公开清单引用的安装包 / 更新包、DMG和签名文件；共用文件保留，正在下载的用户应避开删除操作。需要恢复下载时，重新选择保留的历史记录发布或上传新包。此功能无需新增数据库迁移。

上传及发布期间管理端显示居中进度弹窗：传输阶段有百分比 / MB，服务器校验和保存阶段显示处理中；成功或失败后关闭，并显示对应的安装包、角色 / 动作、分享语录或开发者信息提示。

2026-11-16 起的新桌面源码在更新地址附带平台参数，读取本平台版本及备注；旧桌面仍可调用原更新接口，但只收到最近发布版本中匹配的包。需要在 Windows / macOS 版本不一致时分别检查各自更新，请重新打包发布新版桌面端。服务端先应用 `20261116160000_release_instructions` 迁移，旧安装说明与已发布文案会被保留；迁移由现有服务器更新流程自动执行。

控制面板支持“确认后安装”或“自动安装”，启动时检查一次，也可手动检查。真实旧版升级、安装后重启及系统权限由对应系统实机验收；一键工具不执行功能测试。服务器和桌面同时变化时，先更新服务器，再发布桌面包。
