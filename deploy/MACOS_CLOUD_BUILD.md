# Windows 上发起 Mac 云端打包

你不需要自己拥有 Mac。项目新增 `.github/workflows/build-macos.yml`，由 GitHub Actions 的 macOS 构建机器生成通用安装包，你在 Windows 上下载后上传到管理端。

当前仓库在 Gitee，需要额外同步一份源码到你自己的 GitHub 仓库。保留现有 Gitee 仓库即可，不用迁移宝塔服务器。工作流仅手动触发，不会自动发布安装包到网站。

## 1. 首次创建 GitHub 仓库

登录 GitHub，没有账号则先注册。在自己的账号下创建空仓库，例如 `twoGether`；可选私有仓库，不要勾选初始化 README、许可证或 `.gitignore`。

云端构建是否有费用取决于仓库可见性、账号套餐和可用额度；启动前在 GitHub 的 Actions 用量与账单页面确认。不需要为本流程购买实体 Mac。

## 2. 同步当前代码

先将本次新增的工作流、文档，以及 Windows 打包后同步的版本文件正常提交到本地 Git。当前第一版为 `0.0.1`。GitHub 上的源码版本必须和你准备发布的 Windows 版本一致，云端不会自动递增版本。

在 Windows 项目根目录执行下面两条命令。第一条中的“你的GitHub用户名”和仓库名改成你自己的，只在首次添加远程仓库时执行：

```powershell
git remote add github https://github.com/你的GitHub用户名/twoGether.git
git push github HEAD:main
```

按照 Git 的提示登录 GitHub。现有 Gitee 的 `origin` 不变。后续更新已提交代码时，只需再次执行 `git push github HEAD:main`。

不要将 `.tauri-updater.key` 添加到 Git；项目已忽略该私钥。也不要上传服务器 `.env` 或管理数据。

## 3. 首次配置更新签名私钥

打开 GitHub 仓库，依次进入：

`Settings → Secrets and variables → Actions → New repository secret`

新增名为 `TAURI_SIGNING_PRIVATE_KEY` 的 Secret，值填入你本机项目 `apps/desktop/.tauri-updater.key` 文件的完整内容。

必须使用本次新生成、Windows 打包也使用的那一把密钥，不是 `.pub` 公钥，不是文件路径，也不是管理端登录密码。直接在本机文本编辑器查看并粘贴到 Secret，不要发送到聊天、Issue 或提交到源码。

本次新密钥密码为空，不需要新增密码 Secret；以后若改为带密码的密钥，另行设置 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。

## 4. 点击云端打包

1. 打开 GitHub 仓库的 `Actions`。
2. 选择左侧 `Build macOS Installer`。
3. 点击 `Run workflow`，选择已经同步好版本的 `main` 分支，再确认运行。
4. 等待任务完成；成功显示绿色，失败点击任务查看出错步骤。
5. 在本次运行详情页底部的 `Artifacts` 下载 `TwoGether-macos-universal`。

如果没有看到工作流，确认新增 YAML 已推送到仓库默认分支，且仓库允许使用 Actions。

## 5. 上传到你的管理端

在 Windows 上解压下载的构建产物 ZIP，里面包含：

- 对应版本的 `.dmg`：供 Mac 用户下载安装，兼容 Intel 和苹果芯片。
- `TwoGether.app.tar.gz`：桌面自动更新使用的包。
- `TwoGether.app.tar.gz.sig`：对应更新包的签名。

打开 `https://twogether.dacongya.cn/admin/` 的“安装包与更新”，选择“macOS 通用版”，填写源码中的版本号（当前是 `0.0.1`），上传以上三个文件，填写备注、保存并发布。不要把 Artifacts 下载的外层 ZIP 当作安装包上传。

## 苹果安全提示与验证

目前工作流使用临时应用签名（ad-hoc），同时对更新包使用项目自己的更新签名；没有配置 Apple Developer ID 证书和苹果公证。项目更新签名不等于苹果身份认证，Mac 用户首次打开时仍需在“系统设置 → 隐私与安全性”允许打开。

云端构建成功仅表示编译和打包完成；角色显示、全局键盘统计、权限和旧版本更新仍需由 Mac 用户实机验证。

后续使用顺序为：Windows 打包确定版本 → 提交并推送代码到 GitHub → 点击云端打包 → 下载三个文件 → 通过管理端发布同版本 Mac 包。
