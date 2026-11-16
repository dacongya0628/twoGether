const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const root = path.resolve(__dirname, "..");
const desktop = createRequire(path.join(root, "apps/desktop/package.json"));
const browserTest = { skip: !process.env.TEST_BROWSER_MODULE };

/** Use an explicitly supplied Playwright installation without a production dependency. */
async function browser() {
  return require(process.env.TEST_BROWSER_MODULE).chromium.launch({ headless: true, channel: "msedge" });
}

test("real IndexedDB serializes mail across windows and imports legacy history only once", browserTest, async () => {
  const instance = await browser();
  try {
    const context = await instance.newContext();
    await context.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Storage fixture</title>" }));
    const code = desktop("typescript").transpileModule(fs.readFileSync(path.join(root, "apps/desktop/src/desktop/inbox-mail.ts"), "utf8"), {
      compilerOptions: { module: desktop("typescript").ModuleKind.CommonJS, target: desktop("typescript").ScriptTarget.ES2022 },
    }).outputText;
    await context.addInitScript({ content: `
      const exports = {};
      const require = () => ({ LazyStore: class {
        async get() { return [{ id: "legacy", text: "legacy", at: Date.now(), read: false }, { text: "yesterday", at: Date.now() - 86400000 }]; }
      } });
      ${code}
      window.mail = exports;
    ` });
    const first = await context.newPage(), second = await context.newPage();
    await first.goto("http://twogether.test/storage");
    await second.goto("http://twogether.test/storage");
    assert.equal(await first.evaluate(async () => (await mail.loadMails()).length), 1);
    await Promise.all([
      first.evaluate(() => Promise.all(Array.from({ length: 30 }, (_, i) => mail.addMail("first " + i)))),
      second.evaluate(() => Promise.all(Array.from({ length: 30 }, (_, i) => mail.addMail("second " + i)))),
      second.evaluate(() => mail.markAllRead()),
      first.evaluate(() => mail.loadMails()),
    ]);
    assert.equal(await first.evaluate(async () => (await mail.loadMails()).length), 61);
    await second.evaluate(() => mail.markAllRead());
    await first.evaluate(() => mail.addMail("new unread"));
    assert.equal(await second.evaluate(async () => (await mail.loadMails()).filter((item) => !item.read).length), 1);
    await second.reload();
    assert.equal(await second.evaluate(async () => (await mail.loadMails()).length), 62);
    await second.evaluate(() => mail.clearMails());
    await first.reload();
    assert.deepEqual(await first.evaluate(() => mail.loadMails()), []);
    await Promise.all([
      first.evaluate(() => Promise.all(Array.from({ length: 110 }, (_, i) => mail.addMail("a" + i)))),
      second.evaluate(() => Promise.all(Array.from({ length: 110 }, (_, i) => mail.addMail("b" + i)))),
    ]);
    assert.equal(await first.evaluate(() => mail.countTodayMails()), 200);
  } finally { await instance.close(); }
});

test("download page displays Windows and macOS counts, sends platform reports and fits narrow screens", browserTest, async () => {
  const instance = await browser();
  try {
    const page = await instance.newPage();
    const errors = [], reported = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const statistics = { downloads: 30, installs: 12, platforms: { windows: { downloads: 20, installs: 8 }, macos: { downloads: 7, installs: 3 }, unknown: { downloads: 3, installs: 1 } } };
    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/v1/content/download") return route.fulfill({ json: { data: { packages: {
        "windows-x86_64": { url: "http://twogether.test/downloads/setup.exe", version: "0.0.2", instructions: "Windows installation" },
        "darwin-universal": { url: "http://twogether.test/downloads/setup.dmg", version: "0.0.2", instructions: "Mac installation" },
      } } } });
      if (url.pathname === "/api/v1/statistics/downloads") {
        const { platform } = route.request().postDataJSON();
        reported.push(platform); statistics.downloads++; statistics.platforms[platform].downloads++;
        return route.fulfill({ json: { data: statistics } });
      }
      if (url.pathname === "/api/v1/statistics") return route.fulfill({ json: { data: statistics } });
      if (url.pathname === "/api/v1/content/catalog") return route.fulfill({ json: { data: { characters: [] } } });
      if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { data: {} } });
      if (url.pathname.startsWith("/downloads/")) return route.fulfill({ status: route.request().method() === "HEAD" ? 200 : 204 });
      const files = { "/": "index.html", "/say.css": "say.css", "/developer.js": "developer.js", "/logo.png": "logo.png" };
      if (files[url.pathname]) return route.fulfill({ path: path.join(root, "apps/say", files[url.pathname]) });
      return route.fulfill({ status: 404 });
    });
    await page.goto("http://twogether.test/");
    await page.waitForFunction(() => document.querySelector('a[data-platform="macos"]') && document.querySelector('[data-download-platform="macos"]').textContent.includes("7"));
    assert.equal(await page.locator('[data-download-platform="windows"]').textContent(), "下载 20 次 · 安装 8 次");
    assert.equal(await page.locator('[data-download-platform="macos"]').textContent(), "下载 7 次 · 安装 3 次");
    for (const width of [1440, 1024, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `overflow at ${width}`);
      const overlaps = await page.locator(".download-option").evaluateAll((items) => items.some((item) => item.querySelector(".download-btn").getBoundingClientRect().bottom > item.querySelector(".download-stats").getBoundingClientRect().top));
      assert.equal(overlaps, false);
    }
    for (const platform of ["windows", "macos"]) {
      await page.locator(`a[data-platform="${platform}"]`).click();
      await page.waitForFunction((expected) => document.getElementById("download-count").textContent === expected, String(platform === "windows" ? 31 : 32));
    }
    assert.deepEqual(reported, ["windows", "macos"]);
    assert.deepEqual(errors, []);
  } finally { await instance.close(); }
});
