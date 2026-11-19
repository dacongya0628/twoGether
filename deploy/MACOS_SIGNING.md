# Apple 正式签名与公证（可选）

**可选，当前未启用。** 从桌面发布正文独立保存，当前仍使用[免费发布流程](DESKTOP_RELEASE.md#当前采用的免费发布方案)。首次配置前重新核对官方要求，本文不是当前发布前置条件。

原教程核对日期：2026-11-16；2026-11-19仅整理位置及匹配仓库步骤名称，未重新核验外部文档或执行签名 / 公证。本节是待执行的配置步骤；仓库当前工作流仍是 `APPLE_SIGNING_IDENTITY: '-'`，本文没有启用正式签名，也没有申请证书或提交公证。**只添加 GitHub Secrets 不会改变现有工作流，必须完成下面的工作流调整。**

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

**新增：**在 `Build ad-hoc application and signed updater` 步骤前加入证书导入步骤，缩进与现有 `- name:` 对齐。保留当前测试包分支，证书导入与最终DMG公证仅在正式包运行（下方已加条件）：

```yaml
      - name: Import Developer ID certificate
        if: ${{ !inputs.test-build }}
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

**替换：**仅将现有 `Build ad-hoc application and signed updater` 的 `env:` 替换为下方内容，原来的 `id: build` 和 `run:` 保留。必须移除原先写死的 `APPLE_SIGNING_IDENTITY: '-'`：

```yaml
        env:
          TAURI_SIGNING_PRIVATE_KEY: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}
          TAURI_SIGNING_PRIVATE_KEY_PASSWORD: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD }}
          APPLE_SIGNING_IDENTITY: ${{ secrets.APPLE_SIGNING_IDENTITY }}
          APPLE_ID: ${{ secrets.APPLE_ID }}
          APPLE_PASSWORD: ${{ secrets.APPLE_PASSWORD }}
          APPLE_TEAM_ID: ${{ secrets.APPLE_TEAM_ID }}
          CI: 'true'
          TEST_BUILD: ${{ inputs.test-build }}
```

现有 `pnpm release:desktop --current-version` 会继承这些环境变量；Tauri执行应用签名、公证并将票据附加到 `.app`，再产生更新包。正式发布不要添加 `--no-sign` 或 `--skip-stapling`，也不要关闭加固运行时。GitHub托管runner在任务结束后销毁，导入的临时证书随之清理。

**新增：**在构建步骤之后、`Upload installer and updater files` 之前加入下方步骤。当前锁定Tauri CLI为2.12.4，其应用公证与DMG生成是分开的；这里再公证最终DMG并附加票据，同时检查应用。任何检查失败都不应继续发布：

```yaml
      - name: Notarize DMG and verify application
        if: ${{ !inputs.test-build }}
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

1. 源码版本先按[本机打包](DESKTOP_RELEASE.md#本机打包)确定；已有用户要收到自动升级时，新包需高于已安装版本。推送确定版本及上述工作流改动，再触发 `Build macOS Installer`；云端仍使用 `--current-version`，不会再次递增。
2. 在日志中确认实际使用Developer ID身份，公证状态为 `Accepted`，票据与Gatekeeper检查通过。构建成功但出现 `skipping app notarization` 不能作为正式公证成功；不要上传失败任务或旧任务的产物。
3. 下载本次成功任务的Artifact，使用同次 `.dmg`、`.app.tar.gz` 与 `.app.tar.gz.sig`；上传方式见[管理端发布](DESKTOP_RELEASE.md#管理端发布)。公证不要求清空数据库、重部署服务器或重建Windows包。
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
