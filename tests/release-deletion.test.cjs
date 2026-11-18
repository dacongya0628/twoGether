const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { createRequire } = require("node:module");
const server = createRequire(path.resolve(__dirname, "../apps/server/package.json"));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "twogether-release-delete-"));
process.env.DOWNLOADS_DIR = path.join(temp, "downloads");
process.env.ADMIN_DATA_DIR = path.join(temp, "data");
process.env.CONTENT_SEED_PATH = path.join(temp, "none.json");
const { database, databaseTest } = require("./helpers/database.cjs");
const { ContentRepository } = server("./dist/admin/content.repository");

// Real database records and files cover drafts, current downloads, replacement drafts and restarts.
test("delete any installer record, preserve shared files and withdraw only matching platforms", databaseTest, async () => {
  const db = await database();
  const repository = new ContentRepository(db.prisma);
  const disk = (url) => path.join(process.env.DOWNLOADS_DIR, path.basename(url));
  const release = (platform, url, version = "0.0.5") => ({ id: crypto.randomUUID(), platform, version, url, title: platform, notes: "notes", signature: "test", instructions: "install", createdAt: "2026-11-18T00:00:00.000Z" });
  try {
    const content = await db.content();
    const windows = release("windows-x86_64", "/downloads/legacy.exe");
    const mac = { ...release("darwin-universal", "/downloads/TwoGether_test.app.tar.gz"), installerUrl: "/downloads/TwoGether_test.dmg" };
    const draft = release("windows-x86_64", "/downloads/TwoGether_draft.exe", "0.0.6");
    const old = { ...release("windows-x86_64", "/downloads/TwoGether_old.exe", "0.0.4"), publishedAt: windows.createdAt };
    const shared = { ...release("linux-x86_64", old.url, "0.0.4") };
    for (const url of [windows.url, mac.url, mac.installerUrl, draft.url, old.url]) fs.writeFileSync(disk(url), "artifact");
    fs.writeFileSync(disk(mac.url) + ".sig", "signature");
    fs.writeFileSync(path.join(process.env.DOWNLOADS_DIR, "keep.txt"), "unrelated");
    await repository.mutate((state) => { state.releases = [windows, mac, draft, old, shared]; });
    await content.publishRelease(windows.id);
    await content.publishRelease(mac.id);
    await content.deleteRelease(draft.id);
    assert.equal(fs.existsSync(disk(draft.url)), false);
    assert((await content.updateInfo("windows-x86_64")).platforms["windows-x86_64"]);
    await content.deleteRelease(old.id);
    assert.equal(fs.existsSync(disk(old.url)), true);
    await content.deleteRelease(shared.id);
    assert.equal(fs.existsSync(disk(old.url)), false);
    // A same-version replacement keeps its previous published URL until publication or deletion.
    const replaced = "/downloads/TwoGether_replacement.exe";
    fs.writeFileSync(disk(replaced), "replacement");
    await repository.mutate((state) => { state.releases.find((item) => item.id === windows.id).url = replaced; });
    await content.deleteRelease(windows.id);
    assert.equal(fs.existsSync(disk(windows.url)), false);
    assert.equal(fs.existsSync(disk(replaced)), false);
    assert.equal(await content.updateInfo("windows-x86_64"), null);
    assert((await content.downloadInfo()).packages["darwin-universal"]);
    await assert.rejects(content.deleteRelease(windows.id), /版本不存在/);
    await content.deleteRelease(mac.id);
    for (const url of [mac.url, mac.installerUrl]) assert.equal(fs.existsSync(disk(url)), false);
    assert.equal(fs.existsSync(disk(mac.url) + ".sig"), false);
    assert.equal(await content.updateInfo(), null);
    assert.equal(JSON.parse(fs.readFileSync(path.join(process.env.DOWNLOADS_DIR, "latest.json"), "utf8")), null);
    assert.equal((await (await db.content()).snapshot()).releases.length, 0);
    assert.deepEqual((await content.downloadInfo()).packages, {});
    assert.equal(fs.readFileSync(path.join(process.env.DOWNLOADS_DIR, "keep.txt"), "utf8"), "unrelated");
  } finally { await db.close(); fs.rmSync(temp, { recursive: true, force: true }); }
});
