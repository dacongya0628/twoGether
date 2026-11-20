const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const { createHash, webcrypto } = require("node:crypto");
const desktop = path.resolve(__dirname, "../apps/desktop");
const ts = createRequire(path.join(desktop, "package.json"))("typescript");

// Exercise the real download and integrity checks without browser cache dependencies.
function fixture(website, api) {
  const requests = [];
  const bytes = Buffer.from("resource archive");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const action = { sha256, url: `/downloads/content/${sha256}.zip` };
  const source = fs.readFileSync(path.join(desktop, "src/character/content.ts"), "utf8").replaceAll("import.meta.env", "environment");
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const exports = {};
  vm.runInNewContext(code + "\nread = async () => undefined; write = async () => {}; exports.fetchPack = fetchPack;", {
    exports, environment: { VITE_SAY_PAGE_URL: website }, URL, AbortSignal, crypto: webcrypto, Uint8Array, Blob,
    require: name => name === "../api/client" ? { apiBaseUrl: () => api } : name === "../desktop/user" ? { desktopHeaders: async () => ({ Authorization: "Bearer test-installation" }) } : name === "vue" ? createRequire(path.join(desktop, "package.json"))("vue") : {},
    fetch: async url => { requests.push(url.href); return new Response(bytes); },
  });
  return { requests, action, fetchPack: exports.fetchPack };
}

test("resource archives use the website port when the API runs on a separate port", async () => {
  const f = fixture("http://127.0.0.1:5926", "http://127.0.0.1:9424/api/v1");
  await f.fetchPack(f.action);
  assert.equal(f.requests[0], "http://127.0.0.1:5926" + f.action.url);
  await assert.rejects(f.fetchPack({ ...f.action, sha256: "0".repeat(64) }), /资源完整性校验失败/);
});

test("resource archives retain the API origin fallback without a website override", async () => {
  const f = fixture(undefined, "https://twogether.dacongya.cn/api/v1");
  await f.fetchPack(f.action);
  assert.equal(f.requests[0], "https://twogether.dacongya.cn" + f.action.url);
});

// Exercise selection, caching and rollback with real archive and integrity checks.
function selectionFixture() {
  const local = createRequire(path.join(desktop, "package.json"));
  const { zipSync, unzip } = local("fflate");
  const cache = { packs: new Map(), settings: new Map() };
  const requests = [];
  const requestHeaders = [];
  const archives = new Map();
  const catalog = { revision: "v1", characters: ["male", "female"].map((id, index) => {
    const bytes = zipSync({ "frame_0000.png": new Uint8Array([index + 1]) });
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const url = `/downloads/content/${sha256}.zip`;
    archives.set(url, bytes);
    return { id, name: id, actions: [{ id: "idle", name: "Idle", fps: 24, loop: true, sha256, url, frameCount: 1 }] };
  }) };
  const modules = {};
  const compile = source => ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  vm.runInNewContext(compile(fs.readFileSync(path.join(desktop, "src/character/animations.ts"), "utf8")), {
    exports: modules, require: name => local(name),
  });
  const exports = {};
  let objectId = 0;
  let offline = false;
  const revoked = [], streams = [], retryTimers = new Map(), checkTimers = new Map();
  let timerId = 0;
  let decodes = 0;
  class ResourceURL extends URL {
    static createObjectURL() { return `blob:test-${++objectId}`; }
    static revokeObjectURL(url) { revoked.push(url); }
  }
  class Image {
    naturalWidth = 32;
    naturalHeight = 32;
    async decode() { decodes++; }
  }
  class EventSource {
    constructor(url) { this.url = url; streams.push(this); }
    close() { this.closed = true; }
  }
  const source = fs.readFileSync(path.join(desktop, "src/character/content.ts"), "utf8").replaceAll("import.meta.env", "environment");
  vm.runInNewContext(compile(source) + "\nread = cacheRead; write = cacheWrite;", {
    exports, environment: {}, URL: ResourceURL, Image, Blob, Uint8Array, AbortSignal, EventSource, crypto: webcrypto,
    setTimeout: (callback, delay) => { retryTimers.set(++timerId, { callback, delay }); return timerId; },
    clearTimeout: id => retryTimers.delete(id),
    setInterval: (callback, delay) => { checkTimers.set(++timerId, { callback, delay }); return timerId; },
    clearInterval: id => checkTimers.delete(id),
    cacheRead: async (store, key) => cache[store].get(key),
    cacheWrite: async (store, key, value) => { cache[store].set(key, structuredClone(value)); },
    require: name => name === "./local-characters" ? { loadLocalCharacters: async () => [] } : name === "../api/client" ? { apiBaseUrl: () => "https://example.test/api/v1" } : name === "../desktop/user" ? { connectDesktopUser: async () => {}, desktopHeaders: async () => ({ Authorization: "Bearer test-installation" }) } : name === "./animations" ? modules : name === "vue" ? local("vue") : { unzip },
    fetch: async (url, options) => {
      requests.push(String(url));
      requestHeaders.push(options?.headers);
      if (offline) throw new Error("offline");
      if (String(url).endsWith("/content/catalog")) return Response.json({ data: catalog });
      if (String(url).includes("/content/files/") && String(url).endsWith(".png")) return new Response(new Uint8Array([1, 2, 3]), { headers: { "Content-Type": "image/png" } });
      const bytes = archives.get(new URL(url).pathname);
      return bytes ? new Response(bytes) : new Response(null, { status: 404 });
    },
  });
  const progress = [];
  local("vue").watch(exports.contentProgress, value => progress.push(value ? { ...value } : null), { flush: "sync" });
  return { ...exports, ...modules, catalog, cache, archives, requests, requestHeaders, revoked, streams, retryTimers, checkTimers, progress, decodes: () => decodes, setOffline: value => { offline = value; } };
}

test("published changes outside the selected role retain an offline notice until acknowledged", async () => {
  const f = selectionFixture();
  await f.syncContent("male");
  assert.equal(f.contentNotice.value, null);
  const action = { ...f.catalog.characters[1].actions[0], id: "wave", name: "Wave" };
  f.catalog.characters[1].actions.push(action); f.catalog.revision = "v2";
  await f.syncContent("male");
  assert.equal(f.contentNotice.value.id, "v2");
  assert(!f.requests.some(url => url.endsWith(action.url)));
  f.contentNotice.value = null;
  f.setOffline(true); await f.restoreContent("male");
  assert.equal(f.contentNotice.value.id, "v2");
  await f.dismissContentNotice();
  await f.restoreContent("male");
  assert.equal(f.contentNotice.value, null);
  f.setOffline(false); await f.syncContent("male");
  assert.equal(f.contentNotice.value, null);
  f.catalog.revision = "unrelated-revision";
  await f.syncContent("male");
  assert.equal(f.contentNotice.value, null);
  f.contentNotice.value = { id: "old-notice", text: "Older update" };
  f.cache.settings.set("contentNotice", { id: "newer-notice", text: "New update" });
  await f.dismissContentNotice();
  assert.equal(f.contentNotice.value.id, "newer-notice");
});

test("missed pushes are recovered by the minute check without redownloading unchanged artwork", async () => {
  const f = selectionFixture();
  await f.syncContent("male");
  const close = f.subscribeContent(() => f.syncContent("male"));
  const timer = [...f.checkTimers.values()][0];
  assert.equal(timer.delay, 60_000);
  const packs = () => f.requests.filter(url => url.endsWith(".zip")).length;
  const initial = packs();
  timer.callback(); await new Promise(setImmediate);
  assert.equal(packs(), initial); assert.equal(f.contentNotice.value, null);
  f.catalog.characters[0].actions.push({ ...f.catalog.characters[0].actions[0], id: "wave", name: "Wave" });
  f.catalog.revision = "missed-push";
  timer.callback(); await new Promise(setImmediate);
  assert.equal(f.getActions("male").length, 2);
  assert.equal(f.contentNotice.value.id, "missed-push");
  assert.equal(packs(), initial);
  close(); assert.equal(f.checkTimers.size, 0); assert.equal(f.retryTimers.size, 0);
});

test("authorized private resources and previews send credentials and remain usable offline", async () => {
  const f = selectionFixture();
  f.catalog.characters[0].restricted = true;
  await f.syncContent("male");
  assert(f.requestHeaders.every(headers => headers.Authorization === "Bearer test-installation"));
  assert(f.requests.some(url => url.includes("/content/files/") && url.endsWith(".png")));
  assert(f.requests.every(url => !url.includes("test-installation")));
  assert(f.getCharacters()[0].preview.startsWith("blob:"));
  f.setOffline(true);
  assert.equal(await f.restoreContent("male"), true);
  assert.equal(f.getActions("male")[0].frames.length, 1);
});

test("revoked selections cannot return through offline fallback when another download fails", async () => {
  const f = selectionFixture();
  await f.syncContent("male");
  f.catalog.revision = "revoked";
  f.catalog.characters = f.catalog.characters.filter(character => character.id !== "male");
  f.archives.delete(f.catalog.characters[0].actions[0].url);
  await assert.rejects(f.syncContent("female"), /资源下载失败/);
  assert.equal(f.getActions("male").length, 0);
  f.setOffline(true);
  assert.equal(await f.restoreContent("male"), false);
  assert(!f.cache.settings.get("catalog").characters.some(character => character.id === "male"));
});

test("streaming downloads report received bytes without requiring a content-length header", async () => {
  const f = fixture(undefined, "https://example.test/api/v1");
  const received = [];
  const bytes = await f.fetchPack(f.action, (loaded, total) => received.push({ loaded, total }));
  assert.equal(received.at(-1).loaded, bytes.byteLength);
  assert.equal(received.at(-1).total, 0);
});

test("synchronization exposes download, unpack and validation progress then clears on success and failure", async () => {
  const f = selectionFixture();
  await f.syncContent("male");
  const progress = f.progress.filter(Boolean);
  assert.match(progress[0].detail, /角色目录/);
  assert.ok(progress.some(item => /正在下载/.test(item.detail) && /MB/.test(item.detail)));
  assert.ok(progress.some(item => /正在解压/.test(item.detail)));
  assert.ok(progress.some(item => /正在校验/.test(item.detail)));
  assert.equal(progress.at(-1).completed, 1);
  assert.equal(progress.at(-1).total, 1);
  assert.ok(progress.every((item, index) => !index || item.percent >= progress[index - 1].percent));
  assert.equal(f.contentProgress.value, null);
  f.archives.delete(f.catalog.characters[1].actions[0].url);
  await assert.rejects(f.syncContent("female"), /资源下载失败/);
  assert.equal(f.contentProgress.value, null);
  assert.equal(f.getActions("male")[0].frames.length, 1);
});

test("synchronizing one character retains every choice without downloading other characters", async () => {
  const f = selectionFixture();
  f.archives.delete(f.catalog.characters[1].actions[0].url);
  await f.syncContent("male");
  assert.deepEqual(Array.from(f.getCharacters(), item => item.id), ["male", "female"]);
  assert.equal(f.getActions("male")[0].frames.length, 1);
  assert.equal(f.getActions("female")[0].frames.length, 0);
  assert.equal(f.requests.filter(url => url.includes("/downloads/")).length, 1);
});

test("switching characters at the same revision loads only the new selection and reuses cached archives", async () => {
  const f = selectionFixture();
  await f.syncContent("male");
  const firstRevision = f.contentRevision.value;
  await f.syncContent("female");
  assert.notEqual(f.contentRevision.value, firstRevision);
  assert.equal(f.getActions("female")[0].frames.length, 1);
  assert.equal(f.getActions("male")[0].frames.length, 0);
  await f.syncContent("male");
  assert.equal(f.requests.filter(url => url.includes("/downloads/")).length, 2);
});

test("failed selection preserves the working character and cached selections restore offline", async () => {
  const f = selectionFixture();
  await f.syncContent("male");
  const revision = f.contentRevision.value;
  const female = f.catalog.characters[1].actions[0];
  const archive = f.archives.get(female.url);
  f.archives.delete(female.url);
  await assert.rejects(f.syncContent("female"), /资源下载失败/);
  assert.equal(f.contentRevision.value, revision);
  assert.equal(f.getActions("male")[0].frames.length, 1);
  assert.equal(await f.restoreContent("female"), false);
  f.archives.set(female.url, archive);
  await f.syncContent("female");
  f.setOffline(true);
  assert.equal(await f.restoreContent("male"), true);
  assert.equal(f.getActions("male")[0].frames.length, 1);
  assert.equal(await f.restoreContent("female"), true);
  assert.equal(f.getActions("female")[0].frames.length, 1);
});

test("concurrent checks deduplicate the same selection and complete a different selection afterward", async () => {
  const f = selectionFixture();
  const first = f.syncContent("male");
  assert.equal(f.syncContent("male"), first);
  await Promise.all([first, f.syncContent("female")]);
  assert.equal(f.getActions("female")[0].frames.length, 1);
  assert.equal(f.requests.filter(url => url.includes("/downloads/")).length, 2);
});

test("a removed selection and an empty catalog never automatically download another character", async () => {
  const f = selectionFixture();
  await f.syncContent("deleted");
  assert.equal(f.getActions("male")[0].frames.length, 0);
  assert.equal(f.requests.filter(url => url.includes("/downloads/")).length, 0);
  f.catalog.revision = "v2";
  f.catalog.characters = [];
  await f.syncContent("male");
  assert.equal(f.getCharacters().length, 0);
  assert.equal(f.requests.filter(url => url.includes("/downloads/")).length, 0);
});

test("an unselected character exposes its default-action first frame without a preview field or archive download", async () => {
  const f = selectionFixture();
  const character = f.catalog.characters[0];
  character.actions[0].id = "rest";
  character.defaultActionId = "rest";
  await f.syncContent("");
  assert.equal(f.getCharacters()[0].preview, `https://example.test/downloads/content/${character.actions[0].sha256}.png`);
  assert.equal(f.getActions(character.id)[0].frames.length, 0);
  assert.equal(f.requests.filter(url => url.includes("/downloads/")).length, 0);
});

test("publishing another character preserves selected frames and does not decode or download them again", async () => {
  const f = selectionFixture();
  await f.syncContent("male");
  const frames = f.getActions("male")[0].frames;
  const revision = f.contentRevision.value;
  const decodes = f.decodes();
  f.catalog.revision = "v2";
  f.catalog.characters[1].name = "Renamed";
  await f.syncContent("male");
  assert.equal(f.contentRevision.value, revision);
  assert.equal(f.getActions("male")[0].frames, frames);
  assert.equal(f.decodes(), decodes);
  assert.equal(f.revoked.length, 0);
  assert.equal(f.requests.filter(url => url.includes("/downloads/")).length, 1);
  f.catalog.revision = "v3";
  f.catalog.characters[0].actions[0].fps = 30;
  await f.syncContent("male");
  assert.notEqual(f.contentRevision.value, revision);
  assert.equal(f.getActions("male")[0].fps, 30);
  assert.equal(f.getActions("male")[0].frames, frames);
});

test("unavailable optional actions do not block updates or revoke working default frames", async () => {
  const f = selectionFixture();
  await f.syncContent("male");
  const frames = f.getActions("male")[0].frames;
  f.catalog.revision = "v2";
  f.catalog.characters[0].actions.push({ ...f.catalog.characters[0].actions[0], id: "missing", sha256: "0".repeat(64), url: `/downloads/content/${"0".repeat(64)}.zip` });
  await f.syncContent("male");
  await assert.rejects(f.ensureAction("male", "missing"), /资源下载失败/);
  assert.equal(f.getActions("male")[0].frames, frames);
  assert.equal(f.revoked.length, 0);
  assert.equal(f.contentProgress.value, null);
});

// Build distinct optional packs and test the actual on-demand resource lifecycle.
function addAction(f, id, value = 3) {
  const bytes = createRequire(path.join(desktop, "package.json"))("fflate").zipSync({ "frame_0000.png": new Uint8Array([value]) });
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const action = { id, name: id, fps: 24, loop: false, sha256, url: `/downloads/content/${sha256}.zip`, frameCount: 1 };
  f.catalog.characters[0].actions.push(action);
  f.archives.set(action.url, bytes);
  return action;
}

test("default priority leaves optional packs untouched, deduplicates demand and restores cached actions offline", async () => {
  const f = selectionFixture();
  addAction(f, "wave");
  addAction(f, "jump", 4);
  await f.syncContent("male");
  assert.equal(f.requests.filter(url => url.endsWith(".zip")).length, 1);
  assert.equal(f.getActions("male").find(item => item.actionId === "wave").frames.length, 0);
  const first = f.ensureAction("male", "wave");
  assert.equal(f.ensureAction("male", "wave"), first);
  await first;
  assert.equal(f.requests.filter(url => url.endsWith(".zip")).length, 2);
  const waveFrames = f.getActions("male").find(item => item.actionId === "wave").frames;
  f.catalog.revision = "unrelated-update";
  await f.syncContent("male");
  assert.equal(f.getActions("male").find(item => item.actionId === "wave").frames, waveFrames);
  assert.equal(f.revoked.length, 0);
  f.releaseActionFrames("male", "wave");
  f.releaseActionFrames("male", "idle");
  assert(!waveFrames.some(url => f.revoked.includes(url)));
  f.setOffline(true);
  await f.ensureAction("male", "wave");
  assert.equal(f.getActions("male").find(item => item.actionId === "wave").frames.length, 1);
  const defaultFrames = f.getActions("male")[0].frames;
  await assert.rejects(f.ensureAction("male", "jump"), /offline/);
  assert.equal(f.getActions("male")[0].frames, defaultFrames);
  assert(!defaultFrames.some(url => f.revoked.includes(url)));
});

test("optional actions never report or clear character synchronization progress", async () => {
  const f = selectionFixture();
  addAction(f, "wave");
  addAction(f, "jump", 4);
  await f.syncContent("male");
  assert(f.progress.some(value => value?.detail.includes("正在解压")), "character synchronization keeps its progress");
  f.progress.length = 0;
  await f.ensureAction("male", "wave");
  const decodes = f.decodes();
  const requests = f.requests.length;
  f.releaseActionFrames("male", "wave");
  f.releaseActionFrames("male", "idle");
  await f.ensureAction("male", "wave");
  assert.equal(f.decodes(), decodes, "recent interactions reuse verified frames");
  f.invalidateActionFrames("male", "wave");
  await f.ensureAction("male", "wave");
  assert.equal(f.decodes(), decodes + 1, "evicted frames are prepared again from disk");
  assert.equal(f.requests.length, requests, "cached artwork is not downloaded again");
  f.setOffline(true);
  await assert.rejects(f.ensureAction("male", "jump"), /offline/);
  assert.equal(f.contentProgress.value, null);
  assert.deepEqual(f.progress, [], "first load, cache reuse, eviction and failure stay out of sync progress");
  const progress = { characterId: "male", completed: 0, total: 0, percent: 0, detail: "Pending synchronization" };
  f.contentProgress.value = progress;
  f.invalidateActionFrames("male", "wave");
  await f.ensureAction("male", "wave");
  assert.equal(f.contentProgress.value, progress, "interaction must not clear another operation's progress");
});

test("two recent optional actions reuse verified frames, oldest is evicted and removed actions cannot reload", async () => {
  const f = selectionFixture();
  addAction(f, "wave");
  addAction(f, "jump", 4);
  addAction(f, "dance", 5);
  await f.syncContent("male");
  await f.ensureAction("male", "wave");
  const wave = f.getActions("male").find(item => item.actionId === "wave");
  f.releaseActionFrames("male", "wave");
  await f.ensureAction("male", "jump");
  f.releaseActionFrames("male", "jump");
  assert.equal(wave.frames.length, 1);
  const decodes = f.decodes();
  await f.ensureAction("male", "wave");
  assert.equal(f.decodes(), decodes);
  await f.ensureAction("male", "dance");
  f.releaseActionFrames("male", "dance");
  assert.equal(wave.frames.length, 0);
  assert(f.getActions("male").find(item => item.actionId === "jump").frames.length > 0);
  assert.equal(f.cache.packs.size, 4);
  const downloads = f.requests.length;
  await f.ensureAction("male", "wave");
  assert.equal(f.requests.length, downloads);
  f.catalog.characters[0].actions = f.catalog.characters[0].actions.filter(item => item.id !== "wave");
  f.catalog.revision = "wave-removed";
  await f.syncContent("male");
  await assert.rejects(f.ensureAction("male", "wave"), /已下架/);
  await assert.rejects(f.ensureAction("female", "idle"), /角色已切换/);
});

test("invalid optional frames fail independently and a repaired pack can be retried", async () => {
  const f = selectionFixture();
  const wave = addAction(f, "wave");
  wave.frameCount = 2;
  await f.syncContent("male");
  const before = f.getActions("male")[0].frames;
  await assert.rejects(f.ensureAction("male", "wave"), /帧数/);
  assert.equal(f.getActions("male")[0].frames, before);
  assert.equal(f.getActions("male").find(item => item.actionId === "wave").frames.length, 0);
  f.catalog.characters[0].actions.find(item => item.id === "wave").frameCount = 1;
  f.catalog.revision = "repaired";
  await f.syncContent("male");
  await f.ensureAction("male", "wave");
  assert.equal(f.getActions("male").find(item => item.actionId === "wave").frames.length, 1);
});

test("SSE serializes publications, deduplicates reconnects and retries failed synchronization", async () => {
  const f = selectionFixture();
  let checks = 0, release;
  const close = f.subscribeContent(async () => {
    checks++;
    if (checks === 1) await new Promise((resolve) => { release = resolve; });
    if (checks === 3) throw new Error("offline");
  });
  const source = f.streams[0];
  assert(source.url.endsWith("/content/events"));
  const send = (revision) => source.onmessage({ data: JSON.stringify({ revision }) });
  send("v1"); send("v2"); send("v2");
  await new Promise(setImmediate);
  assert.equal(checks, 1);
  release();
  await new Promise(setImmediate);
  assert.equal(checks, 2);
  send("v3");
  await new Promise(setImmediate);
  send("v3");
  await new Promise(setImmediate);
  assert.equal(checks, 4);
  source.onmessage({ data: "invalid JSON" });
  close(); send("v4");
  await new Promise(setImmediate);
  assert.equal(checks, 4);
  assert.equal(source.closed, true);
});

test("resource failures retry without another SSE event, back off, and stop after closing", async () => {
  const f = selectionFixture();
  let attempts = 0;
  const close = f.subscribeContent(async () => {
    attempts++;
    if (attempts < 3) throw new Error("resource unavailable");
  });
  f.streams[0].onmessage({ data: JSON.stringify({ revision: "v1" }) });
  await new Promise(setImmediate);
  assert.equal(attempts, 1);
  for (const delay of [1000, 2000]) {
    const [id, timer] = [...f.retryTimers][0];
    assert.equal(timer.delay, delay);
    f.retryTimers.delete(id);
    timer.callback();
    await new Promise(setImmediate);
  }
  assert.equal(attempts, 3);
  assert.equal(f.retryTimers.size, 0);
  f.streams[0].onmessage({ data: JSON.stringify({ revision: "v1" }) });
  await new Promise(setImmediate);
  assert.equal(attempts, 3);
  close();
  assert.equal(f.retryTimers.size, 0);

  const stopped = selectionFixture();
  const stop = stopped.subscribeContent(async () => { throw new Error("offline"); });
  stopped.streams[0].onmessage({ data: JSON.stringify({ revision: "v1" }) });
  await new Promise(setImmediate);
  assert.equal(stopped.retryTimers.size, 1);
  stop();
  assert.equal(stopped.retryTimers.size, 0);
});
