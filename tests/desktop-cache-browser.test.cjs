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
  const archives = new Map(), downloads = [];
  const catalog = { revision: "initial", characters: ["first", "second"].map((id) => {
    const bytes = desktop("fflate").zipSync({ "frame_0000.png": png, "name.txt": Buffer.from(id) });
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    archives.set(sha256, bytes);
    return { id, name: id, restricted: true, actions: [{ id: "idle", name: "Idle", fps: 24, loop: true, sha256, url: `/downloads/content/${sha256}.zip`, frameCount: 1 }] };
  }) };
  let failDownload = false, pauseDownload;
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/v1/desktop-user/session") return route.fulfill({ json: { data: { code: "fixture-code", nickname: "fixture-name", enabled: true } } });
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
  for (const name of ["api/client", "character/animations", "character/content", "desktop/user", "desktop/storage", "desktop/reminders", "desktop/quiet-hours", "desktop/inbox-mail"]) {
    const source = fs.readFileSync(path.join(root, "apps/desktop/src", name + ".ts"), "utf8").replaceAll("import.meta.env", "environment");
    modules[name] = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  }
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
    window.app = Object.assign({}, ...["api/client", "character/content", "character/animations", "desktop/user", "desktop/storage", "desktop/inbox-mail"].map(load));
  ` });
  return { instance, context, catalog, downloads, png, setFailure(value) { failDownload = value; }, setPause(value) { pauseDownload = value; } };
}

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
