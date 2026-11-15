const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { createRequire } = require("node:module");

const server = createRequire(path.resolve(__dirname, "../apps/server/package.json"));
server("reflect-metadata");
const { database, databaseTest } = require("./helpers/database.cjs");

test("same-version uploads replace published installers and updater links", databaseTest, async () => {
  const db = await database();
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "twogether-release-test-"));
  process.env.ADMIN_DATA_DIR = path.join(temp, "data");
  process.env.DOWNLOADS_DIR = path.join(temp, "downloads");
  process.env.CONTENT_SEED_PATH = path.join(temp, "no-seed.json");
  const signingKey = crypto.generateKeyPairSync("ed25519");
  const keyId = crypto.randomBytes(8);
  const publicKey = Buffer.concat([Buffer.from("Ed"), keyId, signingKey.publicKey.export({ type: "spki", format: "der" }).subarray(-32)]);
  process.env.UPDATER_PUBLIC_KEY = Buffer.from(`untrusted comment: test public key\n${publicKey.toString("base64")}\n`).toString("base64");

  /** Sign the artifact exactly as the updater signs a prehashed file. */
  const signatureFor = (bytes) => {
    const digest = crypto.createHash("blake2b512").update(bytes).digest();
    const signed = Buffer.concat([Buffer.from("ED"), keyId, crypto.sign(null, digest, signingKey.privateKey)]);
    return Buffer.from(`untrusted comment: test signature\n${signed.toString("base64")}\n`).toString("base64");
  };
  const filePath = (url) => path.join(process.env.DOWNLOADS_DIR, path.basename(url));
  const source = path.join(temp, "artifact");
  const dmgPath = path.join(temp, "installer.dmg");
  const first = Buffer.from("original signed artifact");
  const second = Buffer.from("replacement signed artifact");
  const firstSignature = signatureFor(first);
  const secondSignature = signatureFor(second);
  const dmg = Buffer.alloc(1024); dmg.write("koly", 512);
  const newDmg = Buffer.alloc(1024, 1); newDmg.write("koly", 512);
  try {
    const content = await db.content();
    fs.writeFileSync(source, first);
    const windows = await content.uploadRelease({ version: "0.1.3", platform: "windows-x86_64", title: "Windows", notes: "", signature: firstSignature }, source, "setup.exe");
    await content.publishRelease(windows.id);
    await assert.rejects(async () => {
      fs.writeFileSync(source, second);
      await content.uploadRelease({ version: "0.1.3", platform: "windows-x86_64", title: "Windows", notes: "", signature: firstSignature }, source, "setup.exe");
    }, /签名校验失败/);
    assert(fs.existsSync(filePath(windows.url)));
    const replacedWindows = await content.uploadRelease({ version: "0.1.3", platform: "windows-x86_64", title: "Windows 2", notes: "", signature: secondSignature }, source, "setup.exe");
    assert.equal(replacedWindows.id, windows.id);
    assert.notEqual(replacedWindows.url, windows.url);
    assert.equal((await content.snapshot()).releases.length, 1);
    assert.equal(fs.existsSync(filePath(windows.url)), false);
    assert.deepEqual(fs.readFileSync(filePath(replacedWindows.url)), second);
    assert((await content.updateInfo()).platforms["windows-x86_64"].url.endsWith(replacedWindows.url));
    assert.equal((await content.updateInfo()).platforms["windows-x86_64"].signature, secondSignature);

    fs.writeFileSync(source, first);
    fs.writeFileSync(dmgPath, dmg);
    const mac = await content.uploadRelease({ version: "0.1.3", platform: "darwin-universal", title: "Mac", notes: "", signature: firstSignature }, source, "TwoGether.app.tar.gz", { path: dmgPath, originalname: "TwoGether.dmg" });
    await content.publishRelease(mac.id);
    fs.writeFileSync(source, second);
    fs.writeFileSync(dmgPath, newDmg);
    const replacedMac = await content.uploadRelease({ version: "0.1.3", platform: "darwin-universal", title: "Mac 2", notes: "", signature: secondSignature }, source, "TwoGether.app.tar.gz", { path: dmgPath, originalname: "TwoGether.dmg" });
    assert.equal(replacedMac.id, mac.id);
    assert.equal((await content.snapshot()).releases.length, 2);
    assert.equal(fs.existsSync(filePath(mac.url)), false);
    assert.equal(fs.existsSync(filePath(mac.installerUrl)), false);
    assert.deepEqual(fs.readFileSync(filePath(replacedMac.installerUrl)), newDmg);
    const latest = await content.updateInfo();
    assert(latest.platforms["darwin-aarch64"].url.endsWith(replacedMac.url));
    assert.deepEqual(latest.platforms["darwin-aarch64"], latest.platforms["darwin-x86_64"]);
    assert(latest.installers["darwin-universal"].url.endsWith(replacedMac.installerUrl));
    assert(latest.platforms["windows-x86_64"].url.endsWith(replacedWindows.url));
    assert.equal((await (await db.content()).updateInfo()).platforms["darwin-aarch64"].signature, secondSignature);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
    await db.close();
  }
});

test("published manifests restore missing history and remain replaceable after restart", databaseTest, async () => {
  const db = await database();
  let legacyDb;
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "twogether-release-recovery-"));
  process.env.ADMIN_DATA_DIR = path.join(temp, "data");
  process.env.DOWNLOADS_DIR = path.join(temp, "downloads");
  process.env.CONTENT_SEED_PATH = path.join(temp, "no-seed.json");
  const signingKey = crypto.generateKeyPairSync("ed25519");
  const keyId = crypto.randomBytes(8);
  const publicKey = Buffer.concat([Buffer.from("Ed"), keyId, signingKey.publicKey.export({ type: "spki", format: "der" }).subarray(-32)]);
  process.env.UPDATER_PUBLIC_KEY = Buffer.from(`untrusted comment: test public key\n${publicKey.toString("base64")}\n`).toString("base64");
  const bytes = Buffer.from("replacement signed artifact");
  const digest = crypto.createHash("blake2b512").update(bytes).digest();
  const signature = Buffer.from(`untrusted comment: test signature\n${Buffer.concat([Buffer.from("ED"), keyId, crypto.sign(null, digest, signingKey.privateKey)]).toString("base64")}\n`).toString("base64");
  const latest = {
    version: "0.0.1", title: "First release", notes: "First release\n\nOriginal notes", pub_date: "2026-11-13T09:25:46.515Z",
    platforms: {
      "windows-x86_64": { url: "https://twogether.dacongya.cn/downloads/original.exe", signature: "previous-key-signature" },
      "darwin-aarch64": { url: "/downloads/original.app.tar.gz", signature: "previous-key-signature" },
      "darwin-x86_64": { url: "/downloads/original.app.tar.gz", signature: "previous-key-signature" },
      "linux-x86_64": { url: "/downloads/missing.AppImage.tar.gz", signature: "previous-key-signature" },
    },
    installers: { "darwin-universal": { url: "/downloads/original.dmg" } },
  };
  try {
    fs.mkdirSync(process.env.DOWNLOADS_DIR, { recursive: true });
    fs.writeFileSync(path.join(process.env.DOWNLOADS_DIR, "latest.json"), JSON.stringify(latest));
    fs.writeFileSync(path.join(process.env.DOWNLOADS_DIR, "original.exe"), "old artifact");
    const content = await db.content();
    const restored = await content.snapshot();
    assert.equal(restored.releases.length, 3);
    const windows = restored.releases.find(item => item.platform === "windows-x86_64");
    const mac = restored.releases.find(item => item.platform === "darwin-universal");
    assert.equal(windows.url, "/downloads/original.exe");
    assert.equal(windows.notes, "Original notes");
    assert.equal(windows.publishedAt, latest.pub_date);
    assert.equal(mac.installerUrl, "/downloads/original.dmg");
    // Missing artifacts still get a record so administrators can replace them.
    assert(restored.releases.some(item => item.platform === "linux-x86_64"));
    assert.deepEqual((await (await db.content()).snapshot()).releases, restored.releases);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(process.env.DOWNLOADS_DIR, "latest.json"), "utf8")), latest);

    // Existing database edits survive restarts, ignoring stale legacy files.
    windows.title = "Edited title";
    restored.releases = [windows, mac, { ...windows, id: "draft", url: "/downloads/draft.exe", publishedAt: undefined }];
    fs.mkdirSync(process.env.ADMIN_DATA_DIR, { recursive: true });
    fs.writeFileSync(path.join(process.env.ADMIN_DATA_DIR, "state.json"), JSON.stringify(restored));
    await db.prisma.desktopRelease.update({ where: { id: windows.id }, data: { title: "Edited title" } });
    const restarted = await db.content();
    assert.equal((await restarted.snapshot()).releases.length, 3);
    assert.equal((await restarted.snapshot()).releases.find(item => item.id === windows.id).title, "Edited title");
    // A new database imports missing history and keeps unpublished uploads intact.
    legacyDb = await database();
    const imported = await legacyDb.content();
    assert.equal((await imported.snapshot()).releases.length, 4);
    assert.equal((await imported.snapshot()).releases.find(item => item.id === windows.id).title, "Edited title");
    assert((await imported.snapshot()).releases.some(item => item.id === "draft" && !item.publishedAt));
    const source = path.join(temp, "replacement.exe");
    fs.writeFileSync(source, bytes);
    const replacement = await restarted.uploadRelease({ version: "0.0.1", platform: "windows-x86_64", title: "Replacement", notes: "New notes", signature }, source, "replacement.exe");
    assert.equal(replacement.id, windows.id);
    assert(replacement.publishedAt);
    assert((await restarted.updateInfo()).platforms["windows-x86_64"].url.endsWith(replacement.url));
    assert.equal((await restarted.updateInfo()).platforms["windows-x86_64"].signature, signature);
    assert.equal(fs.existsSync(path.join(process.env.DOWNLOADS_DIR, "original.exe")), false);
    assert.deepEqual((await restarted.updateInfo()).platforms["darwin-aarch64"], { ...latest.platforms["darwin-aarch64"], url: "https://twogether.dacongya.cn/downloads/original.app.tar.gz" });
    assert.deepEqual((await (await db.content()).snapshot()).releases, (await restarted.snapshot()).releases);

    // Recover legacy architecture-specific Mac uploads as separate releases.
    latest.platforms["darwin-x86_64"].url = "/downloads/intel.app.tar.gz";
    fs.writeFileSync(path.join(process.env.DOWNLOADS_DIR, "latest.json"), JSON.stringify(latest));
    fs.rmSync(path.join(process.env.ADMIN_DATA_DIR, "state.json"));
    await legacyDb.close();
    legacyDb = await database();
    const legacy = (await (await legacyDb.content()).snapshot()).releases;
    assert.equal(legacy.length, 4);
    assert(legacy.some(item => item.platform === "darwin-aarch64"));
    assert(legacy.some(item => item.platform === "darwin-x86_64"));
    assert(!legacy.some(item => item.platform === "darwin-universal"));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
    await db.close();
    if (legacyDb) await legacyDb.close();
  }
});
