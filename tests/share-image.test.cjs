const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const source = fs.readFileSync(path.resolve(__dirname, "../apps/desktop/src/views/PanelWindow.vue"), "utf8");

test("share poster style picker avoids the previous layout when alternatives remain", () => {
  const fn = source.match(/function pickSharePosterStyle[\s\S]*?\n\}/)?.[0];
  assert(fn);
  assert(source.includes("换一个样式"));
  const context = {
    SHARE_POSTER_STYLES: [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }],
    lastShareStyleId: "a",
    Math,
    results: [],
  };
  vm.runInNewContext(`${fn}\nfor (let i = 0; i < 40; i++) results.push(pickSharePosterStyle().id);`, context, { timeout: 1000 });
  assert(context.results.every((id) => id !== "a"));
  assert.equal(new Set(context.results).size, 3);
  context.SHARE_POSTER_STYLES = [{ id: "only" }];
  context.lastShareStyleId = "only";
  assert.equal(vm.runInNewContext(`${fn}\npickSharePosterStyle().id`, context, { timeout: 1000 }), "only");
});

test("share poster uses the selected partner name and keeps the missing-partner fallback", () => {
  const name = source.match(/^    const name = .+$/m)?.[0];
  const lines = source.match(/^    const nameLines = .+$/m)?.[0];
  assert(name && lines);
  for (const partner of [{ label: "Actual partner" }, undefined]) {
    const context = { partner, copy: { width: 270 }, ctx: {}, wrapShareText: (_ctx, text) => [text], result: null };
    vm.runInNewContext(`${name}\n${lines}\nresult = nameLines.join("");`, context, { timeout: 1000 });
    assert.equal(context.result, partner?.label || "\u672a\u9009\u62e9\u4f19\u4f34");
  }
});

test("share poster truncates long developer names within its width without hanging", () => {
  const loop = source.match(/^    while \(nameLine\.length[^\r\n]+/m)?.[0];
  assert(loop);
  for (const initial of ["Short name", "A".repeat(80), "\u5f00\u53d1\u8005".repeat(26), "Name ".repeat(20) + "\u2026"]) {
    const context = { initial, textMax: 550, ctx: { measureText: text => ({ width: text.length * 14 }) }, result: null };
    vm.runInNewContext(`let nameLine = initial;\n${loop}\nresult = nameLine;`, context, { timeout: 1000 });
    assert(context.ctx.measureText(context.result).width <= context.textMax);
    if (context.ctx.measureText(initial).width <= context.textMax) {
      assert.equal(context.result, initial);
    } else {
      assert(context.result.endsWith("\u2026"));
      assert(initial.startsWith(context.result.slice(0, -1)));
      assert(context.result.length < initial.length);
    }
  }
});
