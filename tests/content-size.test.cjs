const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const server = createRequire(path.resolve(__dirname, "../apps/server/package.json"));
server("reflect-metadata");

test("an expanded archive above the desktop limit is rejected before saving artwork or metadata", () => {
  const source = fs.readFileSync(server.resolve("./dist/admin/content-state"), "utf8");
  const exports = {};
  const png = Buffer.alloc(33);
  Buffer.from("89504e470d0a1a0a", "hex").copy(png);
  png.write("IHDR", 12); png.writeUInt32BE(32, 16); png.writeUInt32BE(32, 20);
  let writes = 0;
  vm.runInNewContext(source, { exports, process: { env: {} }, Buffer, structuredClone, require: (name) => {
    if (name === "node:fs") return { ...require(name), readFileSync: () => Buffer.alloc(1), writeFileSync: () => { writes++; } };
    if (name === "fflate") return { unzipSync: () => ({ "frame.png": png }), zipSync: () => ({ byteLength: 270 * 1024 * 1024 + 1 }) };
    return server(name);
  } });
  const state = { characters: [{ id: "test", name: "Test", actions: [] }] };
  const content = new exports.ContentState(state);
  assert.throws(() => content.uploadAction("test", "idle", { name: "Idle", fps: 24, loop: true, enabled: true }, "fixture.zip"), (error) => error.getStatus() === 400 && /270MB/.test(error.message));
  assert.equal(writes, 0);
  assert.equal(state.characters[0].actions.length, 0);
});
