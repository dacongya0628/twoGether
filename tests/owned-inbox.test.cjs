const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const desktop = createRequire(path.resolve(__dirname, "../apps/desktop/package.json"));
const vue = desktop("vue");

/** Execute the actual composables with controlled authentication and network timing. */
function fixture() {
  const requests = [], streams = [], revision = vue.ref("first"), user = vue.ref(null), exports = {};
  const ts = desktop("typescript");
  const source = fs.readFileSync(path.resolve(__dirname, "../apps/desktop/src/desktop/owned-inbox.ts"), "utf8");
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, {
    exports, AbortController, setTimeout, clearTimeout,
    require: name => name === "vue" ? vue
      : name === "./user" ? { desktopUser: user }
      : name === "../character/animations" ? { contentRevision: revision }
      : {
        issueInboxCode: (token, signal) => new Promise((resolve, reject) => requests.push({ token, signal, resolve, reject })),
        subscribeInbox: (code, handlers, character, token) => {
          const stream = { code, handlers, character, token, closed: false };
          streams.push(stream);
          return () => { stream.closed = true; };
        },
      },
  });
  return { ...exports, requests, streams, revision, user };
}

test("owned inbox discards stale issuance and retries without advertising a legacy code", async () => {
  const f = fixture(), scope = vue.effectScope(), token = vue.ref("first");
  const state = scope.run(() => f.useOwnedInbox(token));
  try {
    token.value = "second";
    assert.equal(f.requests[0].signal.aborted, true);
    f.requests[0].resolve("stale");
    await Promise.resolve();
    assert.equal(state.code.value, "");
    f.requests[1].reject(new Error("offline"));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.issueFailed.value, true);
    state.retryIssue();
    f.requests[2].resolve("V2-current");
    await Promise.resolve();
    assert.equal(state.code.value, "V2-current");
    token.value = undefined;
    assert.equal(state.code.value, "");
    token.value = "third";
    scope.stop();
    f.requests[3].resolve("closed");
    await Promise.resolve();
    assert.equal(state.code.value, "");
  } finally { scope.stop(); }
});

test("owned stream reconnects for character/actions, ignores closed deliveries and cleans up", () => {
  const f = fixture(), scope = vue.effectScope();
  const token = vue.ref("owner"), code = vue.ref("V2-code"), character = vue.ref("");
  const mails = [];
  scope.run(() => f.useOwnedInboxStream(token, code, character, {
    onMessage: (...args) => mails.push(args), onAction() {},
  }));
  try {
    assert.equal(f.streams.length, 0);
    character.value = "male";
    f.streams[0].handlers.onMessage("hello", "id");
    f.streams[0].handlers.onMessage("no event");
    assert.deepEqual(mails, [["hello", "id", undefined]]);
    f.revision.value = "new-action";
    assert.equal(f.streams[0].closed, true);
    f.streams[0].handlers.onMessage("late", "old");
    character.value = "female";
    assert.equal(f.streams[1].closed, true);
    token.value = undefined;
    assert.equal(f.streams[2].closed, true);
    assert.equal(f.streams.length, 3);
    assert.deepEqual(mails, [["hello", "id", undefined]]);
  } finally { scope.stop(); }
});
