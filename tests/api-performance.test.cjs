const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { performance } = require("node:perf_hooks");
const { createRequire } = require("node:module");
const server = createRequire(path.resolve(__dirname, "../apps/server/package.json"));
const { database, databaseTest } = require("./helpers/database.cjs");
const { Module } = server("@nestjs/common");
const { NestFactory } = server("@nestjs/core");
const { AdminModule } = server("./dist/admin/admin.module");
const { PublicContentController } = server("./dist/admin/admin.controller");
const { ContentService } = server("./dist/admin/content.service");
const { HealthModule } = server("./dist/common/health/health.module");
const { zipSync } = server("fflate");
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6s1sAAAAASUVORK5CYII=", "base64");

/** Exercise real HTTP and MySQL in random databases and temporary directories only. */
async function fixture(work) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "twogether-api-performance-"));
  const keys = ["ADMIN_DATA_DIR", "DOWNLOADS_DIR", "CONTENT_SEED_PATH", "ADMIN_PASSWORD", "ADMIN_JWT_SECRET", "UPDATER_PUBLIC_KEY"];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  process.env.ADMIN_DATA_DIR = path.join(directory, "admin");
  process.env.DOWNLOADS_DIR = path.join(directory, "downloads");
  process.env.CONTENT_SEED_PATH = path.join(directory, "missing.json");
  process.env.ADMIN_PASSWORD = "isolated-performance-password";
  process.env.ADMIN_JWT_SECRET = crypto.randomBytes(32).toString("hex");
  let db, app;
  try {
    db = await database();
    class FixtureModule {}
    Module({ imports: [db.module, AdminModule, HealthModule] })(FixtureModule);
    app = await NestFactory.create(FixtureModule, { logger: false });
    app.setGlobalPrefix("api/v1");
    await app.listen(0, "127.0.0.1");
    const base = await app.getUrl(), content = app.get(ContentService);
    await content.putCharacter("test", { name: "Test", gender: "female", enabled: true });
    await work({ db, app, base, content, directory });
  } finally {
    if (app) await app.close();
    if (db) await db.close();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test("large frame uploads leave the event loop and public HTTP responsive", { ...databaseTest, timeout: 60000 }, t => fixture(async ({ content, directory, base }) => {
  const frame = Buffer.concat([png, Buffer.alloc(8 * 1024 * 1024 - png.length)]);
  const file = path.join(directory, "frames.zip");
  fs.writeFileSync(file, zipSync(Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`${index}.png`, frame]))));
  const gaps = [], latencies = [], failures = [], routes = ["health", "content/catalog", "content/developer", "content/download"];
  let previous = performance.now(), request, sequence = 0;
  const timer = setInterval(() => {
    const now = performance.now(); gaps.push(now - previous); previous = now;
    if (!request) {
      const start = performance.now();
      const route = routes[sequence++ % routes.length];
      request = fetch(`${base}/api/v1/${route}`).then(async response => {
        assert.equal(response.status, 200);
        const body = await response.json();
        if (route === "health") assert.equal(body.database, "up");
        else assert(body.data);
        latencies.push(performance.now() - start);
      }).catch(error => failures.push(error)).finally(() => { request = undefined; });
    }
  }, 10);
  const start = performance.now();
  try {
    const action = await content.uploadAction("test", "idle", { name: "Idle", fps: 24, loop: true, enabled: true }, file);
    assert.equal(action.frameCount, 12);
    assert.equal((await content.snapshot()).characters[0].actions[0].sha256, action.sha256);
  } finally {
    clearInterval(timer);
    if (request) await request;
  }
  t.diagnostic(JSON.stringify({ expandedMiB: 96, uploadMs: Math.round(performance.now() - start), maxEventLoopGapMs: Math.round(Math.max(...gaps)), publicRequests: latencies.length, maxPublicMs: Math.round(Math.max(...latencies)) }));
  assert.deepEqual(failures, []);
  assert(latencies.length >= routes.length);
  assert(Math.max(...gaps) < 250, "a large upload blocked the main event loop");
}));

test("large signed installer uploads leave the event loop responsive and keep publication separate", { ...databaseTest, timeout: 30000 }, t => fixture(async ({ content, directory }) => {
  const bytes = Buffer.alloc(64 * 1024 * 1024, 1), file = path.join(directory, "setup.exe");
  fs.writeFileSync(file, bytes);
  const key = crypto.generateKeyPairSync("ed25519"), keyId = crypto.randomBytes(8);
  const publicKey = Buffer.concat([Buffer.from("Ed"), keyId, key.publicKey.export({ type: "spki", format: "der" }).subarray(-32)]);
  process.env.UPDATER_PUBLIC_KEY = Buffer.from(`untrusted comment: test public key\n${publicKey.toString("base64")}\n`).toString("base64");
  const digest = crypto.createHash("blake2b512").update(bytes).digest();
  const signed = Buffer.concat([Buffer.from("ED"), keyId, crypto.sign(null, digest, key.privateKey)]);
  const signature = Buffer.from(`untrusted comment: test signature\n${signed.toString("base64")}\n`).toString("base64");
  const gaps = [];
  let previous = performance.now();
  const timer = setInterval(() => { const now = performance.now(); gaps.push(now - previous); previous = now; }, 10);
  const start = performance.now();
  let release;
  try {
    release = await content.uploadRelease({ version: "0.0.2", platform: "windows-x86_64", title: "Test", notes: "", signature }, file, "setup.exe");
  } finally { clearInterval(timer); }
  t.diagnostic(JSON.stringify({ installerMiB: 64, uploadMs: Math.round(performance.now() - start), maxEventLoopGapMs: Math.round(Math.max(...gaps)) }));
  assert(gaps.length > 0);
  assert(Math.max(...gaps) < 250, "installer verification blocked the main event loop");
  assert.equal((await content.snapshot()).releases[0].signature, signature);
  assert.equal(await content.updateInfo(), null);
  await content.publishRelease(release.id);
  assert.equal((await content.updateInfo()).platforms["windows-x86_64"].signature, signature);
  assert.equal(crypto.createHash("sha256").update(fs.readFileSync(path.join(directory, "downloads", path.basename(release.url)))).digest("hex"), crypto.createHash("sha256").update(bytes).digest("hex"));
}));

test("one publication shares its public authorization query across simultaneous SSE subscribers", { ...databaseTest, timeout: 30000 }, t => fixture(async ({ app, content, directory }) => {
  const file = path.join(directory, "small.zip");
  fs.writeFileSync(file, zipSync({ "frame.png": png }));
  const metadata = { name: "Idle", fps: 24, loop: true, enabled: true };
  await content.uploadAction("test", "idle", metadata, file);
  await content.putCharacter("hidden", { name: "Hidden", gender: "male", enabled: true, accessMode: "invite" });
  await content.uploadAction("hidden", "idle", metadata, file);
  await content.publish();
  const controller = app.get(PublicContentController), original = content.visibleCatalog.bind(content);
  let reads = 0;
  content.visibleCatalog = async (...args) => { reads++; return original(...args); };
  const subscriptions = [], messages = [], pending = [], initial = [];
  try {
    for (let index = 0; index < 16; index++) {
      let ready, finish;
      initial.push(new Promise(resolve => { ready = resolve; }));
      pending.push(new Promise((resolve, reject) => { finish = resolve;
        subscriptions.push(controller.events().subscribe({ next: event => {
          if (event.data?.revision === "publication") { messages.push(event.data); finish(); }
          else if (event.data?.revision) ready();
        }, error: reject }));
      }));
    }
    await Promise.all(initial);
    content.updates.next({ revision: "publication", characterIds: ["test", "hidden"] });
    await Promise.all(pending);
    t.diagnostic(`public catalog reads for 16 subscribers: ${reads}`);
    assert.equal(reads, 1);
    assert.equal(messages.length, 16);
    assert(messages.every(message => message.characterIds.length === 1 && message.characterIds[0] === "test"));
    await content.putCharacter("test", { name: "Test", gender: "female", enabled: true, accessMode: "invite" });
    const revoked = new Promise((resolve, reject) => {
      subscriptions.push(controller.events().subscribe({ next: event => {
        if (event.data?.revision && event.data.revision !== "publication" && !event.data.revision.includes(":")) resolve(event.data);
      }, error: reject }));
    });
    await content.publish();
    assert.deepEqual((await revoked).characterIds, []);
    assert.equal(reads, 2, "the next publication must recheck the changed policy");
  } finally {
    subscriptions.forEach(subscription => subscription.unsubscribe());
    content.visibleCatalog = original;
  }
}));
