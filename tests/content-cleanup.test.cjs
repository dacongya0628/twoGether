const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createRequire } = require("node:module");
const server = createRequire(path.resolve(__dirname, "../apps/server/package.json"));
const { database, databaseTest } = require("./helpers/database.cjs");
const { ContentRepository } = server("./dist/admin/content.repository");
const { ContentService } = server("./dist/admin/content.service");
const { zipSync } = server("fflate");
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6s1sAAAAASUVORK5CYII=", "base64");

/** Keep cleanup tests inside disposable databases and temporary resource directories. */
async function withContent(work) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "twogether-content-cleanup-"));
  const previous = Object.fromEntries(["ADMIN_DATA_DIR", "DOWNLOADS_DIR", "CONTENT_SEED_PATH"].map((key) => [key, process.env[key]]));
  process.env.ADMIN_DATA_DIR = path.join(directory, "admin");
  process.env.DOWNLOADS_DIR = path.join(directory, "downloads");
  process.env.CONTENT_SEED_PATH = path.join(directory, "no-seed.json");
  let db;
  try {
    db = await database();
    const repository = new ContentRepository(db.prisma);
    const content = new ContentService(repository);
    await content.onModuleInit();
    const resources = path.join(process.env.DOWNLOADS_DIR, "content");
    // Different frame counts produce distinct valid, content-addressed archives.
    const upload = async (character, action, count = 1) => {
      const archive = path.join(directory, "upload.zip");
      fs.writeFileSync(archive, zipSync(Object.fromEntries(Array.from({ length: count }, (_, index) => [`${index}.png`, png]))));
      return content.uploadAction(character, action, { name: action, fps: 24, loop: true, enabled: true }, archive);
    };
    // Check both members of an animation without depending on archive byte size.
    const filesExist = (action, expected) => {
      for (const extension of ["zip", "png"]) assert.equal(fs.existsSync(path.join(resources, `${action.sha256}.${extension}`)), expected);
    };
    await work({ db, content, repository, resources, directory, upload, filesExist });
  } finally {
    if (db) await db.close();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test("startup cleans historic orphan files and preserves draft resources and unrelated files", databaseTest, () => withContent(async ({ db, content, resources, upload, filesExist }) => {
  await content.putCharacter("private", { name: "private", gender: "female", enabled: false, restricted: true });
  const action = await upload("private", "idle");
  await content.putAction("private", "idle", { name: "idle", fps: 24, loop: true, enabled: false });
  const orphan = "a".repeat(64);
  for (const extension of ["zip", "png"]) fs.writeFileSync(path.join(resources, `${orphan}.${extension}`), "orphan");
  const protectedFiles = [path.join(resources, "notes.txt"), path.join(resources, "custom.png"), path.join(resources, "b".repeat(64) + ".jpg"), path.join(process.env.DOWNLOADS_DIR, "installer.exe"), path.join(process.env.DOWNLOADS_DIR, "contact-test.png")];
  for (const file of protectedFiles) fs.writeFileSync(file, "preserve");
  const protectedDirectory = path.join(resources, "c".repeat(64) + ".zip");
  fs.mkdirSync(protectedDirectory);
  fs.writeFileSync(path.join(protectedDirectory, "keep"), "preserve");
  await db.content();
  filesExist(action, true);
  for (const extension of ["zip", "png"]) assert.equal(fs.existsSync(path.join(resources, `${orphan}.${extension}`)), false);
  for (const file of protectedFiles) assert.equal(fs.readFileSync(file, "utf8"), "preserve");
  assert.equal(fs.readFileSync(path.join(protectedDirectory, "keep"), "utf8"), "preserve");
  assert.equal((await content.snapshot()).characters[0].enabled, false);
}));

test("deleting characters waits for publication and the last shared reference", databaseTest, () => withContent(async ({ db, content, upload, filesExist }) => {
  for (const id of ["first", "second"]) await content.putCharacter(id, { name: id, gender: "male", enabled: true });
  const first = await upload("first", "idle");
  const second = await upload("second", "idle");
  assert.equal(first.sha256, second.sha256);
  await content.publish();
  await content.deleteCharacter("first");
  assert.equal(await db.prisma.contentCharacter.count({ where: { stage: "draft", id: "first" } }), 0);
  assert.equal(await db.prisma.contentAction.count({ where: { stage: "draft", characterId: "first" } }), 0);
  assert.equal(await db.prisma.contentCharacter.count({ where: { stage: "published", id: "first" } }), 1);
  filesExist(first, true);
  await content.publish();
  filesExist(first, true);
  await content.deleteCharacter("second");
  filesExist(first, true);
  await content.publish();
  filesExist(first, false);
  assert.equal(await db.prisma.contentCharacter.count(), 0);
  assert.equal(await db.prisma.contentAction.count(), 0);
  await content.putCharacter("draft", { name: "draft", gender: "male", enabled: true });
  const draft = await upload("draft", "idle");
  await content.deleteCharacter("draft");
  filesExist(draft, false);
}));

test("action deletion and replacement preserve published bytes and transaction rollback", databaseTest, () => withContent(async ({ content, repository, upload, filesExist, resources }) => {
  await content.putCharacter("owner", { name: "owner", gender: "male", enabled: true });
  const original = await upload("owner", "idle");
  const wave = await upload("owner", "wave", 2);
  await content.publish();
  await content.deleteAction("owner", "wave");
  filesExist(wave, true);
  await content.publish();
  filesExist(wave, false);
  const replacement = await upload("owner", "idle", 3);
  filesExist(original, true);
  filesExist(replacement, true);
  await content.publish();
  filesExist(original, false);
  filesExist(replacement, true);
  const mutate = repository.mutate.bind(repository);
  repository.mutate = (work) => mutate(async (state) => { await work(state); throw new Error("simulated rollback"); });
  await assert.rejects(upload("owner", "idle", 4), /simulated rollback/);
  repository.mutate = mutate;
  assert.equal((await content.snapshot()).characters[0].actions[0].sha256, replacement.sha256);
  filesExist(replacement, true);
  assert.equal(fs.readdirSync(resources).length, 4);
  await content.putAction("owner", "idle", { name: "idle", fps: 24, loop: true, enabled: true });
  assert.equal(fs.readdirSync(resources).length, 2);
  await content.deleteAction("owner", "idle");
  await assert.rejects(content.publish(), /默认动作/);
  filesExist(replacement, true);
}));

test("cleanup failures keep committed edits successful and retry on the next save", databaseTest, () => withContent(async ({ content, repository, resources }) => {
  const orphan = path.join(resources, "d".repeat(64) + ".zip");
  fs.writeFileSync(orphan, "orphan");
  const warnings = [];
  content.logger.warn = (message) => warnings.push(message);
  const mutate = repository.mutate.bind(repository);
  let calls = 0;
  repository.mutate = (work) => ++calls === 2 ? Promise.reject(new Error("cleanup unavailable")) : mutate(work);
  await content.putCharacter("saved", { name: "saved", gender: "female", enabled: true });
  assert.equal((await content.snapshot()).characters[0].id, "saved");
  assert.equal(fs.existsSync(orphan), true);
  assert.equal(warnings.length, 1);
  repository.mutate = mutate;
  await content.putCharacter("saved", { name: "saved", gender: "female", enabled: true });
  assert.equal(fs.existsSync(orphan), false);
}));

test("cleanup rechecks references committed by a concurrent upload", databaseTest, () => withContent(async ({ content, repository, upload, filesExist }) => {
  for (const id of ["old", "new"]) await content.putCharacter(id, { name: id, gender: "male", enabled: true });
  const original = await upload("old", "idle");
  const mutate = repository.mutate.bind(repository);
  let releaseCleanup, signalCleanup, calls = 0;
  const cleanupBlocked = new Promise((resolve) => { signalCleanup = resolve; });
  const resumeCleanup = new Promise((resolve) => { releaseCleanup = resolve; });
  repository.mutate = async (work) => {
    if (++calls === 2) { signalCleanup(); await resumeCleanup; }
    return mutate(work);
  };
  const deletion = content.deleteCharacter("old");
  try {
    await cleanupBlocked;
    const uploaded = await upload("new", "idle");
    assert.equal(uploaded.sha256, original.sha256);
  } finally {
    releaseCleanup();
    await deletion;
    repository.mutate = mutate;
  }
  filesExist(original, true);
  assert.equal((await content.snapshot()).characters[0].id, "new");
}));
