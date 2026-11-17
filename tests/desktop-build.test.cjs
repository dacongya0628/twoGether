const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { parseArgs } = require("node:util");
const root = path.resolve(__dirname, "..");
const version = JSON.parse(fs.readFileSync(path.join(root, "apps/desktop/src-tauri/tauri.conf.json"), "utf8")).version;

/** Run the real release tool with in-memory files and command boundaries, without reading secrets. */
function build(platform, args, hasKey = false) {
  const calls = [], writes = [], copies = [], logs = [];
  const files = new Map(["apps/desktop/package.json", "apps/desktop/src-tauri/Cargo.toml", "apps/desktop/src-tauri/tauri.conf.json"].map(name => [path.join(root, name), fs.readFileSync(path.join(root, name), "utf8")]));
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
      readdirSync: () => [`${args.includes("--test") ? "TwoGether Dev" : "TwoGether"}_${version}_universal.dmg`],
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
