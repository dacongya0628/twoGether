const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const source = fs.readFileSync(path.resolve(__dirname, "../apps/desktop/src/views/PanelWindow.vue"), "utf8");

/** Execute the panel's real name handlers with persistent local and profile fixtures. */
function fixture() {
  const saved = { ownerName: "" }, writes = [], greetings = [];
  const context = {
    ownerName: { value: "" }, nicknameDraft: { value: "Random" },
    nicknameStatus: { value: "" }, nicknameBusy: { value: false },
    desktopUser: { value: { nickname: "Random" } }, offline: false,
    loadPetState: async () => ({ ...saved }),
    savePetState: async patch => Object.assign(saved, patch),
    resetSelfTest() {}, EVENT_OWNER_NAME: "name",
    emitTo: async (_window, _event, payload) => greetings.push(payload.name),
  };
  context.saveNickname = async name => {
    writes.push(name);
    if (context.offline) throw new Error("offline");
    context.desktopUser.value = { nickname: name.trim() };
  };
  for (const name of ["onOwnerNameChange", "updateNickname"]) {
    const fn = source.match(new RegExp(`async function ${name}\\(\\)[\\s\\S]*?\\n\\}`))?.[0];
    assert(fn);
    vm.runInNewContext(fn, context);
  }
  return { context, saved, writes, greetings };
}

test("first-use name saves locally and to the profile without saving again in preferences", async () => {
  const f = fixture();
  f.context.ownerName.value = "  New name  ";
  await f.context.onOwnerNameChange();
  assert.equal(f.saved.ownerName, "New name");
  assert.equal(f.context.nicknameDraft.value, "New name");
  assert.equal(f.context.desktopUser.value.nickname, "New name");
  assert.deepEqual(f.greetings, ["New name"]);
  await f.context.onOwnerNameChange();
  assert.deepEqual(f.writes, ["New name"]);
});

test("offline name persists on reopen and can be retried from preferences", async () => {
  const f = fixture();
  f.context.offline = true;
  f.context.ownerName.value = "Offline name";
  await f.context.onOwnerNameChange();
  assert.equal(f.saved.ownerName, "Offline name");
  assert.match(f.context.nicknameStatus.value, /昵称同步失败/);
  const initialization = source.match(/  ownerName.value = state.ownerName[^\n]+\n  nicknameDraft.value = [^\n]+/)[0];
  f.context.state = f.saved;
  f.context.nicknameDraft.value = "Random";
  vm.runInNewContext(initialization, f.context);
  assert.equal(f.context.nicknameDraft.value, "Offline name");
  f.context.offline = false;
  await f.context.updateNickname();
  assert.equal(f.context.desktopUser.value.nickname, "Offline name");
  assert.equal(f.saved.ownerName, "Offline name");
  assert.equal(f.context.nicknameStatus.value, "昵称已保存");
});

test("late catalog synchronization preserves the entered name and preferences draft", async () => {
  const f = fixture();
  const callback = source.match(/void syncContent\(""\)\.then\(\(\) => \{([\s\S]*?)\n  \}\)\.catch/)[1];
  Object.assign(f.context, { refreshDiscovery() {}, characterId: { value: "" }, contentStatus: { value: "" } });
  f.context.ownerName.value = "New name";
  f.context.nicknameDraft.value = "New name";
  await vm.runInNewContext(`(async () => { ${callback} })()`, f.context);
  assert.equal(f.context.nicknameDraft.value, "New name");
  assert.equal(f.context.ownerName.value, "New name");
  f.context.ownerName.value = "";
  await vm.runInNewContext(`(async () => { ${callback} })()`, f.context);
  assert.equal(f.context.ownerName.value, "Random");
  assert.equal(f.saved.ownerName, "Random");
});

test("preferences name changes keep the greeting synchronized without duplicate requests", async () => {
  const f = fixture();
  f.context.nicknameDraft.value = "Preferences name";
  await f.context.updateNickname();
  assert.equal(f.saved.ownerName, "Preferences name");
  assert.equal(f.context.ownerName.value, "Preferences name");
  assert.equal(f.context.nicknameDraft.value, "Preferences name");
  assert.deepEqual(f.writes, ["Preferences name"]);
});

test("empty greeting names do not send an invalid empty profile nickname", async () => {
  const f = fixture();
  f.context.ownerName.value = "   ";
  await f.context.onOwnerNameChange();
  assert.equal(f.saved.ownerName, "");
  assert.deepEqual(f.writes, []);
});
