# 桌面端打包与发布

本文统一说明 Windows、本机 Mac 和 GitHub Actions 构建。服务器按是否保留数据选择 [完全重新部署](BAOTA_DEPLOY.md#完全重新部署) 或 [日常更新](SERVER_UPDATE.md)。

## 当前采用的免费发布方案

2026-11-17 确定：Windows 继续发布 EXE；Mac 继续由现有 GitHub Actions 构建通用 DMG，在自己的管理端上传并发布。Mac 使用免费的 ad-hoc 临时应用签名，不申请 Apple 付费会员或执行公证；保留原 Tauri 自动更新私钥与 `.sig` 校验。无需增加 MSI、标签触发或 GitHub Release 自动发布。

首次 Mac 安装需要用户确认来源后手动放行；下载页在选中 Mac 包时展示指引，即使已有安装说明较旧或使用管理员自定义说明也可看到。本节是当前默认流程，下方「Apple 正式签名与公证」仅为以后需要时的可选方案，不是本次发布前置条件。

免费是指本方案不需要 Apple 会员 / 证书费用；GitHub Actions 构建时间与 Artifact 存储受仓库套餐和额度限制，构建前检查用量。

## 版本与签名

0.0.5公用 / 角色分享语录需要先按 [服务器更新](SERVER_UPDATE.md) 应用 `20261118150000_share_quotes` 并更新管理网页，再打包当前源码桌面版。本次独立语录管理入口需要更新服务器网页，分享图布局 / 标题 / 人物位置调整需要新桌面包，没有新增迁移。后续只调整语录内容，在管理端保存并发布即可，无需重编译桌面；语录优先级及离线边界见 [项目说明](../docs/PROJECT.md#陪伴统计在线信息与分享图)。

版本以 `apps/desktop/package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 为准，`Cargo.lock`同步；2026-11-18当前源码统一为 **1.0.0**，根项目 / server / say / shared包版本同次对齐。本轮未生成该版本安装包；已有旧版本产物不包含本次修改，线上发布与Mac构建状态本轮未独立核实。后续桌面打包只递增桌面版本。

原更新签名私钥放在 `apps/desktop/.tauri-updater.key`，或通过 `TAURI_SIGNING_PRIVATE_KEY` 安全配置。私钥不提交 Git、不上传服务器、不放进部署 ZIP。换电脑和构建另一平台都沿用原密钥；不要为重试重新生成。

有密码时先设置 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`，无密码无需设置。该值是签名私钥密码，不是管理端密码。

## 以 0.0.1 作为初始发布

本节保留以 `0.0.1` 作为首次对外发布的历史流程；当前1.0.0按上方版本说明与下方当前版本发布步骤处理。桌面版本号、服务器是否首次安装、数据库是否为空是独立事项。已有用户安装 `0.0.1` 或更高版本时，同版本重新发布不会触发自动升级；给旧客户端更新应确保新版本高于已安装版本。

1. 在本机项目根目录打开 PowerShell。先确认上述三处版本仍为 `0.0.1`，原签名私钥已就位；打包无需重建密钥或修改服务器数据库。当前本机环境有依赖时可直接下一步；新电脑先按 [项目说明](../docs/PROJECT.md) 配齐工具并执行 `pnpm install --frozen-lockfile`。
2. 以当前版本打包 Windows：

   ```powershell
   .\build-desktop.cmd --current-version
   ```

   等待工具报告成功。输出在项目同级 `twoGether-releases/desktop/0.0.1/windows-x64/`，其中 `TwoGether_0.0.1_x64-setup.exe` 和 `TwoGether_0.0.1_x64-setup.exe.sig` 必须来自同次构建。Windows 本地构建只产生 Windows 包；没有 Mac 时按下方 GitHub Actions 章节另行构建 macOS，不会由服务器 ZIP 自动生成。
3. 按 [服务器本地打包](SERVER_UPDATE.md#服务器本地打包) 生成服务器 ZIP 与 `.zip.sha256`。`-ServerOnly` 输出服务器源码 / 网页包，与上一步 Windows 安装包分开；两个流程都要执行。当前代码的正式构建接口是 `https://twogether.dacongya.cn/api/v1`，网页是 `https://twogether.dacongya.cn`。
4. 上传 ZIP 与同名校验文件到 `/www/backup/twogether`。测试阶段要清空旧数据、完全覆盖部署，或首次安装时，执行 [完全重新部署](BAOTA_DEPLOY.md#完全重新部署) 的命令块；站点目录可以已存在并含 `.well-known` 等文件。稳定后保留线上数据，改用 [服务器更新命令](SERVER_UPDATE.md#服务器更新命令)。两套命令都能从任意目录运行并原样复用，复制时须包含开头的 `bash <<'...'` 和最后顶格的结束标记，均由 `deploy/update.sh` 启动容器并执行迁移；仅桌面版本重新打包不要求清空服务器数据。
5. 在宝塔确认网站运行目录为 `/apps/say`，按 [Nginx 配置](BAOTA_DEPLOY.md#nginx) 检查 API、角色资源鉴权代理、上传大小与 HTTPS。特别是 `/downloads/content/` 必须使用 API 代理，不能沿用旧静态 alias；脚本不会自动修改宝塔站点配置。然后按该文档检查并重载 Nginx。
6. 按 [服务器验收](SERVER_UPDATE.md#手动确认结果) 确认健康接口返回 `status: ok`、`database: up`，打开管理端。完全重新部署后的新账号在服务器项目 `.env` 查看；日常更新继续使用现有账号，不将本地管理数据库复制到线上。登录后在“账号设置”修改账号 / 密码。
7. 在“角色与动作”核对服务器角色与动作并发布；只有默认动作的角色点击保持原样，测试随机互动需要至少一个额外动作。受限角色需在“用户管理”给对应桌面用户授权。
8. 在“安装包与更新”选择 Windows x64、版本 `0.0.1`，上传步骤2的 `.exe` 和 `.exe.sig`，填写更新标题 / 备注、按需填写安装说明，保存后点击“发布更新”。Mac 文件按下方云端构建章节取得后独立上传发布。最后安装新包，验证角色同步、单击随机动作、拖动、留言与提醒。

本流程不把本地 MySQL 的账号、用户、角色草稿与发布记录打进 ZIP；完全重新部署使用打包种子或在管理端创建角色，日常更新保留线上数据库。服务器重部署不会自动重置桌面版本；下一次正常桌面更新使用不带 `--current-version` 的 `build-desktop.cmd`，工具会递增版本；失败重试与同版本另一平台构建才继续使用 `--current-version`。

## 当前版本发布

2026-11-19角色管理调整：本轮桌面新增独立角色管理、下载 / 移除、近期互动帧复用与独立首次引导，需要重新构建并发布桌面包；先按[服务器日常更新](SERVER_UPDATE.md)部署配套角色库 / 排序接口及管理网页，无新增迁移。源码仍1.0.0，若线上已有1.0.0，使用默认`build-desktop.cmd`递增补丁版本后构建；不要用同版本替换期待自动更新。仅后续调整角色顺序时，在管理端保存并发布资源即可，不用重新编译。实机验收需覆盖旧用户升级保留身份 / 设置 / 授权、首次引导、离线选角及互动重播。

2026-11-19补充：本地提交`eac2dac`新增的用户安装时间 / 管理员备注 / 删除用户 / 删除备注仅涉及服务器和管理网页；按 [服务器更新](SERVER_UPDATE.md)应用`20261119093000_desktop_user_admin_note`及全部待执行迁移即可，无需仅为这些功能重打桌面包。下面保留1.0.0桌面功能的打包指引，不代表每次管理端更新都要重新发布桌面；本轮未核实线上现有版本或产物。

2026-11-18：源码统一为1.0.0，包含长期累计、公用 / 角色语录、四款2:3随机分享图、心跳与隐私设置，以及Windows键盘统计、安装包删除与磁盘回收、管理发布进度弹窗和首次昵称同步修复。先按 [日常更新](SERVER_UPDATE.md) 部署服务器，并自动应用 `20261118110000_desktop_user_presence`、`20261118150000_share_quotes` 及此前待执行迁移，刷新管理网页；本轮版本入口调整无新增迁移。执行下列命令打包已设定的1.0.0，沿用原更新密钥，不重置用户数据：

```powershell
.\build-desktop.cmd --current-version
```

本次修改需要新桌面安装包；产物在项目同级`twoGether-releases/desktop/1.0.0/windows-x64/`，上传同次生成的EXE和`.sig`，管理端版本填1.0.0。不要直接双击普通 / 主版本 / 次版本入口来打本次已设定的1.0.0，否则会继续递增版本。测试与原生待验收见 [交接说明](../docs/HANDOFF.md)。本轮未生成安装包或执行部署。

2026-11-17核对：源码已为0.0.4，本机`twoGether-releases/desktop/0.0.4/windows-x64/`已有`TwoGether_0.0.4_x64-setup.exe`与对应`.exe.sig`，文件修改时间为北京时间16:21。用户反馈已更新0.0.4；本轮未独立核实线上发布状态、签名有效性或Mac构建结果。下方0.0.3章节仅保留历史步骤，不再作为当前版本指引。

同版本重打或另一平台构建使用`build-desktop.cmd --current-version`；后续有新的桌面代码改动并需要推送更新时，按下方主 / 次 / 补丁入口选择。仅修改文档无需重新生成安装包，不要重复发布旧版本触发升级。Mac按下方GitHub Actions章节，以包含对应版本的已提交源码构建。

## 发布本次0.0.3

历史记录：本节描述此前0.0.3的发布步骤；当前请使用上方「当前版本发布」。

代码已将桌面版本固定为0.0.3，项目根目录执行以下命令保留该版本并构建正式Windows安装包：

```powershell
.\build-desktop.cmd --current-version
```

沿用现有更新签名私钥；输出到项目同级`twoGether-releases/desktop/0.0.3/windows-x64/`，将EXE和对应`.sig`在管理端「安装包与更新」上传，版本填0.0.3，填写备注后发布。Mac继续按下文GitHub Actions流程，使用当前版本构建通用DMG及更新归档 / 签名，再上传同一版本；本机Windows不能构建Mac包。

只测试本地时执行`.\build-desktop.cmd --test`，连接本地服务，产物在`twoGether-releases/desktop-test/0.0.3/`，不上传正式管理端。

0.0.3后续补入管理端待审核SSE、桌面资源与审核结果提示、本地角色导入及离线教程。先重新生成服务器ZIP并按[日常更新](SERVER_UPDATE.md)部署，应用审核结果迁移`20261117160000_application_result_read`及此前待执行迁移，刷新管理网页，再构建并发布桌面0.0.3。沿用现有SSE代理和签名密钥，无需新增Nginx规则；本轮新增桌面功能需要重打安装包。若已经正式发布0.0.3，需使用普通打包入口递增至高于用户已装版本，不能用同版本触发自动升级。

确认旧版能升级、身份 / 设置保留、默认动作优先、互动失败重试、申请与资源提醒、离线审核补收 / 已读，以及[本地角色教程](../docs/LOCAL_CHARACTERS.md)中的导入 / 预览 / 编辑 / 删除和清理缓存保留行为后再发布。首次服务器动作仍需完整下载ZIP，本轮没有压缩服务器素材；本地角色无需上传管理端。

## 独立本地测试包

在项目根目录执行，Windows可用现有入口：

```powershell
.\build-desktop.cmd --test
```

或在Windows / Mac执行 `pnpm release:desktop --test`。工具使用当前源码版本，不递增版本、不改版本文件、不读取更新签名私钥；输出在项目同级 `twoGether-releases/desktop-test/版本/windows-x64/` 或 `macos-universal/`。Windows得到独立EXE，Mac得到独立通用DMG；本机Windows不能构建Mac包，现有Mac云端工作流仍只构建正式包。

测试版名称为 `TwoGether Dev`，应用标识为 `com.twogether.desktop.dev`，可执行文件名与正式版区分；设置、用户身份、安装统计 ID、角色缓存、留言、勿扰队列与陪伴统计使用独立数据。开发启动 `pnpm dev:desktop` 也使用该配置，不自动导入之前未隔离的开发数据。

测试包连接 `http://127.0.0.1:5926/api/v1` 和本地网页；运行前先按 [本地启动](../docs/PROJECT.md#本地启动) 启动本地服务。测试用户及安装上报仅发送到本地服务。测试版不检查或安装正式自动更新，更新测试程序时重新执行带 `--test` 的命令并安装；不要把测试包上传到正式管理端。

正式发布继续使用下方常规命令，标识保留 `com.twogether.desktop`，默认连接线上接口并沿用原签名密钥与已有用户数据。测试 / 正式同时安装、卸载及开机自启的实际系统行为，仍须分别在Windows / macOS验收。

## 本机打包

Windows 需要 Node.js 22、pnpm 9.15.0、Rust、Visual Studio C++ Build Tools 与 WebView2。在项目根目录双击 `build-desktop.cmd`，或执行：

```powershell
pnpm release:desktop
```

工具安装锁定依赖、同步桌面版本文件并编译签名。Windows入口可双击；下表各示例均以当前1.0.0为起点，实际读取运行时版本：

| 入口 | 版本变化 | 等价命令 |
| --- | --- | --- |
| `build-desktop.cmd` | C加一：1.0.0 → 1.0.1 | `pnpm release:desktop` |
| `build-desktop-minor.cmd`（新增） | B加一、C清零：1.0.0 → 1.1.0 | `pnpm release:desktop --minor` |
| `build-desktop-major.cmd`（新增） | A加一、B / C清零：1.0.0 → 2.0.0 | `pnpm release:desktop --major` |

本次发布已设定的1.0.0、同版本重打、失败后重试或构建同版本另一平台时执行：

```powershell
pnpm release:desktop --current-version
```

失败前已写入的版本不会自动回退。只使用工具报告成功、文件齐全且内容非空的产物。

`--major`、`--minor`、`--current-version`与`--test`只能选择一种；冲突时停止，不修改版本或开始构建。新增CMD也接受`--help`查看帮助；重试应使用原`build-desktop.cmd --current-version`，不要再次双击递增入口。

输出在项目同级 `twoGether-releases/desktop/版本/`：

| 平台目录 | 需要发布的文件 |
| --- | --- |
| `windows-x64/` | `TwoGether_版本_x64-setup.exe` 与对应 `.exe.sig` |
| `macos-universal/` | 对应版本 `.dmg`、`TwoGether.app.tar.gz`、`TwoGether.app.tar.gz.sig` |

Mac 本机构建需要 Xcode 命令行工具、Rust、Node.js 与 pnpm；同步源码及原私钥后，执行同一命令。工具自动安装 Intel 和 Apple Silicon Rust 目标。Windows 已确定版本时，Mac 使用 `--current-version`，避免同一发布多加一次版本号。

## GitHub Actions 构建 Mac

没有 Mac 时，使用 `.github/workflows/build-macos.yml`。需把对应版本的已提交代码推送到 GitHub；先用 `git remote get-url --push --all origin` 核对实际推送目标，远程名称本身不代表推送范围。当前仓库的 `origin` 同时配置 Gitee 与 GitHub 推送地址，`github` 远程可单独推送 GitHub；更换电脑后以实际配置为准，分别确认两端是否成功，不在文档中保存含凭据的地址。

1. 在 GitHub 仓库 `Settings → Secrets and variables → Actions` 配置 `TAURI_SIGNING_PRIVATE_KEY`，值为与 Windows 相同的原签名私钥完整内容。有密码再配置 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。
2. 在 `Actions` 选择 `Build macOS Installer`，点击 `Run workflow`，选择已推送对应版本的分支。
3. 成功后下载 `TwoGether-macos-universal` Artifact 并解压，得到上表三个 Mac 文件。不要把外层 ZIP 当安装包上传。

工作流沿用源码版本，不自动递增、不自动发布网站。产物保留期为工作流中配置的 14 天；构建前检查自己的 Actions 用量。

当前工作流使用 ad-hoc 应用签名，未配置 Apple Developer ID 与公证；项目更新签名只用于校验更新包。构建后使用 `codesign --verify --deep --strict` 检查应用签名完整性，通过不代表已经公证或不再出现系统拦截。Mac 首次运行、键盘输入监控权限、角色显示和升级需要实机验证。

## Mac 免费版首次安装与验收

1. 从官网下载本次管理端已发布的 `.dmg`，打开后把 `TwoGether.app` 拖入「应用程序」，不要在 DMG 中直接运行。
2. 尝试打开一次。如果提示「无法检查是否包含恶意软件」或「无法验证开发者」，关闭提示，打开「系统设置 → 隐私与安全性」，找到 TwoGether 的拦截记录，点击「仍要打开」，按提示验证并再次打开。旧版 macOS 对应「系统偏好设置 → 安全性与隐私」。仅对已确认来源的安装包操作。
3. 如果系统明确提示包含恶意软件或应用已损坏，停止打开并联系开发者，不将该错误当作普通未公证提示。
4. 不要求用户关闭全局安全检查，也不将 `sudo xattr` 作为默认安装步骤。具体入口见 [Apple 官方说明](https://support.apple.com/zh-cn/102445)。
5. 发布前请真实 Mac 用户通过浏览器下载，验证首次放行、启动、角色同步、留言、权限及旧版自动更新至新版；CI 的签名校验不能代替这些验收。保留失败日志，失败包不发布。

更新本次下载页指引需要重新生成服务器 ZIP 并按保留数据的日常更新部署，无需数据库迁移或清空旧数据。仅展示这份指引无需重打桌面包；下次 Mac 构建要先推送本次工作流修改，再在 Actions 手动触发，使用同次生成的 DMG、更新压缩包和 `.sig`。已有版本需要自动升级时，继续按原流程递增桌面版本。

## Apple 正式签名与公证

**可选，当前不执行。** 保留本节供以后采用付费会员与正式签名时查阅；当前发布使用上面的免费流程。

核对日期：2026-11-16。本节是待执行的配置步骤；仓库当前工作流仍是 `APPLE_SIGNING_IDENTITY: '-'`，本文没有启用正式签名，也没有申请证书或提交公证。**只添加 GitHub Secrets 不会改变现有工作流，必须完成下面的工作流调整。**

不要求购买 Mac。本文采用 Apple 官方的钥匙串制证流程：首次借用可信 Mac 或使用受控的云 Mac 制作证书，后续在 Windows 上提交源码、触发 GitHub 的 macOS runner 即可。最终首次安装和升级仍需有人用真实 Mac 验收。没有开发者会员及证书时，继续使用现有临时签名只能由用户自行放行，不能通过更换更新密钥或文件后缀解决。

### 1. 准备开发者会员

1. 用自己的 Apple 账户加入 **Apple Developer Program**，开启双重认证，等待会员生效。Apple 公布的标准年费为99美元，地区实际金额以注册结算页面为准；普通免费开发者账户不能完成本流程的正式公证。个人开发者可按个人身份注册。
2. 登录 Apple Developer 的 Account，在会员信息中记下 **Team ID**。它不是应用标识 `com.twogether.desktop`。
3. 本项目通过网站分发 `.dmg`，需要的是 **Developer ID Application** 证书；不要选择用于 App Store 的 Apple Distribution，或用于 `.pkg` 的 Developer ID Installer。创建 Developer ID 证书需要账户持有人权限。

官方入口：[会员注册](https://developer.apple.com/help/account/membership/program-enrollment)、[Developer ID 证书](https://developer.apple.com/help/account/certificates/create-developer-id-certificates)。

### 2. 首次制作证书并导出

以下操作在同一台可信 Mac 上完成一次，证书有效且未撤销时后续打包继续复用。

1. 打开「钥匙串访问」，从菜单「钥匙串访问 → 证书助理 → 从证书颁发机构请求证书」创建 CSR：填写自己的邮箱和密钥名称，CA邮箱留空，选择「存储到磁盘」。
2. 在 Apple Developer 的 `Certificates, Identifiers & Profiles → Certificates → +`，选择 `Developer ID Application`，上传刚生成的 `.certSigningRequest` 文件，下载 `.cer`。
3. 在生成 CSR 的 Mac 上双击 `.cer`，导入 login 钥匙串。在「我的证书」中确认该证书展开后有对应私钥；只有 `.cer`、没有私钥，无法用于签名。
4. 选中包含私钥的完整证书身份，导出为桌面的 `TwoGether-DeveloperID.p12`，为导出文件设置一个强密码。不要只导出公钥证书。
5. 在 Mac 终端查询签名身份，复制完整的 `Developer ID Application: 姓名或组织 (TEAMID)` 内容，供下一节填写；不是前面的序号或证书哈希。

   ```bash
   security find-identity -v -p codesigning
   ```

6. 在 Mac 终端将证书编码为单行文本，供 GitHub Secret 使用：

   ```bash
   openssl base64 -A -in "$HOME/Desktop/TwoGether-DeveloperID.p12" -out "$HOME/Desktop/TwoGether-certificate-base64.txt"
   ```

`.p12`、其密码和base64文本均按秘密管理；base64只是编码，不是加密。通过安全渠道备份，不放进 Git、服务器、部署ZIP或聊天。借用设备上的私钥和副本在确认备份可用后由本人清理，保留仍需用于后续验收的应用即可。

官方步骤：[创建 CSR](https://developer.apple.com/help/account/certificates/create-a-certificate-signing-request/)、[证书与私钥导出](https://developer.apple.com/documentation/xcode/sharing-your-teams-signing-certificates)。

### 3. 配置 GitHub Secrets

1. 在 Apple 账户网页的「登录和安全 → App专用密码」生成一个供 TwoGether 公证使用的专用密码。此处需要双重认证；**不使用 Apple 账户登录密码**。修改账户主密码后专用密码会被撤销，届时重新生成并更新 Secret。
2. 在仓库 `Settings → Secrets and variables → Actions → New repository secret` 逐个配置：

| Secret名称 | 填写内容 |
| --- | --- |
| `APPLE_CERTIFICATE` | 上节base64文本文件的完整内容，不是文件路径或 `.cer` 内容 |
| `APPLE_CERTIFICATE_PASSWORD` | 导出 `.p12` 时设置的密码 |
| `APPLE_SIGNING_IDENTITY` | 上节查询到的完整 `Developer ID Application: ... (TEAMID)` |
| `APPLE_ID` | 对应开发者账户的登录邮箱 |
| `APPLE_PASSWORD` | 新生成的App专用密码 |
| `APPLE_TEAM_ID` | 该证书对应团队的Team ID |
| `KEYCHAIN_PASSWORD` | 自行生成的强随机密码，用于云端临时钥匙串，不是Mac登录密码 |
| `TAURI_SIGNING_PRIVATE_KEY` | 原有自动更新私钥，沿用现值 |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | 原自动更新私钥的密码；没有密码则无需新增 |

Apple证书签名用于系统核验，Apple公证用于取得检查票据，Tauri更新签名用于客户端校验更新包；三者不能互相替代。不把Secret值写入工作流，也不要为这次调整重建原Tauri密钥。

官方步骤：[生成App专用密码](https://support.apple.com/zh-cn/102654)、[Tauri签名与公证配置](https://v2.tauri.app/distribute/sign/macos/)。

### 4. 调整云端工作流

编辑 `.github/workflows/build-macos.yml`，完成下面三处后提交并推送到GitHub。本节片段仅供配置时使用，**当前仓库尚未应用**；继续使用GitHub托管的 `macos-latest`，不直接用于长期运行的自托管机器。

**新增：**在 `Build signed universal installer` 步骤前加入证书导入步骤，缩进与现有 `- name:` 对齐：

```yaml
      - name: Import Developer ID certificate
        shell: bash
        env:
          APPLE_CERTIFICATE: ${{ secrets.APPLE_CERTIFICATE }}
          APPLE_CERTIFICATE_PASSWORD: ${{ secrets.APPLE_CERTIFICATE_PASSWORD }}
          KEYCHAIN_PASSWORD: ${{ secrets.KEYCHAIN_PASSWORD }}
        run: |
          set -euo pipefail
          umask 077
          : "${APPLE_CERTIFICATE:?Missing APPLE_CERTIFICATE}"
          : "${APPLE_CERTIFICATE_PASSWORD:?Missing APPLE_CERTIFICATE_PASSWORD}"
          : "${KEYCHAIN_PASSWORD:?Missing KEYCHAIN_PASSWORD}"
          apple_p12="$RUNNER_TEMP/twogether-developer-id.p12"
          apple_keychain="$RUNNER_TEMP/twogether-signing.keychain-db"
          printf '%s' "$APPLE_CERTIFICATE" | base64 --decode > "$apple_p12"
          security create-keychain -p "$KEYCHAIN_PASSWORD" "$apple_keychain"
          security set-keychain-settings -lut 21600 "$apple_keychain"
          security unlock-keychain -p "$KEYCHAIN_PASSWORD" "$apple_keychain"
          security import "$apple_p12" -k "$apple_keychain" -P "$APPLE_CERTIFICATE_PASSWORD" -T /usr/bin/codesign
          security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$KEYCHAIN_PASSWORD" "$apple_keychain"
          security list-keychains -d user -s "$apple_keychain"
          security find-identity -v -p codesigning "$apple_keychain"
```

**替换：**仅将现有 `Build signed universal installer` 的 `env:` 替换为下方内容，原来的 `id: build` 和 `run:` 保留。必须移除原先写死的 `APPLE_SIGNING_IDENTITY: '-'`：

```yaml
        env:
          TAURI_SIGNING_PRIVATE_KEY: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}
          TAURI_SIGNING_PRIVATE_KEY_PASSWORD: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD }}
          APPLE_SIGNING_IDENTITY: ${{ secrets.APPLE_SIGNING_IDENTITY }}
          APPLE_ID: ${{ secrets.APPLE_ID }}
          APPLE_PASSWORD: ${{ secrets.APPLE_PASSWORD }}
          APPLE_TEAM_ID: ${{ secrets.APPLE_TEAM_ID }}
          CI: 'true'
```

现有 `pnpm release:desktop --current-version` 会继承这些环境变量；Tauri执行应用签名、公证并将票据附加到 `.app`，再产生更新包。正式发布不要添加 `--no-sign` 或 `--skip-stapling`，也不要关闭加固运行时。GitHub托管runner在任务结束后销毁，导入的临时证书随之清理。

**新增：**在构建步骤之后、`Upload installer and updater files` 之前加入下方步骤。当前锁定Tauri CLI为2.12.4，其应用公证与DMG生成是分开的；这里再公证最终DMG并附加票据，同时检查应用。任何检查失败都不应继续发布：

```yaml
      - name: Notarize DMG and verify application
        shell: bash
        env:
          APPLE_ID: ${{ secrets.APPLE_ID }}
          APPLE_PASSWORD: ${{ secrets.APPLE_PASSWORD }}
          APPLE_TEAM_ID: ${{ secrets.APPLE_TEAM_ID }}
          MAC_ARTIFACT_ROOT: ${{ steps.build.outputs.artifact-root }}
        run: |
          set -euo pipefail
          : "${APPLE_ID:?Missing APPLE_ID}"
          : "${APPLE_PASSWORD:?Missing APPLE_PASSWORD}"
          : "${APPLE_TEAM_ID:?Missing APPLE_TEAM_ID}"
          mac_dmgs=("$MAC_ARTIFACT_ROOT"/*/macos-universal/*.dmg)
          test "${#mac_dmgs[@]}" -eq 1
          test -f "${mac_dmgs[0]}"
          xcrun notarytool submit "${mac_dmgs[0]}" --apple-id "$APPLE_ID" --password "$APPLE_PASSWORD" --team-id "$APPLE_TEAM_ID" --wait
          xcrun stapler staple "${mac_dmgs[0]}"
          xcrun stapler validate "${mac_dmgs[0]}"
          codesign --verify --verbose=2 "${mac_dmgs[0]}"
          mac_app="$GITHUB_WORKSPACE/apps/desktop/src-tauri/target/universal-apple-darwin/release/bundle/macos/TwoGether.app"
          codesign --verify --deep --strict --verbose=2 "$mac_app"
          xcrun stapler validate "$mac_app"
          spctl --assess --type execute --verbose=4 "$mac_app"
```

最终DMG的票据写入发生在Artifact上传之前，不改动已生成的 `.app.tar.gz` 与 `.sig`。若之后重新签名应用或修改应用内容，必须重新生成更新压缩包与对应签名，不能混用旧 `.sig`。

依据：[GitHub临时钥匙串导入](https://docs.github.com/en/actions/how-tos/deploy/deploy-to-third-party-platforms/sign-xcode-applications)、[Tauri公证配置](https://v2.tauri.app/distribute/sign/macos/)、[当前CLI应用公证实现](https://github.com/tauri-apps/tauri/blob/tauri-cli-v2.12.4/crates/tauri-bundler/src/bundle/macos/app.rs)、[当前CLI的DMG生成实现](https://github.com/tauri-apps/tauri/blob/tauri-cli-v2.12.4/crates/tauri-bundler/src/bundle/macos/dmg/mod.rs)、[Apple公证与票据流程](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow)。

### 5. 构建、验收和发布

1. 源码版本先按本文「本机打包」确定；已有 `0.0.1` 用户要收到自动升级时，新包需高于旧版。推送确定版本及上述工作流改动，再触发 `Build macOS Installer`；云端仍使用 `--current-version`，不会再次递增。
2. 在日志中确认实际使用Developer ID身份，公证状态为 `Accepted`，票据与Gatekeeper检查通过。构建成功但出现 `skipping app notarization` 不能作为正式公证成功；不要上传失败任务或旧任务的产物。
3. 下载本次成功任务的Artifact，使用同次 `.dmg`、`.app.tar.gz` 与 `.app.tar.gz.sig`；上传方式继续见下方「管理端发布」。公证不要求清空数据库、重部署服务器或重建Windows包。
4. 请Mac使用者从浏览器重新下载本次DMG并安装，在未手动放行、未关闭系统安全检查的环境中验证首次打开。正常的「从互联网下载」确认框与「无法检查恶意软件」拦截是不同状态，不承诺所有系统策略都不再弹出提示。
5. 再验证旧版自动更新至新版、首次启动、人物显示、留言和键盘统计权限。CI签名和公证检查通过不代表这些功能已完成实机验收。

### 6. 出错时看哪里

| 现象 | 处理 |
| --- | --- |
| 没有Developer ID证书选项 | 确认付费会员已生效，并由账户持有人操作 |
| 找不到签名身份或只有 `.cer` | 回到生成CSR的Mac，确认私钥配对；重新导出完整 `.p12`，核对导出密码及Secret名称 |
| 公证认证失败401 / 403 | 核对账户邮箱、App专用密码、Team ID、会员及待接受协议；主密码变更后更新专用密码 |
| 公证为 `Invalid` / `Rejected` | 按日志中的submission ID获取Apple公证日志，修复列出的签名、证书或运行时问题后重打；不要通过跳过公证发布 |
| 长时间 `In Progress` 或任务超时 | 保存submission ID，检查Apple服务状态或联系Apple支持；未Accepted不得发布，不为超时重建签名密钥 |
| 用户仍见原拦截 | 确认管理端已发布本次Mac产物，实际下载的是新版；复查应用签名、票据和Gatekeeper结果，不要求用户关闭全局安全检查 |

在已安全配置同名环境变量的Mac终端或runner中可取日志；将 `SUBMISSION_ID` 替换为失败任务给出的ID，命令不填写真实密码：

```bash
xcrun notarytool log SUBMISSION_ID --apple-id "$APPLE_ID" --password "$APPLE_PASSWORD" --team-id "$APPLE_TEAM_ID"
```

官方排错：[公证工具及日志](https://developer.apple.com/documentation/technotes/tn3147-migrating-to-the-latest-notarization-tool)、[公证前置要求](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution/)。本节命令与YAML需在配置完成后于macOS实际执行；文档检查不代表证书已配置、公证已通过或安装包已发布。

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
