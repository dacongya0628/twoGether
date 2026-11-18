const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { parseArgs } = require("node:util");

const root = path.resolve(__dirname, "..");

/** Run fixed build commands from the project root and stop on failure. */
function run(command, args, env = process.env) {
  const result = spawnSync(command, args, { cwd: root, env, stdio: "inherit", shell: process.platform === "win32" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} 执行失败（${result.status ?? result.signal}），请查看上方输出。`);
}

/** Preserve each JSON file's indentation and newline style when updating its version. */
function versionJson(source, version) {
  const value = JSON.parse(source.replace(/^\uFEFF/, ""));
  value.version = version;
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  const indent = source.match(/\n([ \t]+)"/)?.[1] ?? "  ";
  return (source.startsWith("\uFEFF") ? "\uFEFF" : "") + (JSON.stringify(value, null, indent) + "\n").replace(/\n/g, newline);
}

/** Build signed desktop artifacts and collect only the files accepted by the administrator. */
function main() {
  const { values } = parseArgs({ options: { major: { type: "boolean" }, minor: { type: "boolean" }, "current-version": { type: "boolean" }, test: { type: "boolean" }, help: { type: "boolean" } } });
  if (values.help) {
    console.log("pnpm release:desktop                   递增补丁版本 C 并打包。");
    console.log("pnpm release:desktop --major           递增主版本 A，B / C 清零并打包。");
    console.log("pnpm release:desktop --minor           递增次版本 B，C 清零并打包。");
    console.log("pnpm release:desktop --current-version 沿用当前版本，适用于重试或另一个平台。");
    console.log("pnpm release:desktop --test            独立本地测试包，不递增版本、不需要更新签名。");
    return;
  }
  if ([values.major, values.minor, values["current-version"], values.test].filter(Boolean).length > 1) {
    throw new Error("--major、--minor、--current-version 和 --test 不能同时使用，请选择一种打包方式。");
  }
  const mac = process.platform === "darwin";
  if (!mac && (process.platform !== "win32" || process.arch !== "x64")) throw new Error("请在 Windows x64 或 macOS 上运行桌面打包工具。");

  const configPath = path.join(root, "apps/desktop/src-tauri/tauri.conf.json");
  const packagePath = path.join(root, "apps/desktop/package.json");
  const cargoPath = path.join(root, "apps/desktop/src-tauri/Cargo.toml");
  const configSource = fs.readFileSync(configPath, "utf8");
  const packageSource = fs.readFileSync(packagePath, "utf8");
  const cargoSource = fs.readFileSync(cargoPath, "utf8");
  const current = JSON.parse(configSource.replace(/^\uFEFF/, "")).version;
  const parts = /^(\d+)\.(\d+)\.(\d+)$/.exec(current);
  if (!parts) throw new Error("桌面版本号必须为三段数字，例如 0.1.4。");
  const version = values.test || values["current-version"] ? current
    : values.major ? `${Number(parts[1]) + 1}.0.0`
    : values.minor ? `${parts[1]}.${Number(parts[2]) + 1}.0`
    : `${parts[1]}.${parts[2]}.${Number(parts[3]) + 1}`;
  const productName = values.test ? "TwoGether Dev" : "TwoGether";
  const cargoSections = cargoSource.split(/(?=^\[)/m);
  const packageIndex = cargoSections.findIndex((section) => section.startsWith("[package]"));
  if (packageIndex < 0 || !/^version\s*=\s*"[^"]+"/m.test(cargoSections[packageIndex])) throw new Error("Cargo.toml 缺少 [package] 下的 version。");
  cargoSections[packageIndex] = cargoSections[packageIndex].replace(/^version\s*=\s*"[^"]+"/m, `version = "${version}"`);

  const env = { ...process.env };
  env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ??= "";
  if (!values.test && !env.TAURI_SIGNING_PRIVATE_KEY) {
    const key = path.join(root, "apps/desktop/.tauri-updater.key");
    if (!fs.existsSync(key)) throw new Error("缺少 apps/desktop/.tauri-updater.key，请先放回原来的更新签名私钥。");
    env.TAURI_SIGNING_PRIVATE_KEY = key;
  }
  console.log(`桌面打包：${current} → ${version}（${values.test ? "本地测试版 · " : ""}${mac ? "macOS 通用版" : "Windows x64"}）`);
  run("pnpm", ["install", "--frozen-lockfile"], env);
  if (mac) run("rustup", ["target", "add", "aarch64-apple-darwin", "x86_64-apple-darwin"], env);
  if (!values.test) {
    fs.writeFileSync(configPath, versionJson(configSource, version));
    fs.writeFileSync(packagePath, versionJson(packageSource, version));
    fs.writeFileSync(cargoPath, cargoSections.join(""));
  }

  const buildArgs = ["--filter", "@twogether/desktop", "tauri", "build"];
  if (values.test) buildArgs.push("--config", "src-tauri/tauri.dev.conf.json");
  if (mac) buildArgs.push("--target", "universal-apple-darwin", "--bundles", "app,dmg");
  else buildArgs.push("--bundles", "nsis");
  run("pnpm", buildArgs, env);

  const bundle = path.join(root, "apps/desktop/src-tauri/target", mac ? "universal-apple-darwin/release/bundle" : "release/bundle");
  let artifacts;
  if (mac) {
    const dmgs = fs.readdirSync(path.join(bundle, "dmg")).filter((name) => name.startsWith(`${productName}_${version}_`) && name.endsWith(".dmg"));
    if (dmgs.length !== 1) throw new Error("未找到唯一匹配当前版本的 DMG 安装包。");
    artifacts = values.test ? [path.join(bundle, "dmg", dmgs[0])] : [path.join(bundle, "dmg", dmgs[0]), path.join(bundle, "macos/TwoGether.app.tar.gz"), path.join(bundle, "macos/TwoGether.app.tar.gz.sig")];
  } else {
    const installer = path.join(bundle, "nsis", `${productName}_${version}_x64-setup.exe`);
    artifacts = values.test ? [installer] : [installer, `${installer}.sig`];
  }
  for (const artifact of artifacts) {
    if (!fs.existsSync(artifact) || !fs.statSync(artifact).size) throw new Error(`安装包或签名缺失、内容为空：${artifact}`);
  }
  const output = path.join(path.dirname(root), values.test ? "twoGether-releases/desktop-test" : "twoGether-releases/desktop", version, mac ? "macos-universal" : "windows-x64");
  fs.mkdirSync(output, { recursive: true });
  for (const artifact of artifacts) fs.copyFileSync(artifact, path.join(output, path.basename(artifact)));
  console.log(`\n打包完成。版本号：${version}\n上传文件所在目录：${output}`);
  artifacts.forEach((artifact) => console.log(`  ${path.basename(artifact)}`));
  console.log(values.test ? "此为独立本地测试包，连接 http://127.0.0.1:5926；请先启动本地服务，不上传正式管理端。" : "打开 https://twogether.dacongya.cn/admin/ 的“安装包与更新”，上传以上文件，填写此版本号和更新备注，保存后发布。");
}

try {
  main();
} catch (error) {
  console.error(`\n${error.message}\n修复错误后重试：pnpm release:desktop ${process.argv.includes("--test") ? "--test" : "--current-version"}`);
  process.exitCode = 1;
}
