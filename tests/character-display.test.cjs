const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const desktop = path.resolve(__dirname, '../apps/desktop');
const ts = createRequire(path.join(desktop, 'package.json'))('typescript');

// Execute the real layout and storage code with small synthetic alpha masks.
function fixture(saved) {
  const values = new Map(saved ? [['pet', saved]] : []);
  class LazyStore {
    async entries() { return structuredClone([...values]); }
    async get(key) { return values.get(key); }
    async set(key, value) { values.set(key, value); }
    async save() {}
  }
  const document = { createElement() {
    let current;
    return { getContext() { return {
      drawImage(img) { current = img; },
      getImageData() { return { data: current.pixels }; },
    }; } };
  } };
  const modules = new Map();
  function load(name) {
    if (name === 'api/client') return { IS_TEST_BUILD: false };
    if (name === 'character/vue') return createRequire(path.join(desktop, 'package.json'))('vue');
    if (name === '@tauri-apps/plugin-store') return { LazyStore };
    if (modules.has(name)) return modules.get(name);
    const source = fs.readFileSync(path.join(desktop, 'src', name + '.ts'), 'utf8');
    const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
    const exports = {};
    vm.runInNewContext(code, { exports, require: value => load(path.posix.normalize(path.posix.join(path.posix.dirname(name), value))), document, structuredClone });
    modules.set(name, exports);
    return exports;
  }
  // Resolve the package import without interpreting it as a relative module.
  const storageSource = fs.readFileSync(path.join(desktop, 'src/desktop/storage.ts'), 'utf8');
  const storageCode = ts.transpileModule(storageSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const storage = {};
  vm.runInNewContext(storageCode, { exports: storage, require: name => name === '@tauri-apps/plugin-store' ? { LazyStore } : load(path.posix.normalize('desktop/' + name)), structuredClone });
  return { ...load('character/animations'), ...storage };
}

// Fill a visible rectangle inside a larger transparent canvas.
function image(width, height, x, y, visibleWidth, visibleHeight) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let row = y; row < y + visibleHeight; row++) {
    for (let col = x; col < x + visibleWidth; col++) pixels[(row * width + col) * 4 + 3] = 255;
  }
  return { naturalWidth: width, naturalHeight: height, pixels };
}

test('complete canvases preserve transparent margins and share a layout across resolutions', () => {
  const f = fixture();
  for (const img of [image(20, 40, 5, 0, 10, 40), image(72, 128, 6, 21, 60, 93), image(144, 256, 12, 42, 120, 186)]) {
    const size = f.resolveDisplaySize([img]);
    assert.equal(size.height, 274);
    assert(Math.abs(size.source.height * size.scale - 274) < 1e-9);
    assert(size.width <= 280);
  }
  const a = f.resolveDisplaySize([image(72, 128, 6, 21, 60, 93)]);
  const b = f.resolveDisplaySize([image(144, 256, 12, 42, 120, 186)]);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
});

test('all action frames keep the complete canvas including raised hands', () => {
  const f = fixture();
  const size = f.resolveDisplaySize([image(40, 60, 10, 10, 20, 50), image(40, 60, 2, 0, 36, 60)]);
  assert.equal(size.source.y, 0);
  assert.equal(size.source.height, 1);
  assert.equal(size.width, 183);
  assert.equal(size.scale, 274);
});

test('aligned actions keep the same origin and scale when later frames extend the artwork', () => {
  const f = fixture();
  const firstFrame = image(40, 60, 10, 10, 20, 50);
  const idle = f.resolveDisplaySize([firstFrame]);
  const wave = f.resolveDisplaySize([firstFrame, image(40, 60, 10, 0, 30, 60)]);
  assert.equal(JSON.stringify(idle), JSON.stringify(wave));
  assert.equal(idle.source.x, -1 / 3);
  assert.equal(idle.source.y, 0);
  assert.equal(idle.source.width, 2 / 3);
  assert.equal(idle.source.height, 1);
});

test('wide and fully transparent artwork produces finite sizes inside the desktop window', () => {
  const f = fixture();
  const wide = f.resolveDisplaySize([image(100, 20, 0, 0, 100, 20)]);
  assert.equal(wide.width, 280);
  assert.equal(wide.source.height * wide.scale, 56);
  const blank = f.resolveDisplaySize([image(20, 40, 0, 0, 0, 0)]);
  assert(Number.isFinite(blank.scale));
  assert.equal(blank.height, 274);
});

test('playback speed defaults to 100%, migrates legacy fps, and keeps saved percent', async () => {
  assert.equal(fixture().CHARACTER_FPS, 24);
  assert.equal(fixture().PLAYBACK_SPEED_DEFAULT, 100);
  assert.equal(fixture().PLAYBACK_SPEED_MIN, 17);
  assert.equal(fixture().PLAYBACK_SPEED_MAX, 125);
  assert.equal((await fixture().loadPetState()).playbackSpeed, 100);
  assert.equal((await fixture({ fps: 12 }).loadPetState()).playbackSpeed, 50);
  assert.equal((await fixture({ fps: 18 }).loadPetState()).playbackSpeed, 75);
  assert.equal((await fixture({ fps: 24 }).loadPetState()).playbackSpeed, 100);
  assert.equal((await fixture({ fps: 'bad' }).loadPetState()).playbackSpeed, 100);
  assert.equal((await fixture({ playbackSpeed: 69 }).loadPetState()).playbackSpeed, 69);
  assert.equal((await fixture({ playbackSpeed: 69, fps: 12 }).loadPetState()).playbackSpeed, 69);
});

test('concurrent partial settings retain both changes and migrate legacy fields on read', async () => {
  const f = fixture({ ownerName: 'before', scale: 1, fps: 12, inboxCode: 'ABCDEF' });
  await Promise.all([f.savePetState({ ownerName: 'after' }), f.savePetState({ scale: 0.5 })]);
  const state = await f.loadPetState();
  assert.equal(state.ownerName, 'after');
  assert.equal(state.scale, 0.5);
  assert.equal(state.playbackSpeed, 50);
  assert.equal(state.inboxCode, 'ABCDEF');
});

test('automatic image floating defaults off for new and legacy settings and persists an explicit choice', async () => {
  for (const saved of [undefined, { ownerName: 'before' }, { autoFloatImages: 'true' }, { autoFloatImages: false }]) {
    assert.equal((await fixture(saved).loadPetState()).autoFloatImages, false);
  }
  const f = fixture({ ownerName: 'before' });
  await f.savePetState({ autoFloatImages: true });
  assert.equal((await f.loadPetState()).autoFloatImages, true);
  await f.savePetState({ autoFloatImages: false });
  const state = await f.loadPetState();
  assert.equal(state.autoFloatImages, false);
  assert.equal(state.ownerName, 'before');
});
