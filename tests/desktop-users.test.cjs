const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { createRequire } = require("node:module");
const server = createRequire(path.resolve(__dirname, "../apps/server/package.json"));
server("reflect-metadata");
const { Module } = server("@nestjs/common");
const { NestFactory } = server("@nestjs/core");
const { AdminModule } = server("./dist/admin/admin.module");
const { MessagesModule } = server("./dist/messages/messages.module");
const { ContentService } = server("./dist/admin/content.service");
const { AllExceptionsFilter } = server("./dist/common/filters/http-exception.filter");
const { zipSync } = server("fflate");
const { database, databaseTest } = require("./helpers/database.cjs");

test("automatic desktop identities, grants and protected archives enforce server permissions", databaseTest, async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "twogether-users-test-"));
  process.env.ADMIN_DATA_DIR = path.join(temp, "admin");
  process.env.DOWNLOADS_DIR = path.join(temp, "downloads");
  process.env.CONTENT_SEED_PATH = path.join(temp, "no-seed.json");
  process.env.ADMIN_USERNAME = "admin";
  process.env.ADMIN_PASSWORD = "test-users-password-2026";
  process.env.ADMIN_JWT_SECRET = crypto.randomBytes(32).toString("hex");
  const db = await database();
  class FixtureModule {}
  Module({ imports: [db.module, AdminModule, MessagesModule] })(FixtureModule);
  const app = await NestFactory.create(FixtureModule, { logger: false });
  app.enableCors({ origin: true });
  app.setGlobalPrefix("api/v1");
  app.useGlobalFilters(new AllExceptionsFilter());
  await app.listen(0, "127.0.0.1");
  const base = await app.getUrl();
  const device = "tg_" + crypto.randomBytes(32).toString("hex");
  let admin = "";
  /** Call the actual guarded HTTP API using explicitly chosen credentials. */
  const call = async (route, method = "GET", body, token = "") => {
    const response = await fetch(`${base}/api/v1/${route}`, {
      method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body && !(body instanceof FormData) ? { "Content-Type": "application/json" } : {}) },
      body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, ...(await response.json()) };
  };
  const updates = [];
  const subscription = app.get(ContentService).updates.subscribe(update => updates.push(update));
  try {
    assert.equal((await call("desktop-user/session", "POST")).status, 401);
    assert.equal((await call("admin/users")).status, 401);
    const sessions = await Promise.all(Array.from({ length: 5 }, () => call("desktop-user/session", "POST", undefined, device)));
    assert(sessions.every(session => session.status === 201), JSON.stringify(sessions));
    assert(sessions.every(session => session.data.code === sessions[0].data.code));
    const profile = sessions[0].data;
    assert.match(profile.code, /^[A-F0-9]{12}$/);
    assert(profile.nickname.length > 0);
    assert.equal(await db.prisma.desktopUser.count(), 1);
    assert(!JSON.stringify(profile).includes(device));
    assert.equal((await call("desktop-user/nickname", "PUT", { nickname: " " }, device)).status, 400);
    assert.equal((await call("desktop-user/nickname", "PUT", { nickname: "a".repeat(21) }, device)).status, 400);
    assert.equal((await call("desktop-user/nickname", "PUT", { nickname: "bad\nname" }, device)).status, 400);
    assert.equal((await call("desktop-user/nickname", "PUT", { nickname: "测试伙伴" }, device)).data.nickname, "测试伙伴");
    admin = (await call("admin/login", "POST", { username: "admin", password: process.env.ADMIN_PASSWORD })).data.token;
    const listed = (await call(`admin/users?search=${profile.code}`, "GET", undefined, admin)).data;
    assert.equal(listed.length, 1);
    assert.equal(listed[0].nickname, "测试伙伴");
    assert(!JSON.stringify(listed).includes("secretHash"));
    const userId = listed[0].id;
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6s1sAAAAASUVORK5CYII=", "base64");
    for (const id of ["public", "private"]) {
      assert.equal((await call(`admin/characters/${id}`, "PUT", { name: id, gender: "male", enabled: true, restricted: id === "private" }, admin)).status, 200);
      const form = new FormData();
      for (const [key, value] of Object.entries({ name: "待机", fps: "24", loop: "true", enabled: "true" })) form.set(key, value);
      form.set("file", new Blob([zipSync({ "1.png": Buffer.concat([png, Buffer.from(id)]) })]), "frames.zip");
      assert.equal((await call(`admin/characters/${id}/actions/idle/upload`, "POST", form, admin)).status, 201);
    }
    const snapshot = (await call("admin/state", "GET", undefined, admin)).data;
    const action = snapshot.characters.find(character => character.id === "private").actions[0];
    const fileRoute = `content/files/${action.sha256}.zip`;
    assert.equal((await fetch(`${base}/api/v1/${fileRoute}`)).status, 404);
    assert.equal((await fetch(`${base}/api/v1/admin/files/${action.sha256}.zip`, { headers: { Authorization: `Bearer ${admin}` } })).status, 200);
    assert.equal((await call("admin/publish", "POST", undefined, admin)).status, 201);
    assert.deepEqual((await call("content/catalog")).data.characters.map(character => character.id), ["public"]);
    const beforeGrant = (await call("content/catalog", "GET", undefined, device)).data;
    assert.deepEqual(beforeGrant.characters.map(character => character.id), ["public"]);
    assert.equal((await fetch(`${base}/api/v1/${fileRoute}`, { headers: { Authorization: `Bearer ${profile.code}` } })).status, 404);
    assert.equal((await fetch(`${base}/api/v1/content/files/${action.sha256}.png`)).status, 404);
    assert.equal((await fetch(`${base}/api/v1/inbox/ABCDEF/stream?characterId=private&actionIds=idle`)).status, 404);
    const grant = { enabled: true, characterIds: ["private"] };
    assert.equal((await call(`admin/users/${userId}`, "PUT", grant, admin)).status, 200);
    assert.equal(updates.at(-1).characterIds.length, 0);
    assert.equal((await call(`admin/users/${userId}`, "PUT", { ...grant, characterIds: ["missing"] }, admin)).status, 400);
    const granted = (await call("content/catalog", "GET", undefined, device)).data;
    assert.deepEqual(granted.characters.map(character => character.id), ["public", "private"]);
    assert.notEqual(granted.revision, beforeGrant.revision);
    const permitted = await fetch(`${base}/api/v1/${fileRoute}`, { headers: { Authorization: `Bearer ${device}`, Origin: "http://tauri.localhost" } });
    assert.equal(permitted.status, 200);
    assert.equal(permitted.headers.get("cache-control"), "private, no-store");
    assert.equal(permitted.headers.get("access-control-allow-origin"), "http://tauri.localhost");
    const stop = new AbortController();
    const stream = await fetch(`${base}/api/v1/inbox/ABCDEF/stream?characterId=private&actionIds=idle`, { headers: { Authorization: `Bearer ${device}` }, signal: stop.signal });
    assert.equal(stream.status, 200); stop.abort();
    for (const body of [{ enabled: false, characterIds: ["private"] }, { enabled: true, characterIds: [] }]) {
      assert.equal((await call(`admin/users/${userId}`, "PUT", body, admin)).status, 200);
      assert.deepEqual((await call("content/catalog", "GET", undefined, device)).data.characters.map(character => character.id), ["public"]);
      assert.equal((await fetch(`${base}/api/v1/${fileRoute}`, { headers: { Authorization: `Bearer ${device}` } })).status, 404);
    }
    // Publishing a formerly public character as private must also close its old immutable URL.
    const publicAction = snapshot.characters.find(character => character.id === "public").actions[0];
    await call("admin/characters/public", "PUT", { name: "public", gender: "male", enabled: true, restricted: true }, admin);
    await call("admin/publish", "POST", undefined, admin);
    assert.equal((await fetch(`${base}/api/v1/content/files/${publicAction.sha256}.zip`)).status, 404);
    await call(`admin/users/${userId}`, "PUT", grant, admin);
    await call("admin/characters/private", "DELETE", undefined, admin);
    assert.equal(await db.prisma.characterGrant.count(), 1);
    await call("admin/publish", "POST", undefined, admin);
    assert.equal(await db.prisma.characterGrant.count(), 0);
    const saved = await db.prisma.desktopUser.findUniqueOrThrow({ where: { id: userId } });
    assert.equal(saved.secretHash, crypto.createHash("sha256").update(device).digest("hex"));
    assert.equal((await call("desktop-user/session", "POST", undefined, device)).data.code, profile.code);
  } finally {
    subscription.unsubscribe();
    await app.close();
    await db.close();
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
