const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createRequire } = require("node:module");
const server = createRequire(path.resolve(__dirname, "../apps/server/package.json"));
server("reflect-metadata");
const { database, databaseTest } = require("./helpers/database.cjs");
const hashes = {
  "male/heart": "406aba2eed3b31f2b5980b464a0c36e625a06d9f7c5171f88686e6a0d17a29cc",
  "male/wave": "eb792ef9e320d3bd06aa9f2e62e4bc5759dfcc4e7d6dd5fd15c48e2deeda3c0b",
  "female/wave": "c6cb623d7da59b003649cc67b9170c8ac97b7a10adf5ca065f35caabe3ea6580",
};

// Restart with persisted draft and published state, without using deployment data.
test("deployment retires original actions, repairs their default and preserves uploaded replacements", databaseTest, async () => {
  const db = await database();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "twogether-builtin-actions-"));
  const previous = Object.fromEntries(["ADMIN_DATA_DIR", "DOWNLOADS_DIR", "CONTENT_SEED_PATH"].map((key) => [key, process.env[key]]));
  process.env.ADMIN_DATA_DIR = path.join(directory, "data");
  process.env.DOWNLOADS_DIR = path.join(directory, "downloads");
  process.env.CONTENT_SEED_PATH = path.join(directory, "no-seed.json");
  fs.mkdirSync(process.env.ADMIN_DATA_DIR);
  // Keep arbitrary edited metadata while matching only the original archive bytes.
  const action = (character, id) => ({ id, name: id, fps: 24, loop: id === "idle", enabled: true, frameCount: 1, sha256: hashes[`${character}/${id}`] || "a".repeat(64), url: "/archive.zip", preview: "/preview.png" });
  const characters = ["male", "female"].map((id) => ({
    id, gender: id, name: id, enabled: true, defaultActionId: "wave",
    actions: ["idle", "wave", "heart"].map((actionId) => action(id, actionId)),
  }));
  const state = { characters: structuredClone(characters), catalog: { revision: "original", characters }, releases: [], latest: null, instructions: "custom instructions" };
  // A replacement upload with the same ID must survive; only the published original is retired.
  state.characters[0].actions.find((item) => item.id === "wave").sha256 = "b".repeat(64);
  fs.writeFileSync(path.join(process.env.ADMIN_DATA_DIR, "state.json"), JSON.stringify(state));
  try {
    const service = await db.content();
    const snapshot = await service.snapshot();
    assert.deepEqual(snapshot.catalog.characters.map((item) => item.actions.map((item) => item.id)), [["idle"], ["idle", "heart"]]);
    assert.deepEqual(snapshot.characters[0].actions.map((item) => item.id), ["idle", "wave"]);
    assert.equal(snapshot.characters[0].defaultActionId, "wave");
    assert(snapshot.catalog.characters.every((item) => item.defaultActionId === "idle" && item.actions[0].loop));
    assert.notEqual(snapshot.catalog.revision, "original");
    assert.equal(snapshot.instructions, "custom instructions");
    assert.deepEqual(await (await db.content()).snapshot(), snapshot);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    fs.rmSync(directory, { recursive: true, force: true });
    await db.close();
  }
});
