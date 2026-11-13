const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const { createHash, webcrypto } = require("node:crypto");
const desktop = path.resolve(__dirname, "../apps/desktop");
const ts = createRequire(path.join(desktop, "package.json"))("typescript");

// Exercise the real download and integrity checks without browser cache dependencies.
function fixture(website, api) {
  const requests = [];
  const bytes = Buffer.from("resource archive");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const action = { sha256, url: `/downloads/content/${sha256}.zip` };
  const source = fs.readFileSync(path.join(desktop, "src/character/content.ts"), "utf8").replaceAll("import.meta.env", "environment");
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const exports = {};
  vm.runInNewContext(code + "\nread = async () => undefined; write = async () => {}; exports.fetchPack = fetchPack;", {
    exports, environment: { VITE_SAY_PAGE_URL: website }, URL, AbortSignal, crypto: webcrypto, Uint8Array,
    require: name => name === "../api/client" ? { apiBaseUrl: () => api } : {},
    fetch: async url => { requests.push(url.href); return new Response(bytes); },
  });
  return { requests, action, fetchPack: exports.fetchPack };
}

test("resource archives use the website port when the API runs on a separate port", async () => {
  const f = fixture("http://127.0.0.1:5926", "http://127.0.0.1:9424/api/v1");
  await f.fetchPack(f.action);
  assert.equal(f.requests[0], "http://127.0.0.1:5926" + f.action.url);
  await assert.rejects(f.fetchPack({ ...f.action, sha256: "0".repeat(64) }), /资源完整性校验失败/);
});

test("resource archives retain the API origin fallback without a website override", async () => {
  const f = fixture(undefined, "https://twogether.dacongya.cn/api/v1");
  await f.fetchPack(f.action);
  assert.equal(f.requests[0], "https://twogether.dacongya.cn" + f.action.url);
});
