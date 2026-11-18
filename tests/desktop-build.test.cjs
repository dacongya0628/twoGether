const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { parseArgs } = require("node:util");
const root = path.resolve(__dirname, "..");
const version = JSON.parse(fs.readFileSync(path.join(root, "apps/desktop/src-tauri/tauri.conf.json"), "utf8")).version;

/** Run the real release tool with in-memory files and command boundaries, without reading secrets. */
function build(platform, args, hasKey = false, currentVersion = version) {
  const calls = [], writes = [], copies = [], logs = [];
  const files = new Map(["apps/desktop/package.json", "apps/desktop/src-tauri/Cargo.toml", "apps/desktop/src-tauri/tauri.conf.json"].map(name => [path.join(root, name), fs.readFileSync(path.join(root, name), "utf8")]));
  for (const [file, source] of files) files.set(file, source.replace(version, currentVersion));
  const fakeProcess = { platform, arch: "x64", env: {}, argv: ["node", "build-desktop.cjs", ...args] };
  const modules = {
    "node:path": path,
    "node:util": { parseArgs: (options) => parseArgs({ ...options, args }) },
    "node:child_process": { spawnSync: (command, parameters) => { calls.push([command, ...parameters]); return { status: 0 }; } },
    "node:fs": {
      readFileSync: (file) => { assert(files.has(file), "must not read private files"); return files.get(file); },
      writeFileSync: (file, value) => writes.push([file, value]),
      existsSync: (file) => file.endsWith(".tauri-updater.key") ? hasKey : true,
      statSync: () => ({ size: 20 }),
      mkdirSync() {},
      readdirSync: () => [`${args.includes("--test") ? "TwoGether Dev" : "TwoGether"}_${JSON.parse(writes.find(([file]) => file.endsWith("tauri.conf.json"))?.[1] ?? files.get(path.join(root, "apps/desktop/src-tauri/tauri.conf.json"))).version}_universal.dmg`],
      copyFileSync: (source, destination) => copies.push([source, destination]),
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(root, "deploy/build-desktop.cjs"), "utf8"), { __dirname: path.join(root, "deploy"), require: name => modules[name], process: fakeProcess, console: { log: text => logs.push(text), error: text => logs.push(text) } });
  return { calls, writes, copies, logs, exitCode: fakeProcess.exitCode };
}

test("test installers keep version files unchanged, omit update keys and use a separate output directory", () => {
  for (const platform of ["win32", "darwin"]) {
    const result = build(platform, ["--test"]);
    assert.equal(result.exitCode, undefined);
    assert.equal(result.writes.length, 0);
    assert.equal(result.copies.length, 1);
    assert(result.copies[0][0].includes(`TwoGether Dev_${version}_`));
    assert(result.copies[0][1].includes(path.join("desktop-test", version)));
    assert(result.calls.some(call => call.includes("src-tauri/tauri.dev.conf.json")));
    assert(result.logs.at(-1).includes("不上传正式管理端"));
  }
});

test("major, minor and default patch builds reset lower segments and preserve artifact versions", () => {
  for (const platform of ["win32", "darwin"]) {
    for (const [args, next] of [[["--major"], "3.0.0"], [["--minor"], "2.4.0"], [[], "2.3.10"]]) {
      const result = build(platform, args, true, "2.3.9");
      assert.equal(result.exitCode, undefined);
      assert.equal(result.writes.length, 3);
      for (const [file, source] of result.writes) {
        assert.equal(file.endsWith(".json") ? JSON.parse(source).version : source.match(/^version = "([^"]+)"/m)[1], next);
      }
      assert(result.copies.every(([, destination]) => destination.includes(path.join("desktop", next))));
    }
  }
});

test("conflicting build modes fail before commands or file changes", () => {
  const flags = ["--major", "--minor", "--current-version", "--test"];
  for (let i = 0; i < flags.length; i++) {
    for (let j = i + 1; j < flags.length; j++) {
      const result = build("win32", [flags[i], flags[j]], true);
      assert.equal(result.exitCode, 1);
      assert.equal(result.calls.length, 0);
      assert.equal(result.writes.length, 0);
    }
  }
});

test("CMD entries delegate major and minor builds to the existing desktop launcher", () => {
  for (const mode of ["major", "minor"]) {
    const cmd = fs.readFileSync(path.join(root, `build-desktop-${mode}.cmd`), "utf8");
    assert(cmd.includes(`call "%~dp0build-desktop.cmd" --${mode} %*`));
    assert(cmd.includes("exit /b %errorlevel%"));
  }
});

test("production builds still require the original signing key and preserve platform update artifacts", () => {
  assert.equal(build("win32", ["--current-version"]).exitCode, 1);
  for (const [platform, count] of [["win32", 2], ["darwin", 3]]) {
    const result = build(platform, ["--current-version"], true);
    assert.equal(result.exitCode, undefined);
    assert.equal(result.copies.length, count);
    assert.equal(result.writes.length, 3);
    assert(result.copies.every(([, destination]) => destination.includes(path.join("desktop", version))));
    assert(result.copies.some(([source]) => source.endsWith(".sig")));
    assert(!result.calls.some(call => call.includes("src-tauri/tauri.dev.conf.json")));
  }
});

test("test application configuration has a distinct identity, executable and local build command", () => {
  const production = JSON.parse(fs.readFileSync(path.join(root, "apps/desktop/src-tauri/tauri.conf.json")));
  const development = JSON.parse(fs.readFileSync(path.join(root, "apps/desktop/src-tauri/tauri.dev.conf.json")));
  assert.equal(production.identifier, "com.twogether.desktop");
  assert.equal(development.identifier, "com.twogether.desktop.dev");
  assert.notEqual(development.productName, production.productName);
  assert.equal(development.mainBinaryName, "TwoGetherDev");
  assert.equal(development.build.beforeBuildCommand, "pnpm build:test");
  assert.equal(development.bundle.createUpdaterArtifacts, false);
  assert.deepEqual(development.plugins.updater.endpoints, []);
});
