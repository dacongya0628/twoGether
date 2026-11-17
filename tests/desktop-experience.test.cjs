const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const desktop = path.resolve(__dirname, "../apps/desktop");
const ts = createRequire(path.join(desktop, "package.json"))("typescript");

/** Execute production queue code with durable storage and a controllable local clock. */
function fixture(start = "2026-11-15T23:00:00") {
  let now = new Date(start).getTime();
  let sequence = 0;
  const records = new Map();
  const bubbles = [];
  const notifications = [];
  const modules = new Map();
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  class Store {
    async get(key) { return structuredClone(records.get(key)); }
    async set(key, value) { records.set(key, structuredClone(value)); }
    async save() {}
  }
  function load(name) {
    if (name === "../api/client") return { IS_TEST_BUILD: false };
    if (name === "@tauri-apps/plugin-store") return { LazyStore: Store };
    if (name === "./notify") return { notifySystem: async (title, text) => notifications.push(text) };
    if (modules.has(name)) return modules.get(name);
    const source = fs.readFileSync(path.join(desktop, "src/desktop", name + ".ts"), "utf8");
    const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const exports = {};
    vm.runInNewContext(code, { exports, require: load, Date: Clock, crypto: { randomUUID: () => String(++sequence) } });
    modules.set(name, exports);
    return exports;
  }
  const quiet = load("./quiet-hours");
  const queue = load("./notice-queue");
  return {
    ...quiet, ...queue, bubbles, notifications,
    create: () => new queue.NoticeQueue(text => bubbles.push(text)),
    setTime: value => { now = new Date(value).getTime(); },
  };
}

test("quiet hours honor overnight boundaries, daytime ranges, disabled and all-day schedules", () => {
  const f = fixture();
  const overnight = { enabled: true, start: "22:00", end: "08:00" };
  for (const [time, expected] of [["21:59", false], ["22:00", true], ["00:00", true], ["07:59", true], ["08:00", false]]) {
    assert.equal(f.isQuietTime(overnight, new Date(`2026-11-15T${time}:00`)), expected);
  }
  assert.equal(f.isQuietTime({ ...overnight, enabled: false }), false);
  assert.equal(f.isQuietTime({ enabled: true, start: "09:00", end: "18:00" }, new Date("2026-11-15T10:00:00")), true);
  assert.equal(f.isQuietTime({ enabled: true, start: "09:00", end: "09:00" }), true);
  assert.equal(f.normalizeQuietHours({ enabled: true, start: "25:00", end: "" }).start, "22:00");
});

test("quiet messages and reminders survive restart and midnight, then produce one summary", async () => {
  const f = fixture();
  const settings = { enabled: true, start: "22:00", end: "08:00" };
  const first = f.create();
  await first.start(settings);
  await Promise.all([first.enqueue("a letter", "message"), first.enqueue("drink water", "reminder", true, true)]);
  await first.tick();
  assert.equal(f.bubbles.length, 0);
  assert.equal(f.notifications.length, 0);
  f.setTime("2026-11-16T07:59:00");
  const restarted = f.create();
  await restarted.start(settings);
  await restarted.tick();
  assert.equal((await f.loadNotices()).pending.length, 2);
  f.setTime("2026-11-16T08:00:00");
  await restarted.tick();
  assert.match(f.bubbles[0], /1条留言、1条提醒/);
  assert.equal(f.notifications.length, 1);
  assert.equal((await f.loadNotices()).history.length, 2);
  f.setTime("2026-11-16T08:01:00");
  await restarted.tick();
  assert.equal(f.bubbles.length, 1);
});

test("normal arrivals serialize without overwriting and manual greetings reserve their display time", async () => {
  const f = fixture("2026-11-15T12:00:00");
  const queue = f.create();
  await queue.start(f.normalizeQuietHours());
  await Promise.all([queue.enqueue("first", "message"), queue.enqueue("second", "reminder")]);
  queue.pauseFor(5500);
  await queue.tick();
  assert.equal(f.bubbles.length, 0);
  f.setTime("2026-11-15T12:00:06");
  await queue.tick();
  await queue.tick();
  assert.deepEqual(f.bubbles, ["first"]);
  f.setTime("2026-11-15T12:00:12");
  await queue.tick();
  assert.deepEqual(f.bubbles, ["first", "second"]);
});

test("entering quiet hours defers existing pending work, disabling quiet resumes with a summary", async () => {
  const f = fixture();
  const queue = f.create();
  await queue.start(f.normalizeQuietHours());
  await queue.enqueue("pending", "message");
  queue.configure({ enabled: true, start: "22:00", end: "08:00" });
  await queue.tick();
  assert.equal((await f.loadNotices()).messages, 1);
  queue.configure(f.normalizeQuietHours());
  await queue.tick();
  assert.match(f.bubbles[0], /1条留言/);
});

test("queue and history stay bounded while summary counts include overflow; clearing history preserves pending", async () => {
  const f = fixture();
  const queue = f.create();
  await queue.start({ enabled: true, start: "22:00", end: "08:00" });
  await Promise.all(Array.from({ length: 130 }, (_, i) => queue.enqueue(`letter ${i}`, "message")));
  let state = await f.loadNotices();
  assert.equal(state.pending.length, 100);
  assert.equal(state.history.length, 30);
  assert.equal(state.messages, 130);
  await queue.clearHistory();
  assert.equal((await f.loadNotices()).pending.length, 100);
  queue.configure(f.normalizeQuietHours());
  await queue.tick();
  state = await f.loadNotices();
  assert.equal(state.history.length, 100);
  assert.match(f.bubbles[0], /130条留言/);
});

test("system-only reminders retain their presentation mode after quiet hours", async () => {
  const f = fixture();
  const queue = f.create();
  await queue.start({ enabled: true, start: "22:00", end: "08:00" });
  await queue.enqueue("system only", "reminder", false, true);
  queue.configure(f.normalizeQuietHours());
  await queue.tick();
  assert.equal(f.bubbles.length, 0);
  assert.equal(f.notifications.length, 1);
});

/** Exercise updater stages using the installed plugin contract without installing software. */
function updaterFixture(testBuild = false) {
  const states = [];
  const calls = [];
  let accepted = true, fail = "", available = true, total = 100, releaseCheck;
  const update = {
    version: "0.0.3",
    body: "test release",
    async close() { calls.push("close"); },
    async download(onEvent) {
      calls.push("download");
      onEvent({ event: "Started", data: { contentLength: total } });
      onEvent({ event: "Progress", data: { chunkLength: 40 } });
      onEvent({ event: "Progress", data: { chunkLength: 60 } });
      if (fail === "download") throw new Error("invalid signature");
      onEvent({ event: "Finished" });
    },
    async install() { calls.push("install"); if (fail === "install") throw new Error("disk full"); },
  };
  const mocks = {
    "../api/client": { IS_TEST_BUILD: testBuild },
    "@tauri-apps/api/core": { isTauri: () => true },
    "@tauri-apps/api/event": { emitTo: async (_, __, state) => states.push(structuredClone(state)) },
    "@tauri-apps/plugin-dialog": { ask: async () => accepted },
    "@tauri-apps/plugin-process": { relaunch: async () => { calls.push("relaunch"); } },
    "@tauri-apps/plugin-updater": { check: async () => {
      calls.push("check");
      if (releaseCheck) await new Promise(resolve => { releaseCheck.resolve = resolve; });
      if (fail === "check") throw new Error("offline");
      return available ? update : null;
    } },
  };
  const code = ts.transpileModule(fs.readFileSync(path.join(desktop, "src/desktop/updater.ts"), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, require: name => mocks[name], Date });
  return { ...exports, states, calls, configure(options) {
    if ("accepted" in options) accepted = options.accepted;
    if ("available" in options) available = options.available;
    if ("total" in options) total = options.total;
    if ("fail" in options) fail = options.fail;
  }, block() { releaseCheck = {}; }, unblock() { releaseCheck.resolve(); releaseCheck = undefined; } };
}

test("updater reports real bytes, separates installation, replays state and closes resources", async () => {
  const f = updaterFixture();
  assert.equal(await f.checkForUpdate("auto"), "installed");
  assert.deepEqual(f.calls, ["check", "download", "install", "relaunch", "close"]);
  const downloading = f.states.filter(s => s.stage === "downloading");
  assert.equal(downloading.at(-1).downloaded, 100);
  assert.equal(downloading.at(-1).total, 100);
  assert(f.states.some(s => s.stage === "installing"));
  await f.publishUpdateProgress();
  assert.equal(f.states.at(-1).stage, "restarting");
});

test("test builds cannot install production updates", async () => {
  const f = updaterFixture(true);
  assert.equal(await f.checkForUpdate("auto"), "unavailable");
  assert.equal(await f.checkForUpdate("confirm"), "unavailable");
  assert.deepEqual(f.calls, []);
  assert.match(f.states.at(-1).error, /测试版/);
});

test("unknown download sizes remain indeterminate and cancelled updates never download", async () => {
  const f = updaterFixture();
  f.configure({ total: undefined });
  await f.checkForUpdate("auto");
  assert(f.states.filter(s => s.stage === "downloading").every(s => s.total === null));
  f.configure({ accepted: false });
  const before = f.calls.length;
  assert.equal(await f.checkForUpdate("confirm"), "cancelled");
  assert.deepEqual(f.calls.slice(before), ["check", "close"]);
});

test("failed download cannot install, exposes signature failure and retries from zero", async () => {
  const f = updaterFixture();
  f.configure({ fail: "download" });
  await assert.rejects(f.checkForUpdate("auto"), /invalid signature/);
  assert(!f.calls.includes("install"));
  assert.equal(f.calls.at(-1), "close");
  assert.match(f.states.at(-1).error, /签名校验失败/);
  f.configure({ fail: "" });
  assert.equal(await f.checkForUpdate("auto"), "installed");
  assert.equal(f.states.filter(s => s.stage === "checking").at(-1).downloaded, 0);
});

test("simultaneous update requests share one check; install and network failures remain retryable", async () => {
  const f = updaterFixture();
  f.block();
  const first = f.checkForUpdate("auto");
  const second = f.checkForUpdate("auto");
  assert.equal(first, second);
  f.unblock();
  await first;
  assert.equal(f.calls.filter(c => c === "check").length, 1);
  f.configure({ fail: "install" });
  await assert.rejects(f.checkForUpdate("auto"), /disk full/);
  assert.match(f.states.at(-1).error, /安装失败/);
  f.configure({ fail: "check" });
  await assert.rejects(f.checkForUpdate("auto"), /offline/);
  assert.match(f.states.at(-1).error, /检查更新失败/);
  f.configure({ fail: "", available: false });
  assert.equal(await f.checkForUpdate("auto"), "current");
});
