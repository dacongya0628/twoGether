# 从 0.0.1 全新部署

本流程用于这一次彻底重新开始：清空当前项目的 Docker 数据库和管理数据，生成新的服务器账号与配置，发布使用新签名密钥的 `0.0.1`。旧客户端需要手动卸载并安装新版。

服务器由你自行部署，无需提供 SSH 地址或账号。先在本机生成下方安装包与服务器 ZIP，再自行上传并在宝塔终端执行部署命令。

仅首次重新部署执行清空命令。以后更新使用 [服务器日常更新流程](SERVER_UPDATE.md)，不要再次清空数据。

## 1. Windows 打包 0.0.1

已完成的配置（2026-11-13）：桌面版本为 `0.0.1`；新私钥位于 `apps/desktop/.tauri-updater.key`，密码为空；桌面和服务器公钥已同步。私钥不放到服务器，不随 ZIP 打包；请单独妥善保存，Mac 打包和 GitHub Actions 签名 Secret 也必须使用这一把新私钥。后续打包沿用该密钥，不要重新生成。

在本机项目根目录打开 PowerShell，执行：

```powershell
cd 'D:\A徐道聪个人空间\自己的项目\gitee\twoGether'
Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY -ErrorAction SilentlyContinue
Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD -ErrorAction SilentlyContinue
.\build-desktop.cmd --current-version
```

工具会安装项目依赖、编译和签名。电脑需已有 Node.js、pnpm、Rust、Visual Studio C++ Build Tools 和 WebView2。等待显示“打包完成”，本次不会递增版本，也不需要输入签名密码。

本次的两个上传文件：

```text
D:\A徐道聪个人空间\自己的项目\gitee\twoGether-releases\desktop\0.0.1\windows-x64\
  TwoGether_0.0.1_x64-setup.exe
  TwoGether_0.0.1_x64-setup.exe.sig
```

先自行安装检查；如果打包失败，修复后原样重新执行。原来的 `0.1.x` 安装包不能用于本次发布。

## 2. 生成服务器 ZIP

在本机项目根目录执行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File deploy/package-release.ps1 -ServerOnly
```

该命令准备初始角色资源并生成源码 ZIP，不编译桌面端。ZIP 和同名 `.zip.sha256` 输出到项目同级的 `twoGether-releases`，不在项目内部。

本次旧安装包和旧更新清单已移出项目；部署后网页先显示“暂未发布”，直到你在管理端上传并发布 `0.0.1`。原来的男生、女生测试素材仍用于初始化角色。

## 3. 上传宝塔

将本次 `TwoGether_0.0.1_baota_时间.zip` 和对应 `.zip.sha256` 一起上传到 `/www/backup/twogether`。不要改文件名，不要使用此前生成的 `0.1.x` 部署包。

宝塔与阿里云的网络、Docker、域名和 HTTPS 继续沿用现有配置。网站根目录为 `/www/wwwroot/twogether.dacongya.cn`，运行目录为 `/apps/say`；`/downloads/` 的 alias 应指向 `/www/wwwroot/twogether.dacongya.cn/apps/say/downloads/`。配置细节见 [宝塔部署文档](BAOTA_DEPLOY.md)。

## 4. 清空旧项目数据并启动

下方命令会删除此 Compose 项目的旧容器、数据库卷和管理数据卷，并移除旧 `.env`。本次你已清空网站目录，解压使用的是本次新生成的源码包。该步骤不恢复任何旧数据库、账号、留言或管理记录。

在宝塔终端任意目录粘贴整个代码块，只执行这一次：

```bash
(
set -e
cd /www/backup/twogether
archive="$(ls -1t TwoGether_0.0.1_baota_*.zip 2>/dev/null | head -n 1)"
test -n "$archive" || { echo '没有找到 0.0.1 部署 ZIP'; exit 1; }
printf '本次全新部署：%s\n' "$archive"
sha256sum -c "$archive.sha256"
mkdir -p /www/wwwroot/twogether.dacongya.cn
unzip -o "$archive" -d /www/wwwroot/twogether.dacongya.cn
cd /www/wwwroot/twogether.dacongya.cn
touch .env
docker compose -f docker-compose.yml -f docker-compose.prod.yml down --volumes --remove-orphans
rm -f -- .env
sed -i 's/\r$//' deploy/update.sh
bash deploy/update.sh
)
```

固定原项目路径保证继续使用原来的默认 Compose 项目名。若你此前自行设置过其他 Compose 项目名，需要使用原项目名清理旧数据，不要执行全局 Docker 清理命令。

若旧容器和数据卷已删除，但执行脚本时出现 `set: pipefail: invalid option name`，说明旧部署包中的脚本含 Windows 换行符。执行以下命令修复并继续，不要重复执行上面的清空步骤：

```bash
cd /www/wwwroot/twogether.dacongya.cn &&
sed -i 's/\r$//' deploy/update.sh &&
bash deploy/update.sh
```

看到 `Deployment complete` 且健康检查返回 `status: ok`、`database: up`，表示部署脚本已完成。脚本会重新生成服务器 `.env`，其中包括数据库密码和管理员初始密码。

## 5. 登录管理端，发布桌面安装包

在宝塔文件管理中打开 `/www/wwwroot/twogether.dacongya.cn/.env`，查看 `ADMIN_USERNAME` 和 `ADMIN_PASSWORD`，不要将文件内容发给别人。

1. 打开 `https://twogether.dacongya.cn/admin/`，使用新生成的账号密码登录。
2. 在“账号设置”修改为你自己的账号密码。
3. 在“安装包与更新”选择 Windows x64，版本填写 `0.0.1`。
4. 上传第 1 步生成的 EXE 和对应 SIG，填写更新标题和备注。
5. 保存后点击“发布更新”。

之后网页展示 `0.0.1` 下载。桌面端与网页都使用正式接口 `https://twogether.dacongya.cn/api/v1`。

## 6. macOS 和后续更新

没有 Mac 电脑时，按 [Mac 云端打包流程](MACOS_CLOUD_BUILD.md) 在 GitHub Actions 构建，下载三个文件后在现有管理端发布，不需要自己准备 Mac。以下命令仅用于已有 Mac 的本地构建方式。

需要 Mac 包时，在 Mac 上同步当前 `0.0.1` 源码和新的私钥，执行 `pnpm release:desktop --current-version`。将同次输出的 DMG、`TwoGether.app.tar.gz` 和对应 SIG，以相同的 `0.0.1` 版本上传管理端“macOS 通用版”，保存并发布。Mac 编译环境见 [桌面打包文档](DESKTOP_RELEASE.md)。

后续新版本双击 `build-desktop.cmd`，版本按 `0.0.2`、`0.0.3` 递增，继续使用本次生成的密钥。只改桌面端时通过管理端发布安装包；改了服务器时重新生成 ZIP，按 [服务器日常更新流程](SERVER_UPDATE.md) 更新，保留数据。
