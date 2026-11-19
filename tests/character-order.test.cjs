const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createRequire } = require("node:module");
const path = require("node:path");
const server = createRequire(path.resolve(__dirname, "../apps/server/package.json"));
const { ContentState } = server("./dist/admin/content-state");
const { database, databaseTest } = require("./helpers/database.cjs");
const fs = require("node:fs"), os = require("node:os");

test("draft sorting validates complete membership and publishes order without altering access or action metadata", () => {
  const characters = ["first", "second", "third"].map((id, index) => ({ id, name: id, gender: "male", enabled: true, restricted: index === 1, accessMode: index === 1 ? "request" : "public", defaultActionId: "idle", actions: [{ id: "idle", name: "Idle", enabled: true, fps: 24, loop: true, sha256: "a".repeat(64) }] }));
  const state = { characters, catalog: { revision: "original", characters: structuredClone(characters) }, shareQuotes: [] };
  const content = new ContentState(state);
  for (const characterIds of [null, ["first"], ["first", "first", "third"], ["first", "second", "foreign"], ["first", "second", 1]]) {
    assert.throws(() => content.reorderCharacters({ characterIds }), /角色列表已变化/);
    assert.deepEqual(state.characters.map(item => item.id), ["first", "second", "third"]);
  }
  const expected = ["third", "first", "second"];
  content.reorderCharacters({ characterIds: expected });
  assert.deepEqual(state.characters.map(item => item.id), expected);
  assert.deepEqual(content.catalog().characters.map(item => item.id), ["first", "second", "third"]);
  const catalog = content.publish();
  assert.deepEqual(catalog.characters.map(item => item.id), expected);
  assert.deepEqual(catalog.characters[2], characters[1]);
  assert.notEqual(catalog.revision, "original");
  assert.equal(content.publish().revision, catalog.revision);
});

test("database order persists across restarts, reaches public downloads after publish and keeps permission filtering", databaseTest, async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "twogether-character-order-"));
  const keys = ["DOWNLOADS_DIR", "ADMIN_DATA_DIR", "CONTENT_SEED_PATH"];
  const previous = keys.map(key => process.env[key]);
  for (const key of keys) process.env[key] = path.join(temp, key);
  const db = await database();
  try {
    const content = await db.content();
    for (const id of ["first", "second", "order"]) await content.putCharacter(id, { name: id, gender: "male", enabled: true, accessMode: id === "second" ? "request" : "public" });
    for (const characterId of ["first", "second", "order"]) await db.prisma.contentAction.create({ data: { stage: "draft", characterId, id: "idle", name: "Idle", enabled: true, loop: true, fps: 24, frameCount: 1, sha256: "a".repeat(64), url: `/downloads/content/${"a".repeat(64)}.zip`, preview: `/downloads/content/${"a".repeat(64)}.png`, sortOrder: 0 } });
    await content.publish();
    const updates = []; const subscription = content.updates.subscribe(event => updates.push(event));
    await content.reorderCharacters({ characterIds: ["order", "second", "first"] });
    assert.equal(updates.length, 0);
    const reloaded = await db.content();
    assert.deepEqual((await reloaded.snapshot()).characters.map(item => item.id), ["order", "second", "first"]);
    assert.deepEqual((await reloaded.catalog()).characters.map(item => item.id), ["first", "second", "order"]);
    await content.publish();
    assert.equal(updates.length, 1);
    assert.deepEqual((await reloaded.catalog()).characters.map(item => item.id), ["order", "second", "first"]);
    assert.deepEqual((await reloaded.visibleCatalog()).characters.map(item => item.id), ["order", "first"]);
    assert.deepEqual((await reloaded.visibleCatalog({ enabled: true, grants: [{ characterId: "second" }] })).characters.map(item => item.id), ["order", "second", "first"]);
    const rows = await db.prisma.contentCharacter.findMany({ where: { stage: "published" }, orderBy: { sortOrder: "asc" } });
    assert.deepEqual(rows.map(item => [item.id, item.sortOrder]), [["order", 0], ["second", 1], ["first", 2]]);
    subscription.unsubscribe();
  } finally {
    await db.close();
    keys.forEach((key, index) => { if (previous[index] === undefined) delete process.env[key]; else process.env[key] = previous[index]; });
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
