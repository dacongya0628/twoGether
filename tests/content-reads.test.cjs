const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createRequire } = require("node:module");
const server = createRequire(path.resolve(__dirname, "../apps/server/package.json"));
server("reflect-metadata");
const { ContentRepository } = server("./dist/admin/content.repository");
const { ContentService } = server("./dist/admin/content.service");

/** Record table reads while exercising the production repository and response mapping. */
function fixture() {
  const calls = [], date = new Date("2026-11-17T00:00:00Z");
  const settings = { initialized: true, contentRevision: "fixture", instructions: "Install", developerName: "Test", developerEmail: "test@example.com", wechatQr: "", qqQr: "" };
  const characters = ["draft", "published"].flatMap(stage => [false, true].map(restricted => {
    const id = restricted ? "private" : "public", hash = (restricted ? "a" : "b").repeat(64);
    return { stage, id, name: id, gender: "female", enabled: true, restricted, accessMode: restricted ? "invite" : "public", defaultActionId: "idle", sortOrder: 0,
      actions: [{ stage, characterId: id, id: "idle", name: "Idle", fps: 24, loop: true, enabled: true, sortOrder: 0, sha256: hash, frameCount: 1, url: `/downloads/content/${hash}.zip`, preview: `/downloads/content/${hash}.png` }] };
  }));
  const release = { id: "release", version: "0.0.2", platform: "windows-x86_64", title: "Release", notes: "Notes", instructions: "Install", url: "/downloads/setup.exe", signature: "fixture", sortOrder: 0, createdAt: date, publishedAt: date, installerUrl: null };
  const update = { version: "0.0.2", title: "Release", notes: "Notes", publishedAt: date, artifacts: [{ kind: "update", platform: "windows-x86_64", url: "/downloads/setup.exe", signature: "fixture", version: null, title: null, notes: null, instructions: null, publishedAt: null }] };
  const prisma = {
    $transaction: async (work, options) => { assert.equal(options.isolationLevel, "RepeatableRead"); return work(prisma); },
    siteSettings: { findUniqueOrThrow: async () => { calls.push("settings"); return settings; } },
    contentCharacter: { findMany: async args => { calls.push("characters"); return characters.filter(item => !args.where || item.stage === args.where.stage); } },
    desktopRelease: { findMany: async () => { calls.push("releases"); return [release]; } },
    desktopUpdate: { findUnique: async () => { calls.push("update"); return update; } },
    contentAction: { findFirst: async ({ where, select }) => {
      calls.push("resource");
      assert.deepEqual(select, { id: true });
      assert.equal(where.OR.length, 2);
      const character = characters.find(item => item.stage === where.stage
        && (!where.character || where.character.OR.some(rule => rule.restricted === item.restricted || rule.id?.in.includes(item.id)))
        && item.actions.some(action => where.OR.some(rule => rule.url === action.url || rule.preview === action.preview)));
      return character ? { id: "idle" } : null;
    } },
  };
  const repository = new ContentRepository(prisma), content = new ContentService(repository);
  return { repository, content, calls, characters, settings };
}

for (const [method, tables] of [
  ["developerInfo", ["settings"]],
  ["downloadInfo", ["settings", "update"]],
  ["updateInfo", ["settings", "update"]],
  ["catalog", ["settings", "characters"]],
  ["snapshot", ["settings", "characters", "releases", "update"]],
]) {
  test(`${method} preserves its response without unrelated table reads`, async () => {
    const f = fixture();
    const legacy = new ContentService({ read: work => f.repository.read(work) });
    const expected = await legacy[method]();
    f.calls.length = 0;
    assert.deepEqual(await f.content[method](), expected);
    assert.deepEqual(f.calls, tables);
  });
}

test("published reads exclude drafts and return detached responses, with no stale process cache", async () => {
  const f = fixture();
  assert.deepEqual((await f.content.catalog()).characters.map(item => item.id), ["public", "private"]);
  const first = await f.content.catalog();
  first.characters[0].actions[0].name = "Local edit";
  assert.equal((await f.content.catalog()).characters[0].actions[0].name, "Idle");
  f.characters.find(item => item.stage === "published").name = "Changed";
  assert.equal((await f.content.catalog()).characters[0].name, "Changed");
  f.settings.initialized = false;
  await assert.rejects(f.content.developerInfo(), /not been initialized/);
});

test("file authorization makes one targeted read and immediately observes grants, removal and stage", async () => {
  const f = fixture(), privateFile = `${"a".repeat(64)}.zip`, publicFile = `${"b".repeat(64)}.png`;
  const user = { enabled: true, grants: [{ characterId: "private" }] };
  assert((await f.content.resource(publicFile)).endsWith(publicFile));
  await assert.rejects(f.content.resource(privateFile), error => error.getStatus() === 404);
  assert((await f.content.resource(privateFile, user)).endsWith(privateFile));
  user.enabled = false;
  await assert.rejects(f.content.resource(privateFile, user), error => error.getStatus() === 404);
  user.enabled = true; user.grants = [];
  await assert.rejects(f.content.resource(privateFile, user), error => error.getStatus() === 404);
  assert((await f.content.resource(privateFile, null, true)).endsWith(privateFile));
  f.characters.splice(f.characters.findIndex(item => item.stage === "published" && item.id === "private"), 1);
  user.grants = [{ characterId: "private" }];
  await assert.rejects(f.content.resource(privateFile, user), error => error.getStatus() === 404);
  assert((await f.content.resource(privateFile, null, true)).endsWith(privateFile));
  await assert.rejects(f.content.resource("../invalid.zip"), error => error.getStatus() === 404);
  assert.deepEqual(f.calls, Array(8).fill("resource"));
});
