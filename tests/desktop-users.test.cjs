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

test("review-result migration preserves legacy decisions and runs idempotently", databaseTest, async () => {
  const db = await database();
  try {
    const secret = "tg_" + crypto.randomBytes(32).toString("hex");
    const user = await db.prisma.desktopUser.create({ data: { code: "LEGACY000004", nickname: "Legacy", secretHash: crypto.createHash("sha256").update(secret).digest("hex") } });
    await db.prisma.$executeRawUnsafe("ALTER TABLE CharacterApplication DROP INDEX CharacterApplication_userId_resultReadAt_idx, DROP COLUMN resultReadAt");
    const reviewedAt = new Date("2026-11-16T08:00:00.123Z");
    for (const status of ["approved", "rejected", "pending"]) {
      await db.prisma.$executeRaw`INSERT INTO CharacterApplication (id, userId, characterId, reason, status, reviewNote, updatedAt, reviewedAt) VALUES (${status}, ${user.id}, ${status}, 'legacy request', ${status}, 'legacy note', ${reviewedAt}, ${status === "pending" ? null : reviewedAt})`;
    }
    await db.prisma.$executeRaw`DELETE FROM _prisma_migrations WHERE migration_name = '20261117160000_application_result_read'`;
    const url = new URL(process.env.TEST_DATABASE_URL);
    url.pathname = "/" + (await db.prisma.$queryRaw`SELECT DATABASE() AS name`)[0].name;
    // Apply the actual deployment command twice against a populated pre-upgrade schema.
    for (let attempt = 0; attempt < 2; attempt++) require("node:child_process").execFileSync(process.execPath, [server.resolve("prisma/build/index.js"), "migrate", "deploy"], {
      cwd: path.resolve(__dirname, "../apps/server"), env: { ...process.env, DATABASE_URL: url.href }, stdio: "pipe",
    });
    const rows = await db.prisma.characterApplication.findMany({ orderBy: { id: "asc" } });
    assert.equal(rows.length, 3);
    assert(rows.every(row => row.resultReadAt === null && row.reviewNote === "legacy note" && row.reason === "legacy request"));
    assert.deepEqual(rows.map(row => [row.status, row.reviewedAt?.toISOString() ?? null]), [["approved", reviewedAt.toISOString()], ["pending", null], ["rejected", reviewedAt.toISOString()]]);
    const { CharacterAccessService } = server("./dist/users/character-access.service");
    const { DesktopUsersService } = server("./dist/users/desktop-users.service");
    const access = new CharacterAccessService(db.prisma, new DesktopUsersService(db.prisma));
    const request = { headers: { authorization: "Bearer " + secret } };
    assert.deepEqual((await access.results(request)).map(row => row.id), ["approved", "rejected"]);
    await access.readResult(request, "approved", reviewedAt.toISOString());
    assert.deepEqual((await access.results(request)).map(row => row.id), ["rejected"]);
    assert.equal(await db.prisma.desktopUser.count(), 1);
    assert.equal(await db.prisma.characterApplication.count(), 3);
  } finally { await db.close(); }
});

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
    assert.equal((await call("desktop-user/presence", "POST", { totalCompanionMs: 123456, usageDays: 4, appVersion: "0.0.5", platform: "windows" }, device)).status, 201);
    assert.equal((await call("desktop-user/presence", "POST", { appVersion: "0.0.5", platform: "macos" }, device)).status, 201);
    const presence = await db.prisma.desktopUser.findUnique({ where: { secretHash: crypto.createHash("sha256").update(device).digest("hex") } });
    assert.equal(presence.totalCompanionMs, 123456n);
    assert.equal(presence.usageDays, 4);
    assert.equal(presence.platform, "macos");
    assert.equal(presence.appVersion, "0.0.5");
    assert(Date.now() - presence.lastSeenAt.getTime() < 10_000);
    assert.equal((await call("desktop-user/presence", "POST", { totalCompanionMs: 2 }, device)).status, 400);
    assert.equal((await call("desktop-user/presence", "POST", { usageDays: 2 }, device)).status, 400);
    assert.equal((await call("desktop-user/presence", "POST", { totalCompanionMs: -1, usageDays: 2 }, device)).status, 400);
    assert.equal((await call("desktop-user/presence", "POST", { appVersion: "0.0.5" })).status, 401);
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
    assert.equal(listed[0].adminNote, "");
    assert(listed[0].createdAt);
    assert(!JSON.stringify(listed).includes("secretHash"));
    const userId = listed[0].id;
    assert.equal((await call(`admin/users/${userId}`, "PUT", { enabled: true, characterIds: [], adminNote: "x".repeat(501) }, admin)).status, 400);
    assert.equal((await call(`admin/users/${userId}`, "PUT", { enabled: true, characterIds: [], adminNote: "VIP 用户" }, admin)).status, 200);
    assert.equal((await call(`admin/users?search=${profile.code}`, "GET", undefined, admin)).data[0].adminNote, "VIP 用户");
    assert.equal((await call(`admin/users/${userId}`, "PUT", { enabled: true, characterIds: [], adminNote: "" }, admin)).status, 200);
    assert.equal((await call(`admin/users?search=${profile.code}`, "GET", undefined, admin)).data[0].adminNote, "");
    const disposable = "tg_" + crypto.randomBytes(32).toString("hex");
    const disposableProfile = (await call("desktop-user/session", "POST", undefined, disposable)).data;
    const disposableId = (await call(`admin/users?search=${disposableProfile.code}`, "GET", undefined, admin)).data[0].id;
    assert.equal((await call(`admin/users/${disposableId}`, "DELETE", undefined, admin)).status, 200);
    assert.equal((await call(`admin/users?search=${disposableProfile.code}`, "GET", undefined, admin)).data.length, 0);
    assert.equal((await call(`admin/users/${disposableId}`, "DELETE", undefined, admin)).status, 404);
    assert.equal((await call(`admin/users/${disposableId}`, "DELETE")).status, 401);
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6s1sAAAAASUVORK5CYII=", "base64");
    for (const id of ["public", "private"]) {
      assert.equal((await call(`admin/characters/${id}`, "PUT", { name: id, gender: "male", enabled: true, restricted: id === "private" }, admin)).status, 200);
      const form = new FormData();
      for (const [key, value] of Object.entries({ name: "待机", fps: "24", loop: "true", enabled: "true" })) form.set(key, value);
      form.set("file", new Blob([zipSync({ "1.png": Buffer.concat([png, Buffer.from(id)]) })]), "frames.zip");
      assert.equal((await call(`admin/characters/${id}/actions/idle/upload`, "POST", form, admin)).status, 201);
    }
    const snapshot = (await call("admin/state", "GET", undefined, admin)).data;
    const characterIds = snapshot.characters.map(character => character.id);
    assert.equal((await call("admin/character-order", "PUT", { characterIds })).status, 401);
    assert.equal((await call("admin/character-order", "PUT", { characterIds: ["public"] }, admin)).status, 400);
    assert.equal((await call("admin/character-order", "PUT", { characterIds: [...characterIds].reverse() }, admin)).status, 200);
    assert.deepEqual((await call("admin/state", "GET", undefined, admin)).data.characters.map(character => character.id), [...characterIds].reverse());
    assert.equal((await call("admin/character-order", "PUT", { characterIds }, admin)).status, 200);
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
    assert.equal((await call(`admin/users/${userId}`, "PUT", { ...grant, enabled: false, adminNote: "仅删除这条备注" }, admin)).status, 200);
    const updateCount = updates.length;
    assert.equal((await call(`admin/users/${userId}/note`, "DELETE")).status, 401);
    assert.equal((await call("admin/users/missing/note", "DELETE", undefined, admin)).status, 404);
    assert.equal((await call(`admin/users/${userId}/note`, "DELETE", { enabled: true, characterIds: [] }, admin)).status, 200);
    const cleared = (await call(`admin/users?search=${profile.code}`, "GET", undefined, admin)).data[0];
    assert.equal(cleared.adminNote, "");
    assert.equal(cleared.enabled, false);
    assert.deepEqual(cleared.grants.map(item => item.characterId), ["private"]);
    assert.equal((await call(`admin/users/${userId}/note`, "DELETE", undefined, admin)).status, 200);
    assert.equal(updates.length, updateCount);
    assert.equal((await call(`admin/users/${userId}`, "PUT", grant, admin)).status, 200);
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
    // Discovery and application requests never expose protected animation URLs.
    const newcomer = "tg_" + crypto.randomBytes(32).toString("hex");
    await call("desktop-user/session", "POST", undefined, newcomer);
    await call("admin/characters/private", "PUT", { name: "可申请角色", gender: "female", enabled: true, accessMode: "request" }, admin);
    assert.equal((await call("desktop-user/characters/private/apply", "POST", {}, device)).status, 404);
    await call("admin/publish", "POST", undefined, admin);
    const discovery = (await call("desktop-user/characters", "GET", undefined, device)).data;
    assert.deepEqual(discovery.map(item => item.id), ["private"]);
    assert.equal(discovery[0].canUse, false);
    assert(!JSON.stringify(discovery).includes("preview"));
    assert(!JSON.stringify(discovery).includes("actions"));
    const applications = await Promise.all(Array.from({ length: 4 }, () => call("desktop-user/characters/private/apply", "POST", { reason: "申请使用" }, device)));
    assert(applications.every(item => item.status === 201), JSON.stringify(applications));
    assert(applications.every(item => item.data.id === applications[0].data.id));
    assert.equal(await db.prisma.characterApplication.count(), 1);
    assert.equal((await call("desktop-user/characters", "GET", undefined, newcomer)).data[0].status, "none");
    assert.equal((await call("admin/users/applications")).status, 401);
    const applicationId = applications[0].data.id;
    const queue = (await call(`admin/users/applications?search=${profile.code}`, "GET", undefined, admin)).data;
    assert.equal(queue[0].user.nickname, "测试伙伴");
    assert.equal(queue[0].characterName, "可申请角色");
    assert(!JSON.stringify(queue).includes("secretHash"));
    assert.equal((await fetch(`${base}/api/v1/${fileRoute}`, { headers: { Authorization: `Bearer ${device}` } })).status, 404);
    const decisions = await Promise.all(["approved", "rejected"].map(status => call(`admin/users/applications/${applicationId}`, "PUT", { status }, admin)));
    assert.deepEqual(decisions.map(item => item.status).sort(), [200, 409]);
    const decision = await db.prisma.characterApplication.findUniqueOrThrow({ where: { id: applicationId } });
    assert.equal((await call("desktop-user/application-results")).status, 401);
    const unread = (await call("desktop-user/application-results", "GET", undefined, device)).data;
    assert.equal(unread.length, 1); assert.equal(unread[0].status, decision.status);
    assert(!JSON.stringify(unread).includes("actions"));
    const readRoute = `desktop-user/application-results/${applicationId}/read`;
    await call(readRoute, "PUT", { reviewedAt: decision.reviewedAt.toISOString() }, newcomer);
    await call(readRoute, "PUT", { reviewedAt: new Date(0).toISOString() }, device);
    assert.equal((await call("desktop-user/application-results", "GET", undefined, device)).data.length, 1);
    await call(readRoute, "PUT", { reviewedAt: decision.reviewedAt.toISOString() }, device);
    assert.equal((await call("desktop-user/application-results", "GET", undefined, device)).data.length, 0);
    assert.equal(await db.prisma.characterGrant.count({ where: { userId, characterId: "private" } }), decision.status === "approved" ? 1 : 0);
    // Direct grants remain usable; switching to invite-only hides the role from new viewers.
    await call(`admin/users/${userId}`, "PUT", { enabled: true, characterIds: [] }, admin);
    await call("admin/characters/private", "PUT", { name: "邀请角色", gender: "female", enabled: true, accessMode: "invite" }, admin);
    await call("admin/publish", "POST", undefined, admin);
    assert.deepEqual((await call("desktop-user/characters", "GET", undefined, newcomer)).data, []);
    assert.equal((await call("desktop-user/characters/private/apply", "POST", {}, newcomer)).status, 404);
    const invitation = (await call("admin/users/invitations/private", "POST", undefined, admin)).data;
    assert.equal((await call("desktop-user/invitation", "POST", { code: invitation.code }, newcomer)).data.name, "邀请角色");
    assert(!JSON.stringify(await db.prisma.characterInvite.findMany()).includes(invitation.code));
    const invited = await call("desktop-user/characters/private/apply", "POST", { inviteCode: invitation.code }, newcomer);
    assert.equal(invited.status, 201);
    assert.equal((await call("content/catalog", "GET", undefined, newcomer)).data.characters.length, 0);
    const replacement = (await call("admin/users/invitations/private", "POST", undefined, admin)).data;
    assert.notEqual(invitation.code, replacement.code);
    assert.equal((await call("desktop-user/invitation", "POST", { code: invitation.code }, newcomer)).status, 404);
    await call("admin/users/invitations/private", "DELETE", undefined, admin);
    assert.equal((await call("desktop-user/invitation", "POST", { code: replacement.code }, newcomer)).status, 404);
    assert.equal((await call(`admin/users/applications/${invited.data.id}`, "PUT", { status: "approved", reviewNote: "欢迎使用" }, admin)).status, 200);
    assert.equal((await fetch(`${base}/api/v1/${fileRoute}`, { headers: { Authorization: `Bearer ${newcomer}` } })).status, 200);
    const invitedUser = await db.prisma.desktopUser.findUniqueOrThrow({ where: { secretHash: crypto.createHash("sha256").update(newcomer).digest("hex") } });
    await call(`admin/users/${invitedUser.id}`, "PUT", { enabled: true, characterIds: [] }, admin);
    await call(`admin/users/${userId}`, "PUT", grant, admin);
    await call("admin/characters/private", "DELETE", undefined, admin);
    assert.equal(await db.prisma.characterGrant.count(), 1);
    await call("admin/publish", "POST", undefined, admin);
    assert.equal(await db.prisma.characterGrant.count(), 0);
    assert.equal(await db.prisma.characterApplication.count(), 0);
    assert.equal(await db.prisma.characterInvite.count(), 0);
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
