const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const { createHash } = require("node:crypto");
const root = path.resolve(__dirname, "..");
const desktop = createRequire(path.join(root, "apps/desktop/package.json"));
const browserTest = { skip: !process.env.TEST_BROWSER_MODULE, timeout: 30000 };

/** Load actual desktop modules in isolated browser profiles with file storage standing in for IPC. */
async function fixture() {
  const instance = await require(process.env.TEST_BROWSER_MODULE).chromium.launch({ headless: true, channel: "msedge" });
  const context = await instance.newContext();
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6XcAAAAASUVORK5CYII=", "base64");
  const archives = new Map(), downloads = [], presence = [];
  const catalog = { revision: "initial", characters: ["first", "second"].map((id) => {
    const bytes = desktop("fflate").zipSync({ "frame_0000.png": png, "name.txt": Buffer.from(id) });
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    archives.set(sha256, bytes);
    return { id, name: id, restricted: true, actions: [{ id: "idle", name: "Idle", fps: 24, loop: true, sha256, url: `/downloads/content/${sha256}.zip`, frameCount: 1 }] };
  }) };
  let failDownload = false, pauseDownload, failResults = false;
  const results = [], acknowledgements = [];
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/v1/desktop-user/session") return route.fulfill({ json: { data: { code: "fixture-code", nickname: "fixture-name", enabled: true } } });
    if (url.pathname === "/api/v1/desktop-user/presence") { presence.push(route.request().postDataJSON()); return route.fulfill({ json: { data: { ok: true } } }); }
    if (url.pathname.includes("/desktop-user/application-results")) {
      if (failResults) return route.fulfill({ status: 503 });
      if (url.pathname.endsWith("/read")) { acknowledgements.push(route.request().postDataJSON()); return route.fulfill({ json: { data: { ok: true } } }); }
      return route.fulfill({ json: { data: results } });
    }
    if (url.pathname === "/api/v1/content/catalog") return route.fulfill({ json: { data: catalog } });
    if (/\/content\/files\/.*\.png$/.test(url.pathname)) return route.fulfill({ body: png, contentType: "image/png" });
    if (url.pathname.endsWith(".zip")) {
      const hash = path.basename(url.pathname, ".zip");
      downloads.push(hash);
      if (pauseDownload) await pauseDownload();
      return failDownload ? route.fulfill({ status: 503 }) : route.fulfill({ body: Buffer.from(archives.get(hash)), contentType: "application/zip" });
    }
    return route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Isolated desktop cache test</title>" });
  });
  const ts = desktop("typescript"), modules = {};
  for (const name of ["api/client", "character/animations", "character/content", "character/local-characters", "desktop/application-results", "desktop/user", "desktop/storage", "desktop/reminders", "desktop/quiet-hours", "desktop/inbox-mail"]) {
    const source = fs.readFileSync(path.join(root, "apps/desktop/src", name + ".ts"), "utf8").replaceAll("import.meta.env", "environment");
    modules[name] = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  }
  const compiler = desktop("vue/compiler-sfc");
  const { descriptor } = compiler.parse(fs.readFileSync(path.join(root, "apps/desktop/src/character/CharacterView.vue"), "utf8"));
  modules["character/CharacterView"] = ts.transpileModule(compiler.compileScript(descriptor, { id: "animation-test", inlineTemplate: true }).content, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  await context.addInitScript({ content: fs.readFileSync(path.join(path.dirname(desktop.resolve("vue/package.json")), "dist/vue.runtime.global.prod.js"), "utf8") + ";\n" + fs.readFileSync(path.join(path.dirname(desktop.resolve("fflate/package.json")), "umd/index.js"), "utf8") + `;\n
    const environment = { MODE: new URL(location.href).searchParams.has("test") ? "development" : "production", VITE_API_BASE_URL: location.origin + "/api/v1", VITE_SAY_PAGE_URL: location.origin };
    const sources = ${JSON.stringify(modules)}, loaded = {};
    class LazyStore {
      constructor(file) { this.file = file; }
      async entries() { return Object.entries(JSON.parse(localStorage.getItem(this.file) || "{}")); }
      async get(key) { return Object.fromEntries(await this.entries())[key]; }
      async set(key, value) { localStorage.setItem(this.file, JSON.stringify({ ...Object.fromEntries(await this.entries()), [key]: value })); }
      async save() {}
    }
    function load(name) {
      if (name === "vue") return Vue;
      if (name === "fflate") return fflate;
      if (name === "@tauri-apps/api/app") return { getVersion: async () => "0.0.5" };
      if (name === "@tauri-apps/api/core") return { invoke: async () => {
        window.statsReads = (window.statsReads || 0) + 1;
        if (window.statsGate) await window.statsGate;
        return { totalCompanionMs: 90000, usageDays: 2 };
      } };
      if (name === "@tauri-apps/plugin-store") return { LazyStore };
      if (loaded[name]) return loaded[name];
      const exports = loaded[name] = {};
      new Function("exports", "require", "environment", sources[name])(exports, (relative) => {
        if (!relative.startsWith(".")) return load(relative);
        const parts = name.split("/").slice(0, -1);
        for (const part of relative.split("/")) { if (part === "..") parts.pop(); else if (part !== ".") parts.push(part); }
        return load(parts.join("/"));
      }, environment);
      return exports;
    }
    window.app = Object.assign({}, ...["api/client", "character/content", "character/animations", "character/local-characters", "desktop/application-results", "desktop/user", "desktop/storage", "desktop/inbox-mail"].map(load));
    window.syncUpdates = [];
    Vue.watch(window.app.contentProgress, value => window.syncUpdates.push(value), { flush: "sync" });
    window.mountCharacter = () => {
      const host = document.createElement("div"); document.body.append(host);
      window.viewProps = Vue.reactive({ action: "idle", character: "first", playbackSpeed: 100, playback: 0, playOnce: false });
      window.viewFailures = 0; window.viewFinished = 0;
      window.view = Vue.createApp({ render: () => Vue.h(load("character/CharacterView").default, {
        ...viewProps, onFailed: () => { viewFailures++; }, onFinished: () => { viewFinished++; },
      }) }).mount(host);
    };
  ` });
  return { instance, context, catalog, archives, downloads, png, results, acknowledgements, presence, setResultsFailure(value) { failResults = value; }, setFailure(value) { failDownload = value; }, setPause(value) { pauseDownload = value; } };
}

test("published share quotes synchronize, survive offline restart and clear character overrides", browserTest, async () => {
  const f = await fixture();
  try {
    f.catalog.shareQuotes = ["Common quote"];
    f.catalog.characters[0].shareQuotes = Array.from({ length: 250 }, (_, i) => `Special quote ${i}`);
    const expected = [f.catalog.characters[0].shareQuotes, ["Common quote"]];
    const page = await f.context.newPage(); await page.goto("https://example.test/");
    await page.evaluate(() => app.syncContent("first"));
    assert.deepEqual(await page.evaluate(() => app.getCharacters().map(item => item.shareQuotes)), expected);
    const downloads = f.downloads.length;
    await page.route("**/api/**", route => route.abort("internetdisconnected"));
    await page.reload();
    assert.equal(await page.evaluate(() => app.restoreContent("first")), true);
    assert.deepEqual(await page.evaluate(() => app.getCharacters().map(item => item.shareQuotes)), expected);
    await page.unroute("**/api/**");
    f.catalog.revision = "quotes-only";
    f.catalog.characters[0].shareQuotes = [];
    f.catalog.shareQuotes = ["Changed common quote"];
    await page.evaluate(() => app.syncContent("first"));
    assert.deepEqual(await page.evaluate(() => app.getCharacters().map(item => item.shareQuotes)), [["Changed common quote"], ["Changed common quote"]]);
    assert.equal(f.downloads.length, downloads);
  } finally { await f.instance.close(); }
});

test("presence defaults to private, persists opt-in across windows and rechecks before sending totals", browserTest, async () => {
  const f = await fixture();
  try {
    const pet = await f.context.newPage(), panel = await f.context.newPage();
    await pet.goto("https://example.test/"); await panel.goto("https://example.test/");
    await pet.evaluate(() => app.reportDesktopPresence());
    assert.equal(f.presence.length, 1);
    assert.equal(f.presence[0].appVersion, "0.0.5");
    assert.equal("totalCompanionMs" in f.presence[0], false);
    assert.equal(await pet.evaluate(() => window.statsReads || 0), 0);
    await panel.evaluate(() => app.savePetState({ reportUsage: true }));
    await pet.evaluate(() => app.reportDesktopPresence());
    assert.equal(f.presence[1].totalCompanionMs, 90000);
    assert.equal(f.presence[1].usageDays, 2);
    await pet.reload();
    assert.equal(await pet.evaluate(async () => (await app.loadPetState()).reportUsage), true);
    await pet.evaluate(() => {
      window.statsGate = new Promise(resolve => { window.releaseStats = resolve; });
      window.pendingPresence = app.reportDesktopPresence();
    });
    await pet.waitForFunction(() => window.statsReads === 1);
    await panel.evaluate(() => app.savePetState({ reportUsage: false }));
    await pet.evaluate(async () => { window.releaseStats(); await window.pendingPresence; window.statsGate = null; });
    assert.equal("totalCompanionMs" in f.presence[2], false);
    assert.equal("usageDays" in f.presence[2], false);
    await pet.route("**/api/v1/desktop-user/presence", route => route.abort("internetdisconnected"));
    await pet.evaluate(() => app.reportDesktopPresence());
    await pet.unroute("**/api/v1/desktop-user/presence");
    await pet.evaluate(() => app.reportDesktopPresence());
    assert.equal(f.presence.length, 4);
    await pet.evaluate(async () => {
      window.intervalCount = 0;
      const original = window.setInterval;
      window.setInterval = (...args) => { window.intervalCount++; return original(...args); };
      app.startDesktopPresence(); app.startDesktopPresence();
      await app.reportDesktopPresence();
    });
    assert.equal(await pet.evaluate(() => window.intervalCount), 1);
    const panelSource = fs.readFileSync(path.join(root, "apps/desktop/src/views/PanelWindow.vue"), "utf8");
    assert.equal(panelSource.includes("startDesktopPresence"), false);
  } finally { await f.instance.close(); }
});

test("review notices persist across windows, stay read offline and acknowledge exact decisions on reconnect", browserTest, async () => {
  const f = await fixture();
  try {
    const first = await f.context.newPage(), second = await f.context.newPage();
    await first.goto("https://example.test/"); await second.goto("https://example.test/");
    f.results.push({ id: "application", characterId: "first", characterName: "伙伴", status: "approved", reviewNote: "欢迎", reviewedAt: "2026-11-17T08:00:00.000Z" });
    assert.equal(await first.evaluate(async () => (await app.syncApplicationResults()).length), 1);
    assert.equal(await second.evaluate(async () => (await app.syncApplicationResults()).length), 0);
    await first.reload();
    assert.equal(await first.evaluate(async () => { await app.restoreApplicationResults(); return app.applicationResults.value.length; }), 1);
    f.setResultsFailure(true);
    await first.evaluate(() => app.readApplicationResult(app.applicationResults.value[0]));
    await second.evaluate(() => app.restoreApplicationResults());
    assert.equal(await second.evaluate(() => app.applicationResults.value.length), 0);
    assert.equal(f.acknowledgements.length, 0);
    f.setResultsFailure(false);
    await second.evaluate(() => app.syncApplicationResults());
    assert.deepEqual(f.acknowledgements, [{ reviewedAt: f.results[0].reviewedAt }]);
    f.results[0] = { ...f.results[0], status: "rejected", reviewedAt: "2026-11-17T09:00:00.000Z" };
    assert.equal(await first.evaluate(async () => (await app.syncApplicationResults())[0].status), "rejected");
    assert.equal(f.acknowledgements.length, 1);
  } finally { await f.instance.close(); }
});

test("personal imports play offline, survive server removals and cache cleanup, and collect only unused binaries", browserTest, async () => {
  const f = await fixture();
  try {
    const page = await f.context.newPage(); await page.goto("https://example.test/");
    const bytes = desktop("fflate").zipSync({ "frame_0010.png": f.png, "frame_0002.png": f.png });
    const id = await page.evaluate(async bytes => {
      await app.syncContent("first");
      return app.saveLocalCharacter("", "本地伙伴", "idle", [{ id: "idle", name: "待机", fps: 24, loop: true, file: new File([new Uint8Array(bytes)], "idle.zip") }]);
    }, [...bytes]);
    assert.match(id, /^local_[a-f0-9]{32}$/);
    const downloads = f.downloads.length;
    await page.evaluate(id => app.restoreContent(id), id);
    assert.equal(await page.evaluate(id => app.getActions(id)[0].frames.length, id), 2);
    f.catalog.characters = [];
    await page.evaluate(id => app.syncContent(id), id);
    assert.equal(await page.evaluate(id => app.getCharacters().some(item => item.id === id), id), true);
    await page.evaluate(id => app.clearUnusedContent(id), id);
    await page.reload();
    assert.equal(await page.evaluate(id => app.restoreContent(id), id), true);
    assert.equal(f.downloads.length, downloads);
    const duplicate = await page.evaluate(async id => {
      await app.loadLocalCharacters(); const original = app.localCharacters.value.find(item => item.id === id);
      const bytes = await app.readLocalPack(original.actions[0].sha256);
      return app.saveLocalCharacter("", "第二位", "idle", [{ id: "idle", name: "待机", fps: 24, loop: true, file: new File([bytes], "idle.zip") }]);
    }, id);
    await page.evaluate(id => app.deleteLocalCharacter(id), id);
    assert.equal(await page.evaluate(id => app.restoreContent(id), duplicate), true);
    const hash = await page.evaluate(() => app.localCharacters.value[0].actions[0].sha256);
    await page.evaluate(id => app.deleteLocalCharacter(id), duplicate);
    assert.equal(await page.evaluate(hash => app.readLocalPack(hash), hash), undefined);
    assert.equal(await page.evaluate(id => app.restoreContent(id), duplicate), false);
  } finally { await f.instance.close(); }
});

test("invalid personal artwork never overwrites a saved character", browserTest, async () => {
  const f = await fixture();
  try {
    const page = await f.context.newPage(); await page.goto("https://example.test/");
    const valid = desktop("fflate").zipSync({ "frame.png": f.png });
    const id = await page.evaluate(bytes => app.saveLocalCharacter("", "保留原角色", "idle", [{ id: "idle", name: "待机", fps: 24, loop: true, file: new File([new Uint8Array(bytes)], "idle.zip") }]), [...valid]);
    const wrong = desktop("fflate").zipSync({ "frame.png": Buffer.from("broken") });
    const mixed = desktop("fflate").zipSync({ "frame.png": f.png, "notes.txt": Buffer.from("text") });
    for (const bytes of [wrong, mixed]) {
      assert.match(await page.evaluate(async ({ bytes, id }) => {
        try { await app.saveLocalCharacter(id, "错误素材", "idle", [{ id: "idle", name: "待机", fps: 24, loop: true, file: new File([new Uint8Array(bytes)], "idle.zip") }]); }
        catch (error) { return error.message; }
      }, { bytes: [...bytes], id }), /PNG/);
    }
    assert.equal(await page.evaluate(() => app.localCharacters.value.length), 1);
    assert.equal(await page.evaluate(() => app.localCharacters.value[0].name), "保留原角色");
  } finally { await f.instance.close(); }
});

/** Install synthetic full-resolution actions without using private artwork or production services. */
async function artwork(page, f, id, colors, loop = false, rectangles) {
  const frames = await page.evaluate(([colors, rectangles]) => colors.map((color, index) => {
    const canvas = document.createElement("canvas"); canvas.width = 1024; canvas.height = 1536;
    const ctx = canvas.getContext("2d"); ctx.fillStyle = color; ctx.fillRect(...(rectangles?.[index] ?? [128, 128, 768, 1408]));
    return canvas.toDataURL("image/png").split(",")[1];
  }), [colors, rectangles]);
  const bytes = desktop("fflate").zipSync(Object.fromEntries(frames.map((frame, index) => [`frame_${String(index).padStart(4, "0")}.png`, Buffer.from(frame, "base64")])));
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  f.archives.set(sha256, bytes);
  const action = { id, name: id, fps: 24, loop, sha256, url: `/downloads/content/${sha256}.zip`, frameCount: frames.length };
  const character = f.catalog.characters[0];
  character.actions = character.actions.filter(item => item.id !== id).concat(action);
}

test("real renderer keeps default moving during optional downloads and reuses bounded playback pixels", browserTest, async () => {
  const f = await fixture();
  try {
    const page = await f.context.newPage(); await page.goto("http://localhost/cache");
    await artwork(page, f, "idle", ["#f00000", "#00f000"], true);
    await artwork(page, f, "wave", ["#0000f0", "#f000f0"]);
    let releasePreview;
    const previewWait = new Promise(resolve => { releasePreview = resolve; });
    await page.route("**/content/files/*.png", async route => {
      await previewWait;
      await route.fulfill({ body: f.png, contentType: "image/png" });
    });
    await page.evaluate(() => {
      window.sourceDraws = [];
      const original = CanvasRenderingContext2D.prototype.drawImage;
      CanvasRenderingContext2D.prototype.drawImage = function(source, ...args) {
        if (source instanceof HTMLImageElement) sourceDraws.push({ width: this.canvas.width, height: this.canvas.height });
        return original.call(this, source, ...args);
      };
    });
    await page.evaluate(async () => { await app.syncContent("first"); mountCharacter(); });
    await page.waitForFunction(() => document.querySelector("canvas")?.width === 280 && sourceDraws.length === 2);
    await page.evaluate(() => { syncUpdates.length = 0; });
    releasePreview();
    assert.equal(f.downloads.length, 1);
    let release, started;
    const waiting = new Promise(resolve => { started = resolve; });
    f.setPause(() => { started(); return new Promise(resolve => { release = resolve; }); });
    const loading = page.evaluate(() => app.ensureAction("first", "wave"));
    await waiting;
    const colors = await page.evaluate(async () => {
      const values = new Set();
      for (let index = 0; index < 12; index++) {
        values.add(String(document.querySelector("canvas").getContext("2d").getImageData(140, 150, 1, 1).data));
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      return [...values];
    });
    assert(colors.length >= 2, "default animation must keep moving while the optional pack waits");
    release(); await loading;
    await page.evaluate(() => { viewProps.action = "wave"; viewProps.playback++; viewProps.playOnce = true; });
    await page.waitForFunction(() => viewFinished > 0);
    assert.equal(await page.evaluate(() => viewFailures), 0);
    assert.equal(await page.evaluate(() => sourceDraws.length), 4);
    assert(await page.evaluate(() => sourceDraws.every(size => size.width <= 560 && size.height <= 548)));
    assert.deepEqual(await page.locator("canvas").evaluate(canvas => [canvas.width, canvas.height]), [280, 274]);
    await page.evaluate(() => { viewProps.action = "idle"; viewProps.playback++; viewProps.playOnce = false; });
    await page.waitForFunction(() => document.querySelector("canvas").getContext("2d").getImageData(140, 150, 1, 1).data[2] < 10);
    assert.equal(await page.evaluate(() => app.getActions("first").find(item => item.actionId === "wave").frames.length), 2);
    assert.equal(await page.evaluate(() => sourceDraws.length), 4, "default playback reuses existing scaled pixels");
    f.setPause(undefined);
    await page.evaluate(async () => { await app.ensureAction("first", "wave"); viewProps.action = "wave"; viewProps.playback++; });
    await page.waitForFunction(() => viewFinished > 1);
    assert.equal(await page.evaluate(() => sourceDraws.length), 4, "recent playback keeps its scaled pixels without decoding again");
    assert.equal(f.downloads.length, 2, "returning to the optional action reuses its disk archive");
    assert.deepEqual(await page.evaluate(() => syncUpdates), [], "playing optional actions must not broadcast character synchronization progress");
  } finally { await f.instance.close(); }
});

test("real renderer preserves aligned first-frame pixels across actions with different later poses", browserTest, async () => {
  const f = await fixture();
  try {
    const page = await f.context.newPage(); await page.goto("http://localhost/aligned-actions");
    await artwork(page, f, "idle", ["#f00000"], true);
    await artwork(page, f, "wave", ["#f00000", "#0000f0"], false, [[128, 128, 768, 1408], [128, 0, 896, 1536]]);
    await page.evaluate(() => {
      window.renderedFrames = [];
      const original = CanvasRenderingContext2D.prototype.drawImage;
      CanvasRenderingContext2D.prototype.drawImage = function(source, ...args) {
        const result = original.call(this, source, ...args);
        if (this.canvas.classList.contains("sprite")) renderedFrames.push({ args, pixels: this.canvas.toDataURL() });
        return result;
      };
    });
    await page.evaluate(async () => { await app.syncContent("first"); mountCharacter(); });
    await page.waitForFunction(() => renderedFrames.length === 1);
    await page.evaluate(async () => { await app.ensureAction("first", "wave"); viewProps.action = "wave"; viewProps.playback++; });
    await page.waitForFunction(() => viewFinished > 0);
    const frames = await page.evaluate(() => renderedFrames);
    assert.equal(frames.length, 3);
    assert.deepEqual(frames[1], frames[0], "identical first frames must render at identical size and position");
    assert.deepEqual(frames[2].args, frames[0].args, "extended poses must retain the same canvas transform");
    assert.equal(await page.evaluate(() => viewFailures), 0);
  } finally { await f.instance.close(); }
});

test("downloads enumerate, complete offline actions and remove inactive artwork without changing the current pet", browserTest, async () => {
  const f = await fixture();
  try {
    const page = await f.context.newPage(); await page.goto("http://localhost/downloads");
    await artwork(page, f, "wave", ["#0000f0"]);
    await page.evaluate(async () => { await app.syncContent("second"); await app.savePetState({ characterId: "second" }); });
    const before = f.downloads.length;
    assert.equal((await page.evaluate(() => app.getCharacterDownloads())).first.ready, false);
    await page.evaluate(() => app.downloadCharacter("first"));
    assert.equal(f.downloads.length, before + 2);
    assert.deepEqual((await page.evaluate(() => app.getCharacterDownloads())).first, { cached: 2, total: 2, ready: true });
    assert.equal(await page.evaluate(() => app.getActions("second")[0].frames.length), 1);
    await page.route("**/api/**", route => route.abort("internetdisconnected"));
    assert.equal(await page.evaluate(() => app.restoreContent("first")), true);
    await page.evaluate(() => app.ensureAction("first", "wave"));
    assert.equal(f.downloads.length, before + 2);
    assert.match(await page.evaluate(async () => { try { await app.removeCharacterDownload("second"); return ""; } catch (error) { return error.message; } }), /先切换/);
    await page.evaluate(async () => { await app.restoreContent("second"); await app.removeCharacterDownload("first"); });
    assert.equal((await page.evaluate(() => app.getCharacterDownloads())).first.ready, false);
    assert.equal((await page.evaluate(() => app.getCharacterDownloads())).second.ready, true);
    assert.equal(await page.evaluate(async () => (await app.loadPetState()).characterId), "second");
  } finally { await f.instance.close(); }
});

test("removing a download preserves another character's last complete shared archive during an update", browserTest, async () => {
  const f = await fixture();
  try {
    const page = await f.context.newPage(); await page.goto("http://localhost/downloads");
    await page.evaluate(async () => { await app.syncContent("first"); await app.savePetState({ characterId: "first" }); });
    const original = structuredClone(f.catalog.characters[0].actions[0]);
    f.catalog.characters[0].actions[0] = structuredClone(f.catalog.characters[1].actions[0]);
    f.catalog.characters[1].actions[0] = original;
    f.catalog.revision = "new-default-not-yet-downloaded";
    await page.evaluate(() => app.syncContent(""));
    await page.evaluate(() => app.removeCharacterDownload("second"));
    await page.route("**/api/**", route => route.abort("internetdisconnected"));
    await page.reload();
    assert.equal(await page.evaluate(() => app.restoreContent("first")), true);
    assert.equal(await page.evaluate(() => app.getActions("first")[0].frames.length), 1);
  } finally { await f.instance.close(); }
});

test("failed optional rendering leaves default pixels visible and later requests can recover", browserTest, async () => {
  const f = await fixture();
  try {
    const page = await f.context.newPage(); await page.goto("http://localhost/cache");
    await artwork(page, f, "idle", ["#f00000", "#00f000"], true);
    await artwork(page, f, "wave", ["#0000f0"]);
    await page.evaluate(async () => { await app.syncContent("first"); mountCharacter(); });
    await page.waitForFunction(() => document.querySelector("canvas")?.width === 280);
    await page.evaluate(async () => {
      await app.ensureAction("first", "wave");
      app.getActions("first").find(item => item.actionId === "wave").frames.forEach(URL.revokeObjectURL);
      viewProps.action = "wave"; viewProps.playback++;
    });
    await page.waitForFunction(() => viewFailures === 1);
    assert.equal(await page.locator("canvas").evaluate(canvas => canvas.getContext("2d").getImageData(140, 150, 1, 1).data[3]), 255);
    await page.evaluate(() => { viewProps.action = "idle"; viewProps.playback++; });
    await page.waitForFunction(() => app.getActions("first").find(item => item.actionId === "wave").frames.length === 0);
    await page.evaluate(async () => { await app.ensureAction("first", "wave"); viewProps.action = "wave"; viewProps.playback++; });
    await page.waitForFunction(() => viewFinished === 1);
    assert.equal(await page.evaluate(() => viewFailures), 1);
  } finally { await f.instance.close(); }
});

test("cache cleanup preserves current shared artwork, settings and identities across offline restart", browserTest, async () => {
  const f = await fixture();
  try {
    const page = await f.context.newPage();
    await page.goto("http://localhost/cache");
    await page.evaluate(async () => { await app.syncContent("first"); await app.syncContent("second"); await app.savePetState({ characterId: "second", ownerName: "unchanged", scale: 1.4 }); });
    const before = await page.evaluate(async () => ({ usage: await app.getContentCacheUsage("second"), user: await app.loadDesktopUser(), installation: await app.ensureInstallId(), state: await app.loadPetState() }));
    assert(before.usage.unusedBytes > 0);
    assert.equal(before.usage.totalBytes, before.usage.currentBytes + before.usage.unusedBytes);
    assert.equal(await page.evaluate(() => app.clearUnusedContent("second")), before.usage.unusedBytes);
    assert.equal((await page.evaluate(() => app.getContentCacheUsage("second"))).unusedBytes, 0);
    await page.reload();
    assert.equal(await page.evaluate(() => app.restoreContent("second")), true);
    assert.equal(await page.evaluate(() => app.getActions("second")[0].frames.length), 1);
    assert.equal(await page.evaluate(() => app.restoreContent("first")), false);
    assert.deepEqual(await page.evaluate(() => app.loadDesktopUser()), before.user);
    assert.equal(await page.evaluate(() => app.ensureInstallId()), before.installation);
    assert.deepEqual(await page.evaluate(() => app.loadPetState()), before.state);
    await page.evaluate(() => app.syncContent("first"));
    assert.equal(f.downloads.length, 3);
    const first = f.catalog.characters[0];
    f.catalog.characters[1].actions[0] = structuredClone(first.actions[0]);
    f.catalog.revision = "shared-artwork";
    await page.evaluate(() => app.syncContent("second"));
    await page.evaluate(() => app.clearUnusedContent("second"));
    assert.equal((await page.evaluate(() => app.getContentCacheUsage("first"))).currentBytes, (await page.evaluate(() => app.getContentCacheUsage("second"))).currentBytes);
    await page.reload();
    assert.equal(await page.evaluate(() => app.restoreContent("first")), true);
  } finally { await f.instance.close(); }
});

test("forced redownload bypasses cache, replaces damaged archives and retains offline resources on network failure", browserTest, async () => {
  const f = await fixture();
  try {
    const page = await f.context.newPage();
    await page.goto("http://localhost/cache");
    await page.evaluate(() => app.syncContent("first"));
    await page.evaluate(() => app.syncContent("first"));
    assert.equal(f.downloads.length, 1);
    const firstRevision = await page.evaluate(() => app.contentRevision.value);
    await page.evaluate(() => app.syncContent("first", true));
    assert.equal(f.downloads.length, 2);
    assert.notEqual(await page.evaluate(() => app.contentRevision.value), firstRevision);
    f.setFailure(true);
    assert.match(await page.evaluate(() => app.syncContent("first", true).catch(error => error.message)), /资源下载失败/);
    await page.reload();
    assert.equal(await page.evaluate(() => app.restoreContent("first")), true);
    const hash = f.catalog.characters[0].actions[0].sha256;
    await page.evaluate(async (hash) => {
      const db = await new Promise(resolve => { const request = indexedDB.open("twogether-content"); request.onsuccess = () => resolve(request.result); });
      await new Promise(resolve => { const tx = db.transaction("packs", "readwrite"); tx.objectStore("packs").put(new ArrayBuffer(3), hash); tx.oncomplete = resolve; });
      db.close();
    }, hash);
    f.setFailure(false);
    await page.evaluate(() => app.syncContent("first", true));
    await page.reload();
    assert.equal(await page.evaluate(() => app.restoreContent("first")), true);
    const allBytes = (await page.evaluate(() => app.getContentCacheUsage(""))).totalBytes;
    assert(allBytes > 0);
    assert.equal(await page.evaluate(() => app.clearUnusedContent("")), allBytes);
    assert.deepEqual(await page.evaluate(() => app.getContentCacheUsage("")), { totalBytes: 0, currentBytes: 0, unusedBytes: 0 });
    await page.reload();
    assert.equal(await page.evaluate(() => app.restoreContent("first")), false);
    f.catalog.revision = "revoked";
    f.catalog.characters = [];
    await page.evaluate(() => app.syncContent("first", true));
    assert.deepEqual(await page.evaluate(() => app.getCharacters()), []);
  } finally { await f.instance.close(); }
});

test("shared web locks serialize downloads with cleanup from the second desktop window", browserTest, async () => {
  const f = await fixture();
  try {
    const first = await f.context.newPage(), second = await f.context.newPage();
    await first.goto("http://localhost/cache");
    await second.goto("http://localhost/cache");
    let release, started;
    const waiting = new Promise(resolve => { started = resolve; });
    f.setPause(() => { started(); return new Promise(resolve => { release = resolve; }); });
    const syncing = first.evaluate(() => app.syncContent("first"));
    await waiting;
    await second.evaluate(() => { window.cleaned = false; window.cleaning = app.clearUnusedContent("first").then(() => { window.cleaned = true; }); });
    assert.equal(await second.evaluate(() => window.cleaned), false);
    release();
    await syncing;
    await second.evaluate(() => window.cleaning);
    assert((await second.evaluate(() => app.getContentCacheUsage("first"))).currentBytes > 0);
    await second.reload();
    assert.equal(await second.evaluate(() => app.restoreContent("first")), true);
    const revision = await second.evaluate(() => app.contentRevision.value);
    assert.equal(await second.evaluate(() => app.restoreContent("first", true)), true);
    assert.notEqual(await second.evaluate(() => app.contentRevision.value), revision);
  } finally { await f.instance.close(); }
});

test("a newer catalog in the panel cannot discard the last complete character before its new download succeeds", browserTest, async () => {
  const f = await fixture();
  try {
    const pet = await f.context.newPage(), panel = await f.context.newPage();
    await pet.goto("http://localhost/cache");
    await panel.goto("http://localhost/cache");
    await pet.evaluate(() => app.syncContent("first"));
    const before = await pet.evaluate(() => app.getContentCacheUsage("first"));
    f.catalog.characters[0].actions[0] = structuredClone(f.catalog.characters[1].actions[0]);
    f.catalog.revision = "updated-but-not-downloaded";
    await panel.evaluate(() => app.syncContent(""));
    f.setFailure(true);
    assert.match(await pet.evaluate(() => app.syncContent("first").catch(error => error.message)), /资源下载失败/);
    assert.equal(await panel.evaluate(() => app.clearUnusedContent("first")), 0);
    await pet.reload();
    assert.equal(await pet.evaluate(() => app.restoreContent("first")), true);
    assert((await pet.evaluate(() => app.getContentCacheUsage("first"))).currentBytes >= before.currentBytes);
    f.catalog.characters = [];
    f.catalog.revision = "access-revoked";
    await panel.evaluate(() => app.syncContent(""));
    await pet.reload();
    assert.equal(await pet.evaluate(() => app.restoreContent("first")), false);
  } finally { await f.instance.close(); }
});

test("test and production profiles isolate cached characters, identity, mail, settings and installation IDs", browserTest, async () => {
  const f = await fixture();
  try {
    const production = await f.context.newPage(), development = await f.context.newPage();
    await production.goto("http://localhost/cache");
    await development.goto("http://localhost/cache?test");
    await production.evaluate(async () => { await app.savePetState({ ownerName: "Production" }); await app.addMail("production mail"); await app.syncContent("first"); });
    await production.waitForFunction(() => app.getCharacters().find(item => item.id === "second")?.preview?.startsWith("blob:"));
    const original = await production.evaluate(async () => ({ user: await app.loadDesktopUser(), installation: await app.ensureInstallId(), usage: await app.getContentCacheUsage("first") }));
    assert.equal(await development.evaluate(async () => (await app.loadPetState()).ownerName), "");
    assert.deepEqual(await development.evaluate(() => app.loadMails()), []);
    assert.equal(await development.evaluate(() => app.restoreContent("first")), false);
    assert.notEqual(await development.evaluate(async () => (await app.loadDesktopUser()).token), original.user.token);
    assert.notEqual(await development.evaluate(() => app.ensureInstallId()), original.installation);
    await development.evaluate(async () => { await app.savePetState({ ownerName: "Test" }); await app.addMail("test mail"); await app.syncContent("second"); await app.clearUnusedContent(""); });
    assert.deepEqual(await production.evaluate(() => app.getContentCacheUsage("first")), original.usage);
    assert.equal(await production.evaluate(async () => (await app.loadPetState()).ownerName), "Production");
    assert.equal(await production.evaluate(async () => (await app.loadMails())[0].text), "production mail");
    await production.reload();
    assert.equal(await production.evaluate(() => app.restoreContent("first")), true);
  } finally { await f.instance.close(); }
});

test("desktop identity migrates from IndexedDB and survives WebView database loss", browserTest, async () => {
  const f = await fixture();
  try {
    const page = await f.context.newPage();
    await page.goto("http://localhost/cache");
    const legacyToken = "tg_" + "ab".repeat(32);
    await page.evaluate(async (token) => {
      localStorage.removeItem("pet-settings.json");
      await new Promise((resolve, reject) => {
        const wipe = indexedDB.deleteDatabase("twogether-user");
        wipe.onsuccess = () => resolve();
        wipe.onerror = () => reject(wipe.error);
        wipe.onblocked = () => resolve();
      });
      await new Promise((resolve, reject) => {
        const request = indexedDB.open("twogether-user", 1);
        request.onupgradeneeded = () => request.result.createObjectStore("identity");
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction("identity", "readwrite");
          tx.objectStore("identity").put({ token, code: "LEGACY01", nickname: "旧身份", enabled: true }, location.origin + "/api/v1");
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onerror = () => reject(tx.error);
        };
        request.onerror = () => reject(request.error);
      });
    }, legacyToken);
    await page.reload();
    const migrated = await page.evaluate(() => app.loadDesktopUser());
    assert.equal(migrated.token, legacyToken);
    assert.equal(migrated.code, "LEGACY01");
    await page.evaluate(async () => {
      await new Promise((resolve, reject) => {
        const wipe = indexedDB.deleteDatabase("twogether-user");
        wipe.onsuccess = () => resolve();
        wipe.onerror = () => reject(wipe.error);
        wipe.onblocked = () => resolve();
      });
    });
    await page.reload();
    assert.deepEqual(await page.evaluate(() => app.loadDesktopUser()), migrated);
  } finally { await f.instance.close(); }
});
