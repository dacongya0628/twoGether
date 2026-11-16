# 桌面端打包与发布

本文统一说明 Windows、本机 Mac 和 GitHub Actions 构建。服务器按是否保留数据选择 [完全重新部署](BAOTA_DEPLOY.md#完全重新部署) 或 [日常更新](SERVER_UPDATE.md)。

## 版本与签名

版本以 `apps/desktop/package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 为准；2026-11-16 核对均为 `0.0.1`。根目录 `package.json` 与网页包版本不代表桌面版本。

原更新签名私钥放在 `apps/desktop/.tauri-updater.key`，或通过 `TAURI_SIGNING_PRIVATE_KEY` 安全配置。私钥不提交 Git、不上传服务器、不放进部署 ZIP。换电脑和构建另一平台都沿用原密钥；不要为重试重新生成。

有密码时先设置 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`，无密码无需设置。该值是签名私钥密码，不是管理端密码。

## 以 0.0.1 作为初始发布

本节适用于以当前源码 `0.0.1` 作为首次对外发布。桌面版本号、服务器是否首次安装、数据库是否为空是独立事项。已有用户安装 `0.0.1` 或更高版本时，同版本重新发布不会触发自动升级；给旧客户端更新应使用下方常规递增流程，并确保新版本高于已安装版本。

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

## 本机打包

Windows 需要 Node.js 22、pnpm 9.15.0、Rust、Visual Studio C++ Build Tools 与 WebView2。在项目根目录双击 `build-desktop.cmd`，或执行：

```powershell
pnpm release:desktop
```

工具安装锁定依赖、递增补丁版本、同步三处版本文件并编译签名。当前 `0.0.1` 默认递增至 `0.0.2`；初始发布保留当前版本、失败后重试或构建同版本另一平台时执行：

```powershell
pnpm release:desktop --current-version
```

失败前已写入的版本不会自动回退。只使用工具报告成功、文件齐全且内容非空的产物。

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

当前工作流使用 ad-hoc 应用签名，未配置 Apple Developer ID 与公证；项目更新签名只用于校验更新包。Mac 首次运行、键盘输入监控权限、角色显示和升级需要实机验证。

## 管理端发布

1. 在对应系统安装检查产物。
2. 打开 `https://twogether.dacongya.cn/admin/` 的“安装包与更新”。
3. 选择 Windows x64 或 macOS 通用版，填写工具输出的版本，上传对应文件，填写更新标题与备注。同一表单的“安装说明”选填，留空使用该平台默认步骤；特殊安装要求填写在这里。
4. 保存后点击“发布更新”；上传、替换安装包或修改备注 / 说明均先保存草稿，正式发布才对用户生效。

服务器校验签名。每个文件最大 512 MiB，Nginx 请求上限为 1040 MiB。安装说明按“版本 + 平台”保存，与更新备注分开；发布新版本保留旧版本记录。各平台独立发布，例如 Windows 发布 0.1.4 后，macOS 的 0.1.3 下载及说明继续保留。下载页可切换平台查看对应安装说明与更新内容。

需要替换同版本安装包时使用管理端替换入口，上传同次构建的包与签名，保存后再次发布。发布前用户继续下载原文件；发布后清理已被替换且不再引用的旧文件，其他历史版本继续保留。

2026-11-16 起的新桌面源码在更新地址附带平台参数，读取本平台版本及备注；旧桌面仍可调用原更新接口，但只收到最近发布版本中匹配的包。需要在 Windows / macOS 版本不一致时分别检查各自更新，请重新打包发布新版桌面端。服务端先应用 `20261116160000_release_instructions` 迁移，旧安装说明与已发布文案会被保留；迁移由现有服务器更新流程自动执行。

控制面板支持“确认后安装”或“自动安装”，启动时检查一次，也可手动检查。真实旧版升级、安装后重启及系统权限由对应系统实机验收；一键工具不执行功能测试。服务器和桌面同时变化时，先更新服务器，再发布桌面包。
