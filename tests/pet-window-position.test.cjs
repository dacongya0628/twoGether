const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const local = createRequire(path.resolve(__dirname, "../apps/desktop/package.json"));
const ts = local("typescript");

/** Execute the actual TypeScript against native-window fixtures. */
function load(source, require, extra = {}) {
  const exports = {};
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, { exports, require, ...extra });
  return exports;
}

/** Describe a physical monitor work area, including taskbar or dock exclusions. */
function screen(x = 0, y = 0, width = 1920, height = 1040, scaleFactor = 1) {
  return { workArea: { position: { x, y }, size: { width, height } }, scaleFactor };
}

/** Model a native window and the independently settling WebView viewport. */
function fixture({ screens = [screen()], scale = 1, factor = screens[0].scaleFactor, delay = 0 } = {}) {
  const sizes = [], moves = [];
  let origin = { x: 80, y: 80 }, size = { width: 320 * factor, height: 380 * factor };
  let viewportFactor = factor, viewportWidth = 320, viewportHeight = 380, ticks = 0;
  class PhysicalPosition {
    constructor(x, y) { this.x = x; this.y = y; }
  }
  class LogicalPosition extends PhysicalPosition {}
  class LogicalSize {
    constructor(width, height) { this.width = width; this.height = height; }
  }
  const native = {
    outerPosition: async () => ({ ...origin }),
    innerPosition: async () => ({ ...origin }),
    innerSize: async () => ({ ...size }),
    scaleFactor: async () => factor,
    setSize: async logical => {
      sizes.push(logical);
      size = { width: logical.width * factor, height: logical.height * factor };
    },
    setPosition: async point => {
      origin = point instanceof LogicalPosition
        ? { x: Math.round(point.x * factor), y: Math.round(point.y * factor) }
        : { x: point.x, y: point.y };
      moves.push({ ...origin });
      const monitor = screens.find(({ workArea: { position: p, size: s } }) =>
        origin.x >= p.x && origin.x < p.x + s.width && origin.y >= p.y && origin.y < p.y + s.height);
      // Keep the old physical size so the restore code must reconcile destination DPI.
      factor = (monitor ?? screens[0]).scaleFactor;
    },
  };
  const window = {
    get devicePixelRatio() { return viewportFactor; },
    get innerWidth() { return viewportWidth; },
    get innerHeight() { return viewportHeight; },
    setTimeout(callback) {
      if (++ticks >= delay) {
        viewportFactor = factor;
        viewportWidth = size.width / factor;
        viewportHeight = size.height / factor;
      }
      queueMicrotask(callback);
      return ticks;
    },
  };
  const character = {
    isConnected: true,
    getBoundingClientRect() {
      return {
        left: viewportWidth / 2 - 140 * scale, right: viewportWidth / 2 + 140 * scale,
        top: viewportHeight - 274 * scale, bottom: viewportHeight,
        width: 280 * scale, height: 274 * scale,
      };
    },
  };
  const app = load(fs.readFileSync(path.resolve(__dirname, "../apps/desktop/src/desktop/window.ts"), "utf8"), name => {
    if (name === "@tauri-apps/api/core") return {};
    if (name === "@tauri-apps/api/window") return {
      getCurrentWindow: () => native, LogicalPosition, PhysicalPosition, LogicalSize,
      availableMonitors: async () => screens, primaryMonitor: async () => screens[0],
    };
    throw new Error(`Unexpected module: ${name}`);
  }, { window });
  return { app, character, sizes, moves, native };
}

/** Assert that the rendered character fits a monitor, independently of transparent margins. */
async function assertVisible(f, area = screen()) {
  const rect = f.character.getBoundingClientRect();
  const origin = await f.native.innerPosition(), factor = await f.native.scaleFactor();
  const { position, size } = area.workArea;
  assert(origin.x + rect.left * factor >= position.x);
  assert(origin.y + rect.top * factor >= position.y);
  assert(origin.x + rect.right * factor <= position.x + size.width);
  assert(origin.y + rect.bottom * factor <= position.y + size.height);
}

test("startup resizing restores the saved top-left without bottom-anchor drift on repeated launches", async () => {
  let saved = { x: 240, y: 360 };
  for (let launch = 0; launch < 3; launch++) {
    const f = fixture();
    await f.app.placePetAtStartup(f.character, 1, 444, saved);
    const placement = await f.app.getWindowPlacement();
    assert.equal(placement.physicalPosition.x, 240);
    assert.equal(placement.physicalPosition.y, 360);
    saved = placement.physicalPosition;
    await assertVisible(f);
  }
});

test("legacy logical coordinates keep their restored origin when the first action resizes the window", async () => {
  const f = fixture({ screens: [screen(0, 0, 2560, 1400, 1.5)], scale: 0.6 });
  await f.app.setWindowPosition(100, 120);
  await f.app.placePetAtStartup(f.character, 0.6, 444);
  const placement = await f.app.getWindowPlacement();
  assert.equal(placement.x, 100);
  assert.equal(placement.y, 120);
  assert.equal(placement.physicalPosition.x, 150);
  assert.equal(placement.physicalPosition.y, 180);
  await assertVisible(f, screen(0, 0, 2560, 1400, 1.5));
});

test("offscreen positions return to the usable area on every edge and after a secondary monitor is removed", async () => {
  for (const saved of [{ x: 6000, y: 80 }, { x: -6000, y: 80 }, { x: 300, y: -6000 }, { x: 300, y: 6000 }]) {
    const f = fixture();
    await f.app.placePetAtStartup(f.character, 1, 444, saved);
    await assertVisible(f);
  }
});

test("valid negative coordinates on a secondary monitor stay unchanged", async () => {
  const secondary = screen(-1920, -200, 1920, 1080);
  const f = fixture({ screens: [screen(), secondary] });
  await f.app.placePetAtStartup(f.character, 1, 444, { x: -1500, y: -100 });
  const placement = await f.app.getWindowPlacement();
  assert.equal(placement.physicalPosition.x, -1500);
  assert.equal(placement.physicalPosition.y, -100);
  await assertVisible(f, secondary);
});

test("a partially visible character fits its current screen while transparent window margins may extend outside", async () => {
  const f = fixture();
  await f.app.placePetAtStartup(f.character, 1, 444, { x: 1800, y: 800 });
  await assertVisible(f);
  const placement = await f.app.getWindowPlacement();
  assert.equal(placement.physicalPosition.x, 1620);
  assert.equal(placement.physicalPosition.y, 596);
  const transparent = fixture();
  await transparent.app.placePetAtStartup(transparent.character, 1, 444, { x: -20, y: -170 });
  assert.equal((await transparent.app.getWindowPlacement()).physicalPosition.y, -170);
  assert.equal(transparent.moves.length, 1, "visible artwork must not shift merely to fit transparent margins");
});

test("destination DPI and delayed WebView scale settle before visibility correction", async () => {
  const secondary = screen(1920, 0, 2560, 1400, 2);
  const f = fixture({ screens: [screen(), secondary], delay: 16 });
  await f.app.placePetAtStartup(f.character, 1, 444, { x: 2100, y: 200 });
  const placement = await f.app.getWindowPlacement();
  assert.equal(placement.physicalPosition.x, 2100);
  assert.equal(placement.physicalPosition.y, 200);
  assert.equal((await f.native.innerSize()).width, 640);
  await assertVisible(f, secondary);
});

test("a correction across different screen scales is measured again at the destination", async () => {
  const primary = screen(0, 0, 1920, 1040, 1);
  const f = fixture({ screens: [primary], factor: 2 });
  await f.app.placePetAtStartup(f.character, 1, 444, { x: 6000, y: 800 });
  assert.equal((await f.native.innerSize()).width, 320);
  await assertVisible(f, primary);
});

test("changing resolution with unchanged DPI refits the running pet without restoring an old saved point", async () => {
  const screens = [screen()];
  const f = fixture({ screens });
  await f.app.placePetAtStartup(f.character, 1, 444, { x: 1500, y: 500 });
  screens[0] = screen(0, 0, 1280, 680);
  await f.app.placePetAtStartup(f.character, 1, 444);
  await assertVisible(f, screens[0]);
  const placement = await f.app.getWindowPlacement();
  assert.equal(placement.physicalPosition.x, 980);
  assert.equal(placement.physicalPosition.y, 236);
});

test("running display-scale changes repeatedly reconcile dimensions without cumulative position drift", async () => {
  const screens = [screen(0, 0, 2560, 1400)];
  const f = fixture({ screens });
  await f.app.placePetAtStartup(f.character, 1, 444, { x: 300, y: 180 });
  for (const factor of [1.25, 1.5, 2, 1]) {
    screens[0] = screen(0, 0, 2560, 1400, factor);
    await f.app.placePetAtStartup(f.character, 1, 444);
    const placement = await f.app.getWindowPlacement();
    assert.equal(placement.physicalPosition.x, 300);
    assert.equal(placement.physicalPosition.y, 180);
    assert.equal((await f.native.innerSize()).width, 320 * factor);
    assert.equal((await f.native.innerSize()).height, 444 * factor);
    await assertVisible(f, screens[0]);
  }
});

/** Run the real Vue resize handler without mounting the desktop or modifying user data. */
function petFixture(options = {}) {
  const vue = local("vue"), compiler = local("vue/compiler-sfc");
  const { descriptor } = compiler.parse(fs.readFileSync(path.resolve(__dirname, "../apps/desktop/src/views/PetWindow.vue"), "utf8"));
  const writes = [], restores = [], moves = [], resizes = [], hits = [], warnings = [], mounts = [], unmounts = [];
  const events = new Map(), timers = new Map();
  const stop = new Error("stop fixture after registering native listeners");
  let timerId = 0;
  const character = {
    isConnected: true,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 280, bottom: 274, width: 280, height: 274 }),
  };
  const window = {
    devicePixelRatio: 1,
    setTimeout(callback, delay) { timers.set(++timerId, { callback, delay }); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    clearInterval() {}, addEventListener() {}, removeEventListener() {},
  };
  const state = load(compiler.compileScript(descriptor, { id: "pet-position" }).content, name => {
    if (name === "vue") return { ...vue, onMounted: callback => mounts.push(callback), onUnmounted: callback => unmounts.push(callback) };
    if (name === "../character/animations") return { PLAYBACK_SPEED_DEFAULT: 100, DISPLAY_HEIGHT: 274, getActions: () => [{ actionId: "idle" }] };
    if (name === "../character/content") return { contentProgress: vue.ref(null) };
    if (name === "../desktop/quiet-hours") return { normalizeQuietHours: () => ({ enabled: false }) };
    if (name === "../desktop/owned-inbox") return {
      useInboxCredential: () => vue.ref(),
      useOwnedInbox: () => ({ code: vue.ref(""), retryIssue() {} }),
      useOwnedInboxStream() {},
    };
    if (name === "../desktop/notice-queue") return { NoticeQueue: class {} };
    if (name === "../desktop/storage") return { savePetState: async patch => writes.push(patch) };
    if (name === "../desktop/user") return { startDesktopPresence() { throw stop; } };
    if (name === "@tauri-apps/api/window") return {
      getCurrentWindow: () => ({
        onScaleChanged: async callback => { events.set("scale", callback); return () => events.delete("scale"); },
      }),
    };
    if (name === "@tauri-apps/api/event") return {
      listen: async (event, callback) => { events.set(event, callback); return () => events.delete(event); },
    };
    if (name === "../desktop/window") return {
      setWindowPosition: async (...args) => moves.push(args),
      placePetAtStartup: async (...args) => { restores.push(args); await options.place?.(); },
      setPetWindowScale: async (...args) => resizes.push(args),
      setPetHitRegions: async regions => hits.push(regions),
      startWindowDrag: async () => options.drag?.() ?? true,
      getWindowPlacement: async () => ({ x: 100, y: 200, physicalPosition: { x: 150, y: 300 } }),
    };
    return {};
  }, {
    window,
    document: { querySelectorAll: () => [character], querySelector: () => ({}) },
    MutationObserver: class { observe() {} disconnect() {} },
    console: { warn: (...args) => warnings.push(args) },
  }).default.setup({}, { expose() {} });
  state.petStage.value = { querySelector: () => character };
  return {
    state, writes, restores, moves, resizes, hits, warnings, events, timers, window,
    // Stop before network, reminders and user-store initialization; only register native listeners.
    registerListeners: async () => assert.rejects(mounts[0](), error => error === stop),
    unmount: () => unmounts.forEach(callback => callback()),
    // Execute only the display debounce timer; ignore unrelated delayed hit-region refreshes.
    runDisplayTimer() {
      const timer = [...timers].find(([, value]) => value.delay === 300);
      assert(timer, "a display refresh must be pending");
      timers.delete(timer[0]);
      timer[1].callback();
      return state.displayPlacement;
    },
  };
}

test("the decoded action triggers startup restore once and persists the corrected physical coordinates", async () => {
  const f = petFixture();
  f.state.startupPosition = { x: 6000, y: 80, physicalPosition: { x: 9000, y: 120 } };
  await f.state.onCharacterResize({ width: 280, height: 274 });
  await f.state.onCharacterResize({ width: 280, height: 274 });
  assert.equal(f.restores.length, 1);
  assert.equal(f.restores[0][2], 444);
  assert.equal(f.restores[0][3].x, 9000);
  assert.equal(f.moves.length, 0, "physical coordinates take precedence over legacy logical values");
  assert.equal(f.resizes.length, 0);
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].physicalPosition.x, 150);
  assert.equal(f.writes[0].physicalPosition.y, 300);
});

test("old settings restore logical coordinates before migrating the final physical placement", async () => {
  const f = petFixture();
  f.state.startupPosition = { x: -1000, y: 80 };
  await f.state.onCharacterResize({ width: 280, height: 274 });
  assert.equal(f.moves[0][0], -1000);
  assert.equal(f.moves[0][1], 80);
  assert.equal(f.restores[0][3], undefined);
  assert.equal(f.writes[0].physicalPosition.x, 150);
});

test("native resolution and DPI events merge into one refit and recompute clipped input regions", async () => {
  const f = petFixture();
  await f.registerListeners();
  f.events.get("twogether://display/change")();
  f.events.get("scale")();
  f.events.get("twogether://display/change")();
  assert.equal([...f.timers.values()].filter(timer => timer.delay === 300).length, 1);
  f.window.devicePixelRatio = 1.5;
  await f.runDisplayTimer();
  assert.equal(f.restores.length, 1);
  assert.equal(f.restores[0][3], undefined, "live adaptation must use the current placement");
  assert.equal(f.writes.length, 1);
  assert(f.hits.some(regions => regions.length === 0), "stale clipping must be cleared");
  assert.equal(f.hits.at(-1)[0].width, 420);
  assert.equal(f.hits.at(-1)[0].height, 411);
});

test("display events during an active refit wait and run once more without overlapping geometry writes", async () => {
  let release, started, calls = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const ready = new Promise(resolve => { started = resolve; });
  const f = petFixture({ place: () => { started(); return ++calls === 1 ? gate : undefined; } });
  f.state.scheduleDisplayRefresh();
  const first = f.runDisplayTimer();
  await ready;
  assert.equal(f.restores.length, 1);
  f.state.scheduleDisplayRefresh();
  f.runDisplayTimer();
  assert.equal(f.restores.length, 1);
  release(); await first;
  await f.runDisplayTimer();
  assert.equal(f.restores.length, 2);
  assert.equal(f.writes.length, 2);
});

test("runtime adaptation waits for startup restoration and for an in-progress user drag", async () => {
  let releaseStartup, releaseDrag;
  const startup = new Promise(resolve => { releaseStartup = resolve; });
  const dragging = new Promise(resolve => { releaseDrag = resolve; });
  const f = petFixture({ drag: () => dragging });
  f.state.startupPlacement = startup;
  f.state.scheduleDisplayRefresh();
  const fitting = f.runDisplayTimer();
  assert.equal(f.restores.length, 0);
  f.state.startupPlacement = undefined;
  releaseStartup(); await fitting;
  assert.equal(f.restores.length, 1);
  const pointer = f.state.onPetPointerDown({});
  f.state.scheduleDisplayRefresh();
  await f.runDisplayTimer();
  assert.equal(f.restores.length, 1, "adapting display settings must not move the pet during a drag");
  releaseDrag(true); await pointer;
  await f.runDisplayTimer();
  assert.equal(f.restores.length, 2);
});

test("unmount removes display subscriptions, cancels timers and discards work waiting for startup", async () => {
  let release;
  const f = petFixture();
  await f.registerListeners();
  f.state.startupPlacement = new Promise(resolve => { release = resolve; });
  f.events.get("scale")();
  const fitting = f.runDisplayTimer();
  f.events.get("twogether://display/change")();
  f.unmount();
  assert.equal(f.events.size, 0);
  assert.equal([...f.timers.values()].filter(timer => timer.delay === 300).length, 0);
  release(); await fitting;
  assert.equal(f.restores.length, 0);
  assert.equal(f.writes.length, 0);
});

test("a failed adaptation refreshes hit regions and allows the next display event to retry", async () => {
  let calls = 0;
  const f = petFixture({ place: () => { if (++calls === 1) throw new Error("display still changing"); } });
  f.state.scheduleDisplayRefresh();
  await f.runDisplayTimer();
  assert.equal(f.warnings.length, 1);
  assert.equal(f.writes.length, 0);
  assert(f.hits.at(-1).length > 0);
  f.state.scheduleDisplayRefresh();
  await f.runDisplayTimer();
  assert.equal(f.restores.length, 2);
  assert.equal(f.writes.length, 1);
});

/** Load settings through the real normalizer without reading the user's local store. */
function storage(entries) {
  return load(fs.readFileSync(path.resolve(__dirname, "../apps/desktop/src/desktop/storage.ts"), "utf8"), name => {
    if (name === "@tauri-apps/plugin-store") return { LazyStore: class { async entries() { return entries; } } };
    if (name === "../api/client") return { IS_TEST_BUILD: false };
    if (name === "../character/animations") return { PLAYBACK_SPEED_DEFAULT: 100, PLAYBACK_SPEED_MIN: 17, PLAYBACK_SPEED_MAX: 125 };
    if (name === "./reminders") return { DEFAULT_REMINDERS: {}, normalizeReminders: value => value };
    if (name === "./quiet-hours") return { normalizeQuietHours: () => ({ enabled: false }) };
    throw new Error(`Unexpected module: ${name}`);
  }, { structuredClone });
}

test("physical positions survive store reloads with dotted keys taking precedence over old settings", async () => {
  const app = storage([
    ["pet", { x: 500, y: 80, physicalPosition: { x: 500, y: 80 } }],
    ["pet.physicalPosition", { x: -1500, y: -100 }],
  ]);
  const saved = await app.loadPetState();
  assert.equal(saved.physicalPosition.x, -1500);
  assert.equal(saved.physicalPosition.y, -100);
});

test("invalid physical positions fall back to legacy coordinates instead of reaching native APIs", async () => {
  for (const physicalPosition of [null, { x: NaN, y: 80 }, { x: "80", y: 80 }, { x: 0.5, y: 80 }, { x: 2147483648, y: 80 }]) {
    const saved = await storage([["pet", { x: 100, y: 120, physicalPosition }]]).loadPetState();
    assert.equal(saved.physicalPosition, undefined);
    assert.equal(saved.x, 100);
    assert.equal(saved.y, 120);
  }
});
