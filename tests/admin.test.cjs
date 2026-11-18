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
const { database, databaseTest } = require("./helpers/database.cjs");

// Exercise HTTP guards, multipart uploads and MySQL persistence in a disposable database.
test("administrator publication, dynamic capabilities and installer signatures", databaseTest, async () => {
  const db = await database();
  class FixtureModule {}
  Module({ imports: [db.module, AdminModule] })(FixtureModule);
  const app = await NestFactory.create(FixtureModule, { logger: false });
  app.setGlobalPrefix("api/v1");
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.useGlobalFilters(new AllExceptionsFilter());
  await app.listen(0, "127.0.0.1");
  const base = await app.getUrl();
  const streamController = new AbortController();
  const updates = [];
  const subscription = app.get(ContentService).updates.subscribe((update) => updates.push(update));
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
    const emptyUpdate = await fetch(`${base}/api/v1/content/update`);
    assert.equal(emptyUpdate.status, 204);
    assert.equal(emptyUpdate.headers.get("cache-control"), "no-store");
    assert.equal((await call("admin/login", "POST", { username: "admin", password: "wrong" }, false)).status, 401);
    const login = await call("admin/login", "POST", { username: "admin", password: process.env.ADMIN_PASSWORD }, false);
    assert.equal(login.status, 200); token = login.data.token;
    const stream = await fetch(`${base}/api/v1/content/events`, { signal: streamController.signal });
    assert.match(stream.headers.get("content-type"), /text\/event-stream/);
    assert.equal(stream.headers.get("x-accel-buffering"), "no");
    const reader = stream.body.getReader(), decoder = new TextDecoder();
    let buffered = "";
    // Read actual SSE messages across arbitrary HTTP chunk boundaries.
    const nextUpdate = async () => {
      for (;;) {
        const boundary = buffered.indexOf("\n\n");
        if (boundary >= 0) {
          const message = buffered.slice(0, boundary); buffered = buffered.slice(boundary + 2);
          const data = message.split("\n").find((line) => line.startsWith("data: "));
          if (data && !message.includes("event: heartbeat")) return JSON.parse(data.slice(6));
        } else {
          const chunk = await reader.read();
          assert.equal(chunk.done, false);
          buffered += decoder.decode(chunk.value, { stream: true });
        }
      }
    };
    assert.match((await nextUpdate()).revision, /^builtin:/);
    assert.equal((await call("admin/characters/panda", "PUT", { name: "新伙伴", gender: "female", enabled: true })).status, 200);
    assert.equal((await call("admin/publish", "POST")).status, 400);
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6s1sAAAAASUVORK5CYII=", "base64");
    // Real JPEGs, including EXIF and trailing data, are identified by content rather than filename or MIME.
    const jpg = fs.readFileSync(path.resolve(__dirname, "../apps/say/donate/wx.jpg"));
    const trailingJpg = Buffer.concat([fs.readFileSync(path.resolve(__dirname, "../apps/say/donate/zfb.jpg")), Buffer.from("\n")]);
    const jpegContacts = new FormData();
    jpegContacts.set("name", "JPEG 测试"); jpegContacts.set("email", "");
    jpegContacts.set("wechatQr", new Blob([jpg]), "wechat.JPG");
    jpegContacts.set("qqQr", new Blob([trailingJpg]), "qq.png");
    const jpegResult = await call("admin/developer", "POST", jpegContacts);
    assert.equal(jpegResult.status, 201);
    assert.match(jpegResult.data.wechatQr, /\.jpg$/);
    assert.match(jpegResult.data.qqQr, /\.jpg$/);
    assert.equal(fs.readFileSync(path.join(process.env.DOWNLOADS_DIR, path.basename(jpegResult.data.qqQr))).compare(trailingJpg), 0);
    // Publish contacts independently, retaining previous images when no replacement is uploaded.
    const developer = new FormData();
    developer.set("name", "开发者测试"); developer.set("email", "developer@example.com");
    developer.set("wechatQr", new Blob([png]), "wechat.png");
    developer.set("qqQr", new Blob([png]), "qq.png");
    assert.equal((await call("admin/developer", "POST", developer, false)).status, 401);
    const contacts = await call("admin/developer", "POST", developer);
    assert.equal(contacts.status, 201);
    assert.equal(contacts.data.name, "开发者测试");
    assert.match(contacts.data.wechatQr, /^https:\/\/twogether\.dacongya\.cn\/downloads\/contact-[a-f0-9]{64}\.png$/);
    assert.deepEqual((await call("content/developer", "GET", undefined, false)).data, contacts.data);
    assert.equal(fs.readFileSync(path.join(process.env.DOWNLOADS_DIR, path.basename(contacts.data.wechatQr))).compare(png), 0);
    assert.equal((await (await db.content()).developerInfo()).email, "developer@example.com");
    // Reject unsupported, malformed and oversized images without altering published contacts.
    const oversizedPng = Buffer.from(png); oversizedPng.writeUInt32BE(2049, 16);
    const oversizedJpg = Buffer.from(jpg);
    const frameMarker = oversizedJpg.indexOf(Buffer.from([255, 192]));
    assert(frameMarker > 0);
    oversizedJpg.writeUInt16BE(2049, frameMarker + 7);
    for (const [bytes, expected] of [
      [oversizedPng, /微信联系二维码.*2049/],
      [oversizedJpg, /微信联系二维码.*2049/],
      [Buffer.from([255, 216, 255, 0, 255, 217]), /微信联系二维码.*无法识别/],
      [Buffer.from("GIF89a\x01\x00\x01\x00"), /微信联系二维码.*GIF/],
    ]) {
      const invalidImage = new FormData();
      invalidImage.set("name", "开发者测试"); invalidImage.set("email", "");
      invalidImage.set("wechatQr", new Blob([bytes]), "code.png");
      const rejected = await call("admin/developer", "POST", invalidImage);
      assert.equal(rejected.status, 400);
      assert.match(rejected.error.message, expected);
      assert.deepEqual((await call("content/developer")).data, contacts.data);
    }
    const invalidContact = new FormData();
    invalidContact.set("name", "开发者测试"); invalidContact.set("email", "wrong");
    assert.equal((await call("admin/developer", "POST", invalidContact)).status, 400);
    invalidContact.set("email", "");
    invalidContact.set("qqQr", new Blob(["<svg/>"]), "code.png");
    assert.equal((await call("admin/developer", "POST", invalidContact)).status, 400);
    assert.deepEqual((await call("content/developer")).data, contacts.data);
    const removeContact = new FormData();
    removeContact.set("name", "更新名称"); removeContact.set("email", "");
    removeContact.set("removewechatQr", "true");
    assert.equal((await call("admin/developer", "POST", removeContact)).status, 201);
    const removedContact = (await call("content/developer")).data;
    assert.equal(removedContact.wechatQr, "");
    assert.equal(removedContact.qqQr, contacts.data.qqQr);
    assert.equal(removedContact.email, "");
    assert.equal((await call("content/catalog")).data.revision, "builtin");
    const upload = async (action, entries, character = "panda") => {
      const form = new FormData();
      form.set("name", action); form.set("fps", "24"); form.set("loop", action === "idle" ? "true" : "false"); form.set("enabled", "true");
      form.set("file", new Blob([zipSync(entries)]), "frames.zip");
      return call(`admin/characters/${character}/actions/${action}/upload`, "POST", form);
    };
    assert.equal((await upload("idle", { "frame_1.png": png })).status, 201);
    assert.equal((await upload("dance", { "nested/frame_1.png": png })).status, 201);
    assert.equal((await call("content/catalog")).data.characters.length, 0);
    const publication = await call("admin/publish", "POST");
    assert.equal(publication.status, 201);
    assert.equal(publication.data.characters[0].actions.length, 2);
    const revision = publication.data.revision;
    assert.deepEqual(await nextUpdate(), { revision, characterIds: ["panda"] });
    assert.equal((await call("admin/publish", "POST")).data.revision, revision);
    assert.equal(updates.length, 1);
    assert.equal((await upload("idle", { "frame_1.png": png })).status, 201);
    assert.equal((await call("admin/publish", "POST")).data.revision, revision);
    assert.equal(updates.length, 1);
    assert.deepEqual((await call("admin/state")).data.characters[0].actions.map((item) => item.id), ["idle", "dance"]);
    assert.equal((await call("content/catalog")).data.revision, revision);
    const unchanged = publication.data.characters[0];
    await call("admin/characters/other", "PUT", { name: "另一个伙伴", gender: "male", enabled: true });
    await upload("idle", { "frame_1.png": png }, "other");
    const added = await call("admin/publish", "POST");
    assert.deepEqual(updates.at(-1).characterIds, ["other"]);
    assert.deepEqual(added.data.characters.find((item) => item.id === "panda"), unchanged);
    await call("admin/characters/other", "DELETE");
    await call("admin/publish", "POST");
    assert.deepEqual(updates.at(-1).characterIds, ["other"]);
    const hub = new InboxHub(app.get(ContentService));
    await hub.subscribe("ABCDEF", { write() {} }, "panda", ["idle", "dance", "unknown"]);
    assert.deepEqual((await hub.status("ABCDEF")).actionIds, ["idle", "dance"]);
    assert.equal((await hub.status("ABCDEF")).characterName, "新伙伴");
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
    assert.deepEqual((await call(`admin/releases/${release.data.id}/publish`, "POST")).data, published.data);
    const invalidCopy = await call(`admin/releases/${release.data.id}`, "PUT", { title: "invalid edit", notes: "x".repeat(12_001) });
    assert.equal(invalidCopy.status, 400);
    assert.equal((await call("admin/state")).data.releases[0].title, "测试更新");
    assert(published.data.platforms["windows-x86_64"].url.startsWith("https://twogether.dacongya.cn/downloads/"));
    const restored = await db.content();
    assert.equal((await restored.catalog()).characters[0].id, "panda");
    assert.equal((await restored.downloadInfo()).instructions, "测试安装说明");
    await call("admin/characters/panda/actions/idle", "DELETE");
    const fallbackPublication = await call("admin/publish", "POST");
    assert.equal(fallbackPublication.status, 201);
    assert.equal(fallbackPublication.data.characters[0].defaultActionId, "dance");
    assert.equal(fallbackPublication.data.characters[0].actions[0].loop, true);
    await call("admin/characters/panda/actions/dance", "DELETE");
    assert.equal((await call("admin/publish", "POST")).status, 400);
    assert((await restored.catalog()).characters[0].actions.every((action) => action.id !== "idle"));
    // One universal Mac release exposes one DMG and the same signed update to both architectures.
    form.set("platform", "darwin-universal");
    form.set("file", new Blob([installer]), "TwoGether.app.tar.gz");
    assert.equal((await call("admin/releases", "POST", form)).status, 400);
    form.set("installer", new Blob([Buffer.from("invalid DMG")]), "TwoGether.dmg");
    assert.equal((await call("admin/releases", "POST", form)).status, 400);
    const dmg = Buffer.alloc(1024); dmg.write("koly", dmg.length - 512);
    form.set("installer", new Blob([dmg]), "TwoGether.dmg");
    const macRelease = await call("admin/releases", "POST", form);
    assert.equal(macRelease.status, 201, JSON.stringify(macRelease));
    assert(macRelease.data.installerUrl.endsWith(".dmg"));
    const macPublished = await call(`admin/releases/${macRelease.data.id}/publish`, "POST");
    assert.equal(macPublished.status, 201);
    assert.deepEqual(macPublished.data.platforms["darwin-aarch64"], macPublished.data.platforms["darwin-x86_64"]);
    assert(macPublished.data.platforms["windows-x86_64"]);
    assert.equal(macPublished.data.platforms["darwin-universal"], undefined);
    assert(macPublished.data.installers["darwin-universal"].url.endsWith(".dmg"));
    const savedManifest = fs.readFileSync(path.join(process.env.DOWNLOADS_DIR, "latest.json"), "utf8");
    process.env.PUBLIC_ORIGIN = "http://127.0.0.1:5926";
    const localUpdateResponse = await fetch(`${base}/api/v1/content/update`);
    assert.equal(localUpdateResponse.status, 200);
    assert.equal(localUpdateResponse.headers.get("cache-control"), "no-store");
    const localUpdate = await localUpdateResponse.json();
    assert.equal(localUpdate.version, "0.1.3");
    assert.equal(localUpdate.data, undefined);
    for (const entry of [...Object.values(localUpdate.platforms), ...Object.values(localUpdate.installers)]) assert(entry.url.startsWith("http://127.0.0.1:5926/downloads/"));
    assert.equal(localUpdate.platforms["darwin-aarch64"].signature, signature);
    assert((await call("content/download")).data.latest.installers["darwin-universal"].url.startsWith("http://127.0.0.1:5926/"));
    assert((await call("admin/state")).data.latest.platforms["windows-x86_64"].url.startsWith("http://127.0.0.1:5926/"));
    assert.equal(fs.readFileSync(path.join(process.env.DOWNLOADS_DIR, "latest.json"), "utf8"), savedManifest);
    const localRestored = await db.content();
    assert((await localRestored.updateInfo()).platforms["darwin-aarch64"].url.startsWith("http://127.0.0.1:5926/"));
    delete process.env.PUBLIC_ORIGIN;
    // Saving platform copy must not leak drafts into downloads or updater prompts.
    const beforeCopy = (await call("content/download")).data.packages;
    const customCopy = { title: "Windows 专属更新", notes: "仅 Windows 的改动", instructions: "Windows 专属安装步骤" };
    assert.equal((await call(`admin/releases/${release.data.id}`, "PUT", { ...customCopy, instructions: "x".repeat(12001) })).status, 400);
    assert.equal((await call(`admin/releases/${release.data.id}`, "PUT", customCopy)).status, 200);
    assert.deepEqual((await call("content/download")).data.packages, beforeCopy);
    await call(`admin/releases/${release.data.id}/publish`, "POST");
    const afterCopy = (await call("content/download")).data.packages;
    assert.equal(afterCopy["windows-x86_64"].instructions, customCopy.instructions);
    assert.equal(afterCopy["windows-x86_64"].notes, `${customCopy.title}\n\n${customCopy.notes}`);
    assert.deepEqual(afterCopy["darwin-universal"], beforeCopy["darwin-universal"]);
    assert.match(afterCopy["darwin-universal"].instructions, /dmg/);
    const windowsUpdate = await (await fetch(`${base}/api/v1/content/update?platform=windows-x86_64`)).json();
    const macUpdate = await (await fetch(`${base}/api/v1/content/update?platform=darwin-aarch64`)).json();
    assert.equal(windowsUpdate.notes, afterCopy["windows-x86_64"].notes);
    assert.equal(macUpdate.notes, beforeCopy["darwin-universal"].notes);
    assert.equal((await fetch(`${base}/api/v1/content/update?platform=unknown`)).status, 204);
    // Publishing a later Windows release retains Mac downloads and both historical records.
    form.delete("installer"); form.set("platform", "windows-x86_64"); form.set("version", "0.1.4");
    form.set("file", new Blob([installer]), "next.exe"); form.set("instructions", "");
    const nextRelease = await call("admin/releases", "POST", form);
    assert.equal(nextRelease.status, 201);
    await call(`admin/releases/${nextRelease.data.id}/publish`, "POST");
    const nextDownloads = (await call("content/download")).data.packages;
    assert.equal(nextDownloads["windows-x86_64"].version, "0.1.4");
    assert.match(nextDownloads["windows-x86_64"].instructions, /exe/);
    assert.deepEqual(nextDownloads["darwin-universal"], beforeCopy["darwin-universal"]);
    assert.equal((await (await fetch(`${base}/api/v1/content/update?platform=darwin-x86_64`)).json()).version, "0.1.3");
    assert.equal((await (await fetch(`${base}/api/v1/content/update?platform=windows-x86_64`)).json()).version, "0.1.4");
    assert.equal((await call("admin/state")).data.releases.length, 3);
    assert.deepEqual((await (await db.content()).downloadInfo()).packages, nextDownloads);
    // The guarded deletion endpoint withdraws current Windows links without affecting Mac downloads.
    assert.equal((await call(`admin/releases/${nextRelease.data.id}`, "DELETE", undefined, false)).status, 401);
    assert.equal((await call(`admin/releases/${nextRelease.data.id}`, "DELETE")).status, 200);
    assert.equal((await call(`admin/releases/${nextRelease.data.id}`, "DELETE")).status, 404);
    assert.equal((await fetch(`${base}/api/v1/content/update?platform=windows-x86_64`)).status, 204);
    assert.deepEqual((await call("content/download")).data.packages["darwin-universal"], nextDownloads["darwin-universal"]);
    assert.equal(fs.existsSync(path.join(process.env.DOWNLOADS_DIR, path.basename(nextRelease.data.url))), false);
    // Check account edits, persistence and session revocation through the guarded API.
    assert.equal((await call("admin/account", "GET", undefined, false)).status, 401);
    assert.equal((await call("admin/account", "PUT", {}, false)).status, 401);
    assert.deepEqual((await call("admin/account")).data, { username: "admin" });
    const originalPassword = process.env.ADMIN_PASSWORD;
    const edit = { username: "owner", currentPassword: originalPassword, newPassword: "new-admin-password-2026", confirmPassword: "new-admin-password-2026" };
    assert.equal((await call("admin/account", "PUT", { ...edit, currentPassword: "wrong" })).status, 400);
    assert.equal((await call("admin/account", "PUT", { ...edit, newPassword: "short", confirmPassword: "short" })).status, 400);
    assert.equal((await call("admin/account", "PUT", { ...edit, confirmPassword: "different" })).status, 400);
    assert.equal((await call("admin/account", "PUT", { ...edit, username: "  " })).status, 400);
    assert.equal((await call("admin/account", "PUT", { ...edit, username: "bad\nname" })).status, 400);
    assert.equal((await call("admin/account", "PUT", { ...edit, username: "admin", newPassword: "", confirmPassword: "" })).status, 400);
    const accountFile = path.join(process.env.ADMIN_DATA_DIR, "account.json");
    assert.equal(fs.existsSync(accountFile), false);
    assert.equal((await call("admin/account", "PUT", { ...edit, username: " owner ", newPassword: "", confirmPassword: "" })).status, 200);
    assert.equal((await call("admin/state")).status, 401);
    assert.equal((await call("admin/account")).status, 401);
    const renamed = await call("admin/login", "POST", { username: "owner", password: originalPassword }, false);
    assert.equal(renamed.status, 200); token = renamed.data.token;
    assert.deepEqual((await call("admin/account")).data, { username: "owner" });
    assert.equal((await call("admin/account", "PUT", edit)).status, 200);
    assert.equal((await call("admin/state")).status, 401);
    assert.equal((await call("admin/login", "POST", { username: "owner", password: originalPassword }, false)).status, 401);
    assert.equal((await call("admin/login", "POST", { username: "admin", password: edit.newPassword }, false)).status, 401);
    const updated = await call("admin/login", "POST", { username: "owner", password: edit.newPassword }, false);
    assert.equal(updated.status, 200); token = updated.data.token;
    const saved = await db.prisma.adminAccount.findUniqueOrThrow({ where: { id: 1 } });
    assert.equal(fs.existsSync(accountFile), false);
    assert.equal(saved.passwordHash, crypto.scryptSync(edit.newPassword, saved.salt, 32).toString("hex"));
    assert(!JSON.stringify(saved).includes(edit.newPassword));
    process.env.ADMIN_USERNAME = "bootstrap-changed";
    process.env.ADMIN_PASSWORD = "bootstrap-password-changed";
    const { AdminAuthController } = server("./dist/admin/admin-auth");
    const { JwtService } = server("@nestjs/jwt");
    const { AdminAccountService } = server("./dist/admin/admin-account.service");
    const restarted = new AdminAuthController(new JwtService(), new AdminAccountService(db.prisma));
    assert((await restarted.login({ username: "owner", password: edit.newPassword }, { ip: "restart-test" })).data.token);
    assert.deepEqual((await call("admin/account")).data, { username: "owner" });
    const snapshot = await call("admin/state");
    assert.equal(snapshot.status, 200);
    assert(!JSON.stringify(snapshot).includes(saved.passwordHash));
    for (let attempt = 0; attempt < 5; attempt++) {
      assert.equal((await call("admin/account", "PUT", { ...edit, currentPassword: "wrong" })).status, 400);
    }
    const limited = await call("admin/account", "PUT", { ...edit, currentPassword: edit.newPassword });
    assert.equal(limited.status, 400);
    assert(limited.error.message.includes("频繁"));
    assert.equal((await call("admin/login", "POST", { username: "owner", password: edit.newPassword }, false)).status, 401);
    assert.deepEqual(await db.prisma.adminAccount.findUniqueOrThrow({ where: { id: 1 } }), saved);
    fs.mkdirSync(process.env.ADMIN_DATA_DIR, { recursive: true });
    fs.writeFileSync(accountFile, "invalid json");
    assert((await restarted.login({ username: "owner", password: edit.newPassword }, { ip: "another-restart" })).data.token);
  } finally {
    streamController.abort();
    subscription.unsubscribe();
    await app.close();
    await db.close();
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
