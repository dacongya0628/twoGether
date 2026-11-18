const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const server = createRequire(path.resolve(__dirname, "../apps/server/package.json"));
server("reflect-metadata");
const { ContentState } = server("./dist/admin/content-state");
const { ContentRepository } = server("./dist/admin/content.repository");
const { database, databaseTest } = require("./helpers/database.cjs");

/** Retain the pre-upgrade contract so absent quote fields are covered. */
function fixture() {
  const characters = [{ id: "partner", name: "Partner", gender: "female", enabled: true, actions: [{ id: "idle", enabled: true, loop: true }] }];
  const state = { characters, catalog: { revision: "old", characters: structuredClone(characters) }, releases: [], instructions: "", developer: { name: "", email: "", wechatQr: "", qqQr: "" }, latest: null };
  return { state, content: new ContentState(state) };
}

test("common and character quotes stay drafts until publication, including common-only changes", () => {
  const { state, content } = fixture();
  content.putShareQuotes({ shareQuotes: [" Common quote ", "Second quote"] });
  assert.equal(content.catalog().shareQuotes, undefined);
  const first = content.publish();
  assert.deepEqual(first.shareQuotes, ["Common quote", "Second quote"]);
  assert.notEqual(first.revision, "old");
  assert.equal(content.publish().revision, first.revision);
  content.putCharacter("partner", { name: "Partner", gender: "female", enabled: true, shareQuotes: ["Special quote"] });
  assert.equal(content.catalog().characters[0].shareQuotes, undefined);
  assert.deepEqual(content.publish().characters[0].shareQuotes, ["Special quote"]);
  content.putCharacter("partner", { name: "Renamed", gender: "female", enabled: true });
  assert.deepEqual(state.characters[0].shareQuotes, ["Special quote"]);
  content.putCharacter("partner", { name: "Partner", gender: "female", enabled: true, shareQuotes: [] });
  assert.deepEqual(content.publish().characters[0].shareQuotes, []);
  const previous = content.catalog().revision;
  content.putShareQuotes({ shareQuotes: ["Changed common quote"] });
  assert.notEqual(content.publish().revision, previous);
  content.putShareQuotes({ shareQuotes: [] });
  assert.deepEqual(content.publish().shareQuotes, []);
});

test("invalid quotes are rejected without mutating existing drafts", () => {
  const { state, content } = fixture();
  for (const shareQuotes of [null, "bad", [""], ["  "], [12], ["line\nbreak"], ["x\0"]]) {
    assert.throws(() => content.putShareQuotes({ shareQuotes }), error => error.getStatus() === 400);
    assert.throws(() => content.putCharacter("partner", { name: "Changed", gender: "female", enabled: true, shareQuotes }), error => error.getStatus() === 400);
    assert.equal(state.characters[0].name, "Partner");
    assert.equal(state.shareQuotes, undefined);
  }
});

test("batch paste accepts selected delimiters, preserves sentence commas and has no quote count cap", () => {
  const source = fs.readFileSync(path.resolve(__dirname, "../apps/say/admin/admin.js"), "utf8");
  const start = source.indexOf("function parseShareQuotes(");
  const end = source.indexOf('/** Read the selected draft', start);
  const context = {};
  vm.runInNewContext(source.slice(start, end), context);
  for (const [input, separator, expected] of [
    ["Slow down, take a rest\nSecond", "newline", ["Slow down, take a rest", "Second"]],
    [" First，Second, Third\nFourth，", "comma", ["First", "Second", "Third", "Fourth"]],
    [" First；Second; Third\nFourth；", "semicolon", ["First", "Second", "Third", "Fourth"]],
    ["First|Second\nThird|", "pipe", ["First", "Second", "Third"]],
  ]) assert.deepEqual(Array.from(context.parseShareQuotes(input, separator)), expected);
  const quotes = Array.from({ length: 250 }, (_, i) => `Quote ${i}`);
  quotes.push("Long quote ".repeat(30).trim());
  const { content } = fixture();
  content.putShareQuotes({ shareQuotes: quotes });
  content.putCharacter("partner", { name: "Partner", gender: "female", enabled: true, shareQuotes: quotes });
  const catalog = content.publish();
  assert.deepEqual(catalog.shareQuotes, quotes);
  assert.deepEqual(catalog.characters[0].shareQuotes, quotes);
});

test("poster chooses character copy before common copy and keeps builtin fallback for old catalogs", () => {
  const ts = server("typescript");
  const animation = fs.readFileSync(path.resolve(__dirname, "../apps/desktop/src/character/animations.ts"), "utf8");
  const js = ts.transpileModule(animation, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const context = { exports: {}, require: () => ({ shallowRef: value => ({ value }) }) };
  vm.runInNewContext(js, context);
  const { applyCharacterCatalog, getCharacters } = context.exports;
  const panel = fs.readFileSync(path.resolve(__dirname, "../apps/desktop/src/views/PanelWindow.vue"), "utf8");
  const picker = panel.slice(panel.indexOf("const SHARE_WARM_LINES ="), panel.indexOf("/** Wrap poster copy"));
  const code = ts.transpileModule(picker, {}).outputText + "\nresult = pickShareWarmLine(quotes);";
  for (const [special, common, expected] of [[['Special'], ['Common'], 'Special'], [[], ['Common'], 'Common'], [undefined, ['Common'], 'Common'], [[], [], null], [undefined, undefined, null]]) {
    applyCharacterCatalog("fixture", [{ id: "partner", name: "Partner", actions: [], shareQuotes: special }], common);
    const ctx = { quotes: getCharacters()[0].shareQuotes, result: null };
    vm.runInNewContext(code, ctx);
    if (expected) assert.equal(ctx.result, expected);
    else assert.equal(typeof ctx.result, "string");
    assert(ctx.result.length > 0);
  }
});

test("migration preserves populated legacy tables and draft/published quotes survive repository restart", databaseTest, async () => {
  const db = await database();
  try {
    const { state } = fixture();
    state.characters[0].actions = [];
    state.catalog.characters[0].actions = [];
    const repository = new ContentRepository(db.prisma);
    await repository.initialize(() => state);
    await db.prisma.$executeRawUnsafe("ALTER TABLE SiteSettings DROP COLUMN shareQuotes, DROP COLUMN publishedShareQuotes");
    await db.prisma.$executeRawUnsafe("ALTER TABLE ContentCharacter DROP COLUMN shareQuotes");
    await db.prisma.$executeRaw`DELETE FROM _prisma_migrations WHERE migration_name = '20261118150000_share_quotes'`;
    const url = new URL(process.env.TEST_DATABASE_URL);
    url.pathname = "/" + (await db.prisma.$queryRaw`SELECT DATABASE() AS name`)[0].name;
    for (let attempt = 0; attempt < 2; attempt++) require("node:child_process").execFileSync(process.execPath, [server.resolve("prisma/build/index.js"), "migrate", "deploy"], {
      cwd: path.resolve(__dirname, "../apps/server"), env: { ...process.env, DATABASE_URL: url.href }, stdio: "pipe",
    });
    assert.equal(await db.prisma.contentCharacter.count(), 2);
    assert.deepEqual(await repository.read(s => s.shareQuotes), []);
    await repository.mutate(s => { s.shareQuotes = ["Draft"]; s.characters[0].shareQuotes = ["Special"]; });
    let restored = await new ContentRepository(db.prisma).read(s => s);
    assert.deepEqual(restored.shareQuotes, ["Draft"]);
    assert.deepEqual(restored.catalog.shareQuotes, []);
    assert.deepEqual(restored.characters[0].shareQuotes, ["Special"]);
    assert.deepEqual(restored.catalog.characters[0].shareQuotes, []);
    await repository.mutate(s => { s.characters[0].enabled = false; new ContentState(s).publish(); });
    restored = await new ContentRepository(db.prisma).read(s => s);
    assert.deepEqual(restored.catalog.shareQuotes, ["Draft"]);
    assert.deepEqual(restored.catalog.characters, []);
  } finally { await db.close(); }
});
