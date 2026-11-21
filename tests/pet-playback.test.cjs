const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const local = createRequire(path.resolve(__dirname, "../apps/desktop/package.json"));

/** Execute the actual pet setup with controlled downloads and native event boundaries. */
function fixture(actions = ["idle", "wave", "jump"]) {
  const vue = local("vue"), compiler = local("vue/compiler-sfc");
  const { descriptor } = compiler.parse(fs.readFileSync(path.resolve(__dirname, "../apps/desktop/src/views/PetWindow.vue"), "utf8"));
  const code = local("typescript").transpileModule(compiler.compileScript(descriptor, { id: "pet-playback" }).content, {
    compilerOptions: { module: local("typescript").ModuleKind.CommonJS, target: local("typescript").ScriptTarget.ES2022 },
  }).outputText;
  const downloads = new Map(), events = [], unmounts = [];
  const animations = {
    CHARACTER_FPS: 24,
    DISPLAY_HEIGHT: 274,
    contentRevision: vue.ref("initial"),
    getDefaultAction: () => "idle",
    getActions: () => actions.map(actionId => ({ actionId })),
  };
  const exports = {};
  vm.runInNewContext(code, {
    exports,
    Math,
    window: { setTimeout: () => 0, clearTimeout() {}, clearInterval() {}, removeEventListener() {} },
    require: name => {
      if (name === "vue") return { ...vue, onMounted() {}, onUnmounted(callback) { unmounts.push(callback); }, nextTick: async () => {} };
      if (name === "../character/animations") return animations;
      if (name === "../character/content") return {
        contentProgress: vue.ref(null),
        ensureAction: (character, action) => action === "idle"
          ? Promise.resolve()
          : new Promise((resolve, reject) => downloads.set(action, { resolve, reject })),
      };
      if (name === "../desktop/quiet-hours") return { normalizeQuietHours: () => ({ enabled: false }) };
      if (name === "../desktop/notice-queue") return { NoticeQueue: class {} };
      if (name === "@tauri-apps/api/event") return { emitTo: async (...args) => { events.push(args); } };
      return {};
    },
  });
  const state = exports.default.setup({}, { expose() {} });
  state.characterId.value = "first";
  return { state, downloads, events, unmount: () => unmounts.forEach(callback => callback()) };
}

test("unfinished onboarding allows the default animation and blocks interactions until completion", async () => {
  const f = fixture();
  f.state.onboardingComplete.value = false;
  await f.state.playAction("wave", true);
  assert.equal(f.downloads.size, 0);
  await f.state.playAction("idle");
  assert.equal(f.state.action.value, "idle");
  assert.equal(f.state.playOnce.value, false);
  f.state.onboardingComplete.value = true;
  const playing = f.state.playAction("wave", true);
  f.downloads.get("wave").resolve(); await playing;
  assert.equal(f.state.action.value, "wave");
});

test("finishing the previous animation cannot supersede a newer pending interaction", async () => {
  const f = fixture();
  const random = Math.random;
  Math.random = () => 0;
  try {
    const playing = f.state.playAction("wave", true);
    await f.state.finishAction();
    assert.equal(f.state.action.value, "idle");
    f.downloads.get("wave").resolve(); await playing;
    assert.equal(f.state.action.value, "wave");
    assert.equal(f.state.playOnce.value, true);
  } finally {
    Math.random = random;
  }
});

test("only the latest request plays and a failed download preserves playback with a retry message", async () => {
  const f = fixture();
  const first = f.state.playAction("wave"), second = f.state.playAction("jump", true);
  f.downloads.get("jump").resolve(); await second;
  f.downloads.get("wave").resolve(); await first;
  assert.equal(f.state.action.value, "jump");
  const playback = f.state.playback.value;
  const failure = f.state.playAction("wave");
  f.downloads.get("wave").reject(new Error("offline")); await failure;
  assert.equal(f.state.action.value, "jump");
  assert.equal(f.state.playback.value, playback);
  assert(f.events.some(event => event[1] === "twogether://action/error" && /重试/.test(event[2])));
  const retry = f.state.playAction("wave");
  f.downloads.get("wave").resolve(); await retry;
  assert.equal(f.state.action.value, "wave");
});

test("character changes and window disposal discard late action completions", async () => {
  const f = fixture();
  const changed = f.state.playAction("wave");
  f.state.characterId.value = "second";
  f.downloads.get("wave").resolve(); await changed;
  assert.equal(f.state.action.value, "idle");
  const closing = f.state.playAction("jump"); f.unmount();
  f.downloads.get("jump").resolve(); await closing;
  assert.equal(f.state.action.value, "idle");
});

test("finished actions continue with a different random action when several exist", async () => {
  const f = fixture();
  const random = Math.random;
  Math.random = () => 0;
  try {
    await f.state.playAction("idle");
    assert.equal(f.state.action.value, "idle");
    assert.equal(f.state.playOnce.value, true);
    const next = f.state.finishAction();
    assert.equal(f.downloads.has("wave"), true);
    assert.equal(f.downloads.has("jump"), false);
    f.downloads.get("wave").resolve();
    await next;
    assert.equal(f.state.action.value, "wave");
    assert.equal(f.state.playOnce.value, true);
    const again = f.state.finishAction();
    await again;
    assert.equal(f.state.action.value, "idle");
    assert.equal(f.state.playOnce.value, true);
  } finally {
    Math.random = random;
  }
});

test("a single available action keeps looping instead of reshuffling", async () => {
  const f = fixture(["idle"]);
  await f.state.playAction("idle");
  assert.equal(f.state.playOnce.value, false);
  await f.state.finishAction();
  assert.equal(f.state.action.value, "idle");
  assert.equal(f.state.playOnce.value, false);
});
