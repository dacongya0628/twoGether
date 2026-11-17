const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createRequire } = require("node:module");
const root = path.resolve(__dirname, "..");
const server = createRequire(path.join(root, "apps/server/package.json"));
const browserTest = { skip: !process.env.TEST_BROWSER_MODULE, timeout: 60000 };
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64");

/** Serve the actual administrator page with isolated content and controllable slow responses. */
async function fixture(options = {}) {
  const browser = await require(process.env.TEST_BROWSER_MODULE).chromium.launch({ headless: true, channel: "msedge" });
  const context = await browser.newContext(), requests = [], errors = [], pending = [];
  let releaseState, accountRequested = false;
  const archive = server("fflate").zipSync({ "frame_0000.png": png, "frame_0001.png": png });
  const actions = ["idle", "wave"].map((id, index) => ({ id, name: id, fps: 4, loop: true, enabled: true, frameCount: 2, sha256: String(index + 1).repeat(64), url: `/downloads/content/${String(index + 1).repeat(64)}.zip`, preview: `/downloads/content/${String(index + 1).repeat(64)}.png` }));
  const character = { id: "test", name: "Test", gender: "male", enabled: true, restricted: false, accessMode: "public", defaultActionId: "idle", actions };
  const state = { characters: [character], catalog: { revision: "fixture", characters: [character] }, releases: [], latest: null, defaultInstructions: {}, developer: { name: "Test", email: "", wechatQr: "", qqQr: "" } };
  await context.addInitScript(() => {
    if (window.name !== "fixture-logged-out") sessionStorage.setItem("twogether-admin", "fixture-admin");
    window.previewDownloads = [];
    const original = window.fetch;
    window.fetch = (url, init) => {
      if (String(url).endsWith(".zip")) {
        const download = { aborted: false }; window.previewDownloads.push(download);
        init?.signal?.addEventListener("abort", () => { download.aborted = true; });
      }
      return original(url, init);
    };
  });
  await context.route("**/*", async (route) => {
    const request = route.request(), p = new URL(request.url()).pathname;
    requests.push({ path: p, method: request.method(), authorization: request.headers().authorization });
    if (p.startsWith("/api/v1/admin/files/")) {
      if (p.endsWith(".png")) {
        if (options.slowPng) await new Promise(resolve => pending.push(resolve));
        return route.fulfill({ contentType: "image/png", body: png }).catch(() => {});
      }
      if (options.failZip) return route.fulfill({ status: 500, body: "fixture failure" });
      if (options.slowZip) await new Promise(resolve => pending.push(resolve));
      return route.fulfill({ contentType: "application/zip", body: Buffer.from(archive) }).catch(() => {});
    }
    if (p.startsWith("/api/")) {
      let data = {};
      if (p.endsWith("/state")) {
        if (options.requireParallelRefresh && accountRequested) options.parallelObserved = true;
        else if (options.requireParallelRefresh) await new Promise(resolve => {
          const timer = setTimeout(resolve, 1500);
          releaseState = () => { options.parallelObserved = true; clearTimeout(timer); resolve(); };
        });
        data = state;
      }
      else if (p.endsWith("/account")) { accountRequested = true; releaseState?.(); data = { username: "admin" }; }
      else if (p.endsWith("/users") || p.endsWith("/applications")) data = [];
      else if (request.method() === "PUT" && p.includes("/actions/")) Object.assign(actions.find(action => p.endsWith(action.id)), request.postDataJSON());
      return route.fulfill({ json: { data } });
    }
    const file = path.join(root, "apps/say", p.endsWith("/") ? p + "index.html" : p);
    return fs.existsSync(file) && fs.statSync(file).isFile() ? route.fulfill({ path: file }) : route.fulfill({ status: 404 });
  });
  const page = await context.newPage(); page.on("pageerror", error => errors.push(error.message));
  await page.goto("http://localhost:5926/admin/");
  await page.locator("#workspace:not([hidden])").waitFor();
  await page.waitForFunction(() => !working);
  return { page, requests, errors, options, archive, pending, zipCount: () => requests.filter(item => item.path.endsWith(".zip")).length, close: async () => { pending.splice(0).forEach(resolve => resolve()); await browser.close(); } };
}

test("administrator account loading starts before a slow state response finishes", browserTest, async () => {
  const f = await fixture({ requireParallelRefresh: true });
  try {
    assert.equal(f.options.parallelObserved, true);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test("opening, selecting, saving and changing administrator tabs do not download animation ZIPs", browserTest, async () => {
  const f = await fixture();
  try {
    assert.equal(f.zipCount(), 0);
    await f.page.locator('[data-action-id="wave"]').click();
    await f.page.locator('#action-form [name="name"]').fill("Updated wave");
    await f.page.locator('#action-form [type="submit"]').click();
    await f.page.waitForFunction(() => !working && document.querySelector("#notice").textContent.includes("动作已保存"));
    await f.page.locator('[data-tab="users"]').click();
    await f.page.waitForFunction(() => !working);
    await f.page.locator('[data-tab="characters"]').click();
    assert.equal(await f.page.locator('#action-form [name="name"]').inputValue(), "Updated wave");
    assert.equal(f.zipCount(), 0);
    assert(f.requests.some(item => item.path.endsWith(".png") && item.authorization === "Bearer fixture-admin"));
    for (const width of [1440, 780, 390]) {
      await f.page.setViewportSize({ width, height: 900 });
      assert.equal(await f.page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      await f.page.locator("#preview-toggle").scrollIntoViewIfNeeded();
      await f.page.screenshot({ path: path.join(os.tmpdir(), `twogether-admin-preview-${width}.png`) });
    }
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test("play downloads once, pause reuses frames, late covers cannot overwrite animation and leaving releases frames", browserTest, async () => {
  const f = await fixture({ slowPng: true });
  try {
    await f.page.locator("#preview-toggle").click();
    await f.page.waitForFunction(() => previewUrls.length === 2 && previewRunning);
    assert.equal(f.zipCount(), 1);
    await f.page.locator("#preview-toggle").click();
    const frame = await f.page.locator("#action-preview").getAttribute("src");
    f.pending.splice(0).forEach(resolve => resolve());
    await f.page.waitForFunction(() => resourcePreviews.size > 0 && [...document.querySelectorAll(".action-art img")].every(img => img.src.startsWith("blob:")));
    assert.equal(await f.page.locator("#action-preview").getAttribute("src"), frame);
    await f.page.locator("#preview-toggle").click();
    assert.equal(f.zipCount(), 1);
    await f.page.locator('[data-tab="releases"]').click();
    assert.equal(await f.page.evaluate(() => previewRunning || previewUrls.length > 0), false);
    assert.equal(await f.page.evaluate(async url => { try { await fetch(url); return true; } catch { return false; } }, frame), false);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test("slow downloads are aborted on selection or logout and failed downloads can be retried", browserTest, async () => {
  const f = await fixture({ slowZip: true });
  try {
    await f.page.locator("#preview-toggle").click();
    await f.page.waitForFunction(() => previewDownloads.length === 1);
    await f.page.locator('[data-action-id="wave"]').click();
    assert.equal(await f.page.evaluate(() => previewDownloads[0].aborted), true);
    f.options.slowZip = false; f.options.failZip = true;
    await f.page.locator("#preview-toggle").click();
    await f.page.getByText("动作加载失败，请重试播放", { exact: true }).waitFor();
    assert.equal(await f.page.locator("#preview-toggle").isEnabled(), true);
    f.options.failZip = false;
    await f.page.locator("#preview-toggle").click();
    await f.page.waitForFunction(() => previewUrls.length === 2);
    await f.page.locator('[data-action-id="idle"]').click();
    f.options.slowZip = true;
    await f.page.locator("#preview-toggle").click();
    await f.page.waitForFunction(() => previewDownloads.length === 4);
    await f.page.locator("#logout").click();
    assert.equal(await f.page.evaluate(() => previewDownloads[3].aborted), true);
    f.pending.splice(0).forEach(resolve => resolve());
    await f.page.waitForFunction(() => !previewLoading && previewUrls.length === 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test("local ZIPs wait for playback and pending extraction is terminated when leaving the page", browserTest, async () => {
  const f = await fixture();
  try {
    await f.page.locator('#action-form [name="file"]').setInputFiles({ name: "local.zip", mimeType: "application/zip", buffer: Buffer.from(f.archive) });
    assert.equal(await f.page.evaluate(() => previewUrls.length), 0);
    await f.page.locator("#preview-toggle").click();
    await f.page.waitForFunction(() => previewUrls.length === 2);
    assert.equal(f.zipCount(), 0);
    await f.page.locator('[data-action-id="wave"]').click();
    await f.page.evaluate(() => {
      const unzip = fflate.unzip;
      window.extractionTerminated = false;
      fflate.unzip = (bytes, options, callback) => {
        const terminate = unzip(bytes, options, () => {});
        return () => { window.extractionTerminated = true; terminate(); };
      };
    });
    await f.page.locator("#preview-toggle").click();
    await f.page.waitForFunction(() => !!previewCancel);
    await f.page.locator('[data-tab="account"]').click();
    assert.equal(await f.page.evaluate(() => window.extractionTerminated && !previewLoading && previewUrls.length === 0), true);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test("backgrounding aborts preview without resetting edits and is safe before login", browserTest, async () => {
  const f = await fixture({ slowZip: true });
  try {
    await f.page.locator('#action-form [name="name"]').fill("Unsaved name");
    await f.page.locator("#preview-toggle").click();
    await f.page.waitForFunction(() => previewDownloads.length === 1);
    await f.page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    assert.equal(await f.page.evaluate(() => previewDownloads[0].aborted && !previewLoading && !previewRunning), true);
    assert.equal(await f.page.locator('#action-form [name="name"]').inputValue(), "Unsaved name");
    await f.page.locator("#logout").click();
    await f.page.evaluate(() => { window.name = "fixture-logged-out"; });
    await f.page.reload(); await f.page.locator("#login-view:not([hidden])").waitFor();
    await f.page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
