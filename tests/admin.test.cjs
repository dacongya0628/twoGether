const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { createRequire } = require("node:module");
const server = createRequire(path.resolve(__dirname, "../apps/server/package.json"));
server("reflect-metadata");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "twogether-admin-test-"));
process.env.ADMIN_DATA_DIR = path.join(temp, "data");
process.env.DOWNLOADS_DIR = path.join(temp, "downloads");
process.env.CONTENT_SEED_PATH = path.join(temp, "no-seed.json");
process.env.ADMIN_USERNAME = "admin";
process.env.ADMIN_PASSWORD = "test-admin-password-2026";
process.env.ADMIN_JWT_SECRET = crypto.randomBytes(32).toString("hex");
const signingKey = crypto.generateKeyPairSync("ed25519");
const keyId = crypto.randomBytes(8);
const publicKey = Buffer.concat([Buffer.from("Ed"), keyId, signingKey.publicKey.export({ type: "spki", format: "der" }).subarray(-32)]);
process.env.UPDATER_PUBLIC_KEY = Buffer.from(`untrusted comment: test public key\n${publicKey.toString("base64")}\n`).toString("base64");
const { Module, ValidationPipe } = server("@nestjs/common");
const { NestFactory } = server("@nestjs/core");
const { AdminModule } = server("./dist/admin/admin.module");
const { InboxHub } = server("./dist/messages/inbox.hub");
const { ContentService } = server("./dist/admin/content.service");
const { AllExceptionsFilter } = server("./dist/common/filters/http-exception.filter");
const { zipSync } = server("fflate");

// Exercise real HTTP guards, multipart uploads and persisted publication without the production database.
test("administrator publication, dynamic capabilities and installer signatures", async () => {
  class FixtureModule {}
  Module({ imports: [AdminModule] })(FixtureModule);
  const app = await NestFactory.create(FixtureModule, { logger: false });
  app.setGlobalPrefix("api/v1");
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.useGlobalFilters(new AllExceptionsFilter());
  await app.listen(0, "127.0.0.1");
  const base = await app.getUrl();
  let token = "";
  const call = async (route, method = "GET", body, authenticated = true) => {
    const response = await fetch(`${base}/api/v1/${route}`, {
      method, headers: { ...(authenticated ? { Authorization: `Bearer ${token}` } : {}), ...(body && !(body instanceof FormData) ? { "Content-Type": "application/json" } : {}) },
      body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, ...(await response.json()) };
  };
  try {
    assert.equal((await call("admin/state", "GET", undefined, false)).status, 401);
    assert.equal((await call("admin/login", "POST", { username: "admin", password: "wrong" }, false)).status, 401);
    const login = await call("admin/login", "POST", { username: "admin", password: process.env.ADMIN_PASSWORD }, false);
    assert.equal(login.status, 200); token = login.data.token;
    assert.equal((await call("admin/characters/panda", "PUT", { name: "新伙伴", gender: "female", enabled: true })).status, 200);
    assert.equal((await call("admin/publish", "POST")).status, 400);
    const png = fs.readFileSync(path.resolve(__dirname, "../apps/desktop/src/assets/characters/female/idle/frame_0001.png"));
    const upload = async (action, entries) => {
      const form = new FormData();
      form.set("name", action); form.set("fps", "24"); form.set("loop", action === "idle" ? "true" : "false"); form.set("enabled", "true");
      form.set("file", new Blob([zipSync(entries)]), "frames.zip");
      return call(`admin/characters/panda/actions/${action}/upload`, "POST", form);
    };
    assert.equal((await upload("idle", { "frame_1.png": png })).status, 201);
    assert.equal((await upload("dance", { "nested/frame_1.png": png })).status, 201);
    assert.equal((await call("content/catalog")).data.characters.length, 0);
    const publication = await call("admin/publish", "POST");
    assert.equal(publication.status, 201);
    assert.equal(publication.data.characters[0].actions.length, 2);
    const revision = publication.data.revision;
    assert.equal((await call("content/catalog")).data.revision, revision);
    const hub = new InboxHub(app.get(ContentService));
    hub.subscribe("ABCDEF", { write() {} }, "panda", ["idle", "dance", "unknown"]);
    assert.deepEqual(hub.status("ABCDEF").actionIds, ["idle", "dance"]);
    assert.equal(hub.status("ABCDEF").characterName, "新伙伴");
    assert.equal((await upload("broken", { "a.png": Buffer.from("invalid png") })).status, 400);
    assert.equal((await upload("escape", { "../a.png": png })).status, 400);
    assert.equal((await call("admin/characters/panda/actions/dance", "PUT", { name: "跳舞", fps: 30, loop: true, enabled: true })).status, 200);
    assert.equal((await call("content/catalog")).data.characters[0].actions[1].name, "dance");
    await call("admin/publish", "POST");
    assert.equal((await call("content/catalog")).data.characters[0].actions[1].name, "跳舞");
    await call("admin/instructions", "PUT", { instructions: "测试安装说明" });
    assert.equal((await call("content/download")).data.instructions, "测试安装说明");
    // Use a real Ed25519/Blake2b signature without depending on local build artifacts or private keys.
    const installer = Buffer.from("signed updater artifact");
    const digest = crypto.createHash("blake2b512").update(installer).digest();
    const signatureBytes = Buffer.concat([Buffer.from("ED"), keyId, crypto.sign(null, digest, signingKey.privateKey)]);
    const signature = Buffer.from(`untrusted comment: test signature\n${signatureBytes.toString("base64")}\n`).toString("base64");
    const form = new FormData();
    form.set("version", "0.1.3"); form.set("platform", "windows-x86_64"); form.set("title", "测试更新"); form.set("notes", "更新备注");
    form.set("signature", signature);
    form.set("file", new Blob([Buffer.from("wrong artifact")]), "test.exe");
    assert.equal((await call("admin/releases", "POST", form)).status, 400);
    form.set("file", new Blob([installer]), "test.exe");
    const release = await call("admin/releases", "POST", form);
    assert.equal(release.status, 201, JSON.stringify(release));
    const published = await call(`admin/releases/${release.data.id}/publish`, "POST");
    assert.equal(published.status, 201);
    assert(published.data.notes.includes("测试更新\n\n更新备注"));
    assert(published.data.platforms["windows-x86_64"].url.startsWith("https://twogether.dacongya.cn/downloads/"));
    const restored = new ContentService();
    assert.equal(restored.catalog().characters[0].id, "panda");
    assert.equal(restored.downloadInfo().instructions, "测试安装说明");
    await call("admin/characters/panda/actions/idle", "DELETE");
    assert.equal((await call("admin/publish", "POST")).status, 400);
    assert(restored.catalog().characters[0].actions.some((action) => action.id === "idle"));
  } finally {
    await app.close();
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
