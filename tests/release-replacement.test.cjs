const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { createRequire } = require("node:module");

const server = createRequire(path.resolve(__dirname, "../apps/server/package.json"));
server("reflect-metadata");
const { ContentService } = server("./dist/admin/content.service");

test("same-version uploads replace published installers and updater links", () => {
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
    const content = new ContentService();
    fs.writeFileSync(source, first);
    const windows = content.uploadRelease({ version: "0.1.3", platform: "windows-x86_64", title: "Windows", notes: "", signature: firstSignature }, source, "setup.exe");
    content.publishRelease(windows.id);
    assert.throws(() => {
      fs.writeFileSync(source, second);
      content.uploadRelease({ version: "0.1.3", platform: "windows-x86_64", title: "Windows", notes: "", signature: firstSignature }, source, "setup.exe");
    }, /签名校验失败/);
    assert(fs.existsSync(filePath(windows.url)));
    const replacedWindows = content.uploadRelease({ version: "0.1.3", platform: "windows-x86_64", title: "Windows 2", notes: "", signature: secondSignature }, source, "setup.exe");
    assert.equal(replacedWindows.id, windows.id);
    assert.notEqual(replacedWindows.url, windows.url);
    assert.equal(content.snapshot().releases.length, 1);
    assert.equal(fs.existsSync(filePath(windows.url)), false);
    assert.deepEqual(fs.readFileSync(filePath(replacedWindows.url)), second);
    assert(content.updateInfo().platforms["windows-x86_64"].url.endsWith(replacedWindows.url));
    assert.equal(content.updateInfo().platforms["windows-x86_64"].signature, secondSignature);

    fs.writeFileSync(source, first);
    fs.writeFileSync(dmgPath, dmg);
    const mac = content.uploadRelease({ version: "0.1.3", platform: "darwin-universal", title: "Mac", notes: "", signature: firstSignature }, source, "TwoGether.app.tar.gz", { path: dmgPath, originalname: "TwoGether.dmg" });
    content.publishRelease(mac.id);
    fs.writeFileSync(source, second);
    fs.writeFileSync(dmgPath, newDmg);
    const replacedMac = content.uploadRelease({ version: "0.1.3", platform: "darwin-universal", title: "Mac 2", notes: "", signature: secondSignature }, source, "TwoGether.app.tar.gz", { path: dmgPath, originalname: "TwoGether.dmg" });
    assert.equal(replacedMac.id, mac.id);
    assert.equal(content.snapshot().releases.length, 2);
    assert.equal(fs.existsSync(filePath(mac.url)), false);
    assert.equal(fs.existsSync(filePath(mac.installerUrl)), false);
    assert.deepEqual(fs.readFileSync(filePath(replacedMac.installerUrl)), newDmg);
    const latest = content.updateInfo();
    assert(latest.platforms["darwin-aarch64"].url.endsWith(replacedMac.url));
    assert.deepEqual(latest.platforms["darwin-aarch64"], latest.platforms["darwin-x86_64"]);
    assert(latest.installers["darwin-universal"].url.endsWith(replacedMac.installerUrl));
    assert(latest.platforms["windows-x86_64"].url.endsWith(replacedWindows.url));
    assert.equal(new ContentService().updateInfo().platforms["darwin-aarch64"].signature, secondSignature);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("published manifests restore missing history and remain replaceable after restart", () => {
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
    const content = new ContentService();
    const restored = content.snapshot();
    assert.equal(restored.releases.length, 3);
    const windows = restored.releases.find(item => item.platform === "windows-x86_64");
    const mac = restored.releases.find(item => item.platform === "darwin-universal");
    assert.equal(windows.url, "/downloads/original.exe");
    assert.equal(windows.notes, "Original notes");
    assert.equal(windows.publishedAt, latest.pub_date);
    assert.equal(mac.installerUrl, "/downloads/original.dmg");
    // Missing artifacts still get a record so administrators can replace them.
    assert(restored.releases.some(item => item.platform === "linux-x86_64"));
    assert.deepEqual(new ContentService().snapshot().releases, restored.releases);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(process.env.DOWNLOADS_DIR, "latest.json"), "utf8")), latest);

    // Preserve drafts and edited copy when only part of the management history is missing.
    windows.title = "Edited title";
    restored.releases = [windows, mac, { ...windows, id: "draft", url: "/downloads/draft.exe", publishedAt: undefined }];
    fs.writeFileSync(path.join(process.env.ADMIN_DATA_DIR, "state.json"), JSON.stringify(restored));
    const restarted = new ContentService();
    assert.equal(restarted.snapshot().releases.length, 4);
    assert.equal(restarted.snapshot().releases.find(item => item.id === windows.id).title, "Edited title");
    assert(restarted.snapshot().releases.some(item => item.id === "draft" && !item.publishedAt));
    const source = path.join(temp, "replacement.exe");
    fs.writeFileSync(source, bytes);
    const replacement = restarted.uploadRelease({ version: "0.0.1", platform: "windows-x86_64", title: "Replacement", notes: "New notes", signature }, source, "replacement.exe");
    assert.equal(replacement.id, windows.id);
    assert(replacement.publishedAt);
    assert(restarted.updateInfo().platforms["windows-x86_64"].url.endsWith(replacement.url));
    assert.equal(restarted.updateInfo().platforms["windows-x86_64"].signature, signature);
    assert.equal(fs.existsSync(path.join(process.env.DOWNLOADS_DIR, "original.exe")), false);
    assert.deepEqual(restarted.updateInfo().platforms["darwin-aarch64"], { ...latest.platforms["darwin-aarch64"], url: "https://twogether.dacongya.cn/downloads/original.app.tar.gz" });
    assert.deepEqual(new ContentService().snapshot().releases, restarted.snapshot().releases);

    // Recover legacy architecture-specific Mac uploads as separate releases.
    latest.platforms["darwin-x86_64"].url = "/downloads/intel.app.tar.gz";
    fs.writeFileSync(path.join(process.env.DOWNLOADS_DIR, "latest.json"), JSON.stringify(latest));
    fs.rmSync(path.join(process.env.ADMIN_DATA_DIR, "state.json"));
    const legacy = new ContentService().snapshot().releases;
    assert.equal(legacy.length, 4);
    assert(legacy.some(item => item.platform === "darwin-aarch64"));
    assert(legacy.some(item => item.platform === "darwin-x86_64"));
    assert(!legacy.some(item => item.platform === "darwin-universal"));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
