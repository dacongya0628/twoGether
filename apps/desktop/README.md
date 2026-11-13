# 桌面端更新发布

更新清单固定为 `https://twogether.dacongya.cn/downloads/latest.json`，对应服务器站点根目录 `apps/say/downloads/latest.json`。首次启用更新器的安装包需要用户手动安装；之后才能从应用内更新。

日常发布可在管理端上传签名安装包、填写更新备注并发布，网页下载区随发布结果同步。以下为手动维护更新清单的步骤。

1. 妥善备份本机 `apps/desktop/.tauri-updater.key`。私钥不能提交、上传到网站或随安装包分发；丢失后旧客户端将无法验证新更新。
2. 发布新版本时同步修改 `apps/desktop/src-tauri/tauri.conf.json` 与 `apps/desktop/package.json` 的版本号，并使用同一私钥构建：

   ```powershell
   $env:TAURI_SIGNING_PRIVATE_KEY = (Resolve-Path apps/desktop/.tauri-updater.key).Path
   pnpm build:desktop
   ```

3. 将 `apps/desktop/src-tauri/target/release/bundle/nsis/` 下新版本的 `TwoGether_<版本>_x64-setup.exe` 上传到网站的 `apps/say/downloads/`。保留旧版安装包供旧链接使用。
4. 读取同目录对应的 `.exe.sig` **文件内容**，写入服务器上的 `apps/say/downloads/latest.json`（不是 `.sig` 的 URL）：

   ```json
   {
     "version": "0.1.3",
     "platforms": {
       "windows-x86_64": {
         "url": "https://twogether.dacongya.cn/downloads/TwoGether_0.1.3_x64-setup.exe",
         "signature": "此处填写该 exe.sig 文件的完整内容"
       }
     }
   }
   ```

5. 确认安装包和清单可通过 HTTPS 访问，再用上一版已安装的客户端测试更新；尚未发布 macOS 更新包时不要添加 `darwin-*` 项。

控制面板可选择“确认后安装”或“自动安装”，应用启动时检查一次，也可手动检查。自动安装会下载、显示安装进度并重启应用。

## 角色素材

以下原始素材保留供部署初始化和测试使用，不再作为桌面端内置动画打包；每个角色一个目录，目录内按动作分类：

- 男生：`src/assets/characters/male/idle/frame_0001.png`
- 男生挥手：`src/assets/characters/male/wave/frame_0001.png`
- 男生比心：`src/assets/characters/male/heart/frame_0001.png`
- 女生：`src/assets/characters/female/idle/frame_0001.png`
- 女生挥手：`src/assets/characters/female/wave/frame_0001.png`

后续角色与动作在管理端上传、发布。动作 ZIP 和预览图保存在服务端 `apps/say/downloads/content/`；桌面端同步后缓存到 IndexedDB，离线时使用上次完整缓存，无角色时显示空状态。新增或替换动作无需重新编译客户端。

默认播放帧率为 24 FPS；升级保留已保存的帧率，可在控制面板调整。程序自动读取角色所有动作的非透明边界，共用固定比例和脚底基线，标准显示高度为 274 像素；超宽素材等比缩小至 280 像素宽。替换不同分辨率或透明留白的 PNG 后在管理端重新上传并发布，无需修改尺寸代码。同一动作的序列帧应保持一致的画布和人物位置，保留原动画的自然移动。

## 提醒重复

喝水、休息、活动和每条自定义提醒分别保存间隔及重复日期；不选任何日期时暂停该条提醒。指定时间提醒可选择“仅一次”或“每周重复”，按本机时区、各自选定的日期和时间触发。旧版提醒保留原设置，缺少重复日期时默认每天。

在项目根目录先构建服务端，再运行提醒调度和动作接口回归测试：

```bash
pnpm --filter @twogether/server build
node --test tests/reminders.test.cjs tests/inbox-actions.test.cjs
```

## 今日统计

鼠标悬停人物时显示“今日陪伴时长”和“今日键盘敲击次数”。陪伴时长包含隐藏人物后的后台运行时间，不包含睡眠、锁屏和退出期间；两项统计按本地日期清零，重启后接续当天记录。

键盘统计默认关闭，可在悬停面板中开启。Windows 和 macOS 均按每次按下计一次，长按不累计，仅在本机保存统计数值，不记录输入内容。macOS 需允许“系统设置 → 隐私与安全性 → 输入监控”，授权后重启应用。提醒气泡和动作菜单显示期间优先展示原有内容，关闭后恢复悬停统计。
