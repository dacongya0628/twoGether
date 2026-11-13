# 桌面端一键打包

本文件只讲桌面安装包。更新服务器、网页或管理端请看 [服务器更新流程](SERVER_UPDATE.md)。

当前已重置为 `0.0.1`，并更换为空密码的新签名密钥。第一次发布执行 `pnpm release:desktop --current-version`，保留 `0.0.1`；后续双击工具自动递增。清空旧服务器后首次部署，按 [全新部署流程](FRESH_DEPLOY.md) 操作。

## Windows：双击运行

在项目根目录双击 `build-desktop.cmd`，等待窗口显示“打包完成”。窗口最后会显示新版本号和输出文件夹，完成后按任意键关闭。

也可以在项目根目录打开终端执行同一个工具：

```powershell
pnpm release:desktop
```

工具自动完成：安装锁定的项目依赖、把本地版本末位加一（例如 `0.1.4 → 0.1.5`）、同步三处版本配置、构建共享包、编译并签名 Windows 安装包、将需要上传的两个文件复制到项目外的发布目录。不需要手动修改版本文件，也不需要自己去 Rust 编译目录找文件。

以 `0.1.5` 为例，输出位置是项目同级的：

```text
twoGether-releases/
  desktop/
    0.1.5/
      windows-x64/
        TwoGether_0.1.5_x64-setup.exe
        TwoGether_0.1.5_x64-setup.exe.sig
```

每次运行默认生成下一个补丁版本；版本以本地项目配置为准，不会查询线上版本。请从最新项目代码运行，避免在旧副本中打包。

## 发布到管理端

1. 先在自己的电脑安装检查本次 `.exe`。
2. 打开 `https://twogether.dacongya.cn/admin/`，进入“安装包与更新”。
3. 新增 Windows x64 更新，填写工具显示的新版本号，上传输出目录里的 `.exe` 和 `.exe.sig`。
4. 填写更新标题、更新备注，保存后点击“发布更新”。上传保存不等于发布。

之后网页下载和桌面更新接口使用新版本。只有桌面代码修改时，不需要生成服务器 ZIP，不需要登录宝塔执行服务器更新命令。

## 首次使用与失败重试

Windows 电脑需安装 Node.js、pnpm、Rust、Visual Studio C++ Build Tools 和 WebView2。工具需要网络下载依赖和编译资源。

原来的更新签名私钥必须保存在 `apps/desktop/.tauri-updater.key`，工具自动读取，私钥不会复制到输出目录。也支持已设置的 `TAURI_SIGNING_PRIVATE_KEY` 环境变量。

如果原私钥设置了密码，在终端执行下面两行；填写原密码，不是管理端登录密码。无密码则直接双击或使用上面的命令。

```powershell
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = '原私钥密码'
pnpm release:desktop
```

构建失败时窗口会保留错误信息，修复错误后可以沿用当前版本重试，避免再次递增：

```powershell
pnpm release:desktop --current-version
```

失败前已写入的版本不会自动回退。只有显示构建成功且输出目录中两个文件都齐全，才能上传该次产物。工具不自动安装、不自动上传、不自动发布，也不修改服务器更新清单。

## macOS 通用版

没有 Mac 电脑时，使用 [Mac 云端打包流程](MACOS_CLOUD_BUILD.md)：在 Windows 上同步代码、点击 GitHub Actions 构建，再下载产物上传管理端。以下本地构建步骤仅适用于已有 Mac 的情况。

Mac 包必须在安装了 Xcode 命令行工具、Rust、Node.js 和 pnpm 的 Mac 上构建，Windows 双击入口只生成 Windows 包。

将 Windows 打包后同步了版本号的源码更新到 Mac，并把原签名私钥放到 Mac 项目的 `apps/desktop/.tauri-updater.key`。在项目根目录执行：

```bash
pnpm release:desktop --current-version
```

`--current-version` 沿用 Windows 已确定的版本，避免 Mac 多加一次版本号。工具会自动安装 Intel 和苹果芯片的 Rust 目标，构建通用版，并复制以下三个文件到项目同级的 `twoGether-releases/desktop/版本/macos-universal/`：

- 对应版本的 `.dmg`：公开下载安装。
- `TwoGether.app.tar.gz`：自动更新包。
- `TwoGether.app.tar.gz.sig`：自动更新包的签名。

若原私钥有密码，运行前在 Mac 终端设置 `export TAURI_SIGNING_PRIVATE_KEY_PASSWORD='原私钥密码'`。

先在 Mac 安装检查，再到管理端选择“macOS 通用版”，填写相同版本号，上传这三个文件并保存、发布。同版本的 Windows 和 Mac 下载会合并；发布新的版本号会创建新清单，需要分别发布该版本的两个平台。

如果只在 Mac 开始一个新版本，首次执行 `pnpm release:desktop` 自动加一；之后同版本的 Windows 构建使用 `--current-version`。

## 两边代码都改了

先用工具生成桌面安装包并自行检查，然后按 [服务器更新流程](SERVER_UPDATE.md) 生成 ZIP、更新服务器，最后到线上管理端上传并发布桌面安装包。

一键工具不会运行功能测试；实际安装、旧版本更新以及 macOS 环境由你验证。
