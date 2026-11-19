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
  const characters = options.manyCharacters ? Array.from({ length: 25 }, (_, index) => ({ ...structuredClone(character), id: `role${index}`, name: `Role ${index}`, gender: index % 2 ? "female" : "male" })) : [character];
  const state = { characters, catalog: { revision: "fixture", characters: structuredClone(characters) }, releases: [], latest: null, defaultInstructions: {}, developer: { name: "Test", email: "", wechatQr: "", qqQr: "" } };
  await context.addInitScript(() => {
    if (window.name !== "fixture-logged-out") sessionStorage.setItem("twogether-admin", "fixture-admin");
    window.previewDownloads = [];
    const open = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (...args) { window.lastUpload = this; return open.apply(this, args); };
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
    requests.push({ path: p, method: request.method(), authorization: request.headers().authorization, body: request.postData() });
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
      if (options.slowMutation && request.method() !== "GET") {
        await new Promise(resolve => pending.push(resolve));
        if (options.failMutation) return route.fulfill({ status: 500, json: { error: { message: "测试发布失败" } } });
      }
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
      else if (p.endsWith("/users")) data = options.users || [];
      else if (p.endsWith("/applications")) data = [];
      else if (p.endsWith("/character-order")) state.characters = request.postDataJSON().characterIds.map(id => state.characters.find(item => item.id === id));
      else if (request.method() === "DELETE" && p.endsWith("/note")) options.users.find(user => p.endsWith(`/${user.id}/note`)).adminNote = "";
      else if (request.method() === "PUT" && p.includes("/actions/")) Object.assign(actions.find(action => p.endsWith(action.id)), request.postDataJSON());
      else if (request.method() === "DELETE" && p.includes("/releases/")) state.releases = state.releases.filter(item => !p.endsWith(item.id));
      else if (p === "/api/v1/admin/publish") { state.catalog.characters = structuredClone(state.characters); state.catalog.shareQuotes = [...(state.shareQuotes ?? [])]; }
      return route.fulfill({ json: { data } });
    }
    const file = path.join(root, "apps/say", p.endsWith("/") ? p + "index.html" : p);
    return fs.existsSync(file) && fs.statSync(file).isFile() ? route.fulfill({ path: file }) : route.fulfill({ status: 404 });
  });
  const page = await context.newPage(); page.on("pageerror", error => errors.push(error.message));
  await page.goto("http://localhost:5926/admin/");
  await page.locator("#workspace:not([hidden])").waitFor();
  await page.waitForFunction(() => !working);
  if (!options.library) await page.locator(".library-character .character-row").first().click();
  return { page, state, requests, errors, options, archive, pending, zipCount: () => requests.filter(item => item.path.endsWith(".zip")).length, close: async () => { pending.splice(0).forEach(resolve => resolve()); await browser.close(); } };
}

test("character library filters, paginates, cancels and saves draft order before publishing", browserTest, async () => {
  const f = await fixture({ library: true, manyCharacters: true });
  try {
    assert.equal(await f.page.locator(".library-character").count(), 12);
    assert.equal(await f.page.locator(".asset-browser").isVisible(), false);
    await f.page.locator("#character-page-next").click();
    assert.equal(await f.page.locator(".library-character").first().getAttribute("data-character-id"), "role12");
    await f.page.locator("#character-search").fill("Role 24");
    assert.equal(await f.page.locator(".library-character").count(), 1);
    await f.page.locator("#sort-characters").click();
    assert.equal(await f.page.locator(".library-character").count(), 25);
    assert.equal(await f.page.locator("#character-search").isDisabled(), true);
    await f.page.getByRole("button", { name: "下移Role 0", exact: true }).click();
    await f.page.locator("#cancel-character-order").click();
    assert.equal(f.requests.filter(item => item.path.endsWith("/character-order")).length, 0);
    await f.page.locator("#character-search").fill("");
    await f.page.locator("#sort-characters").click();
    await f.page.getByRole("button", { name: "下移Role 0", exact: true }).click();
    await f.page.locator("#save-character-order").click();
    await f.page.waitForFunction(() => !working);
    assert.equal(f.state.characters[0].id, "role1");
    assert.equal(f.state.catalog.characters[0].id, "role0");
    assert.equal(await f.page.locator("#publish-library").isEnabled(), true);
    f.page.on("dialog", dialog => dialog.accept());
    await f.page.locator("#publish-library").click();
    await f.page.waitForFunction(() => !working);
    assert.equal(f.state.catalog.characters[0].id, "role1");
    for (const width of [1440, 960, 640, 390, 320]) {
      await f.page.setViewportSize({ width, height: 900 });
      assert.equal(await f.page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      const row = f.page.locator(".library-character").first();
      assert.equal(await row.evaluate(item => item.scrollWidth > item.clientWidth + 1), false);
      if (process.env.TEST_ARTIFACT_DIR) await f.page.screenshot({ path: path.join(process.env.TEST_ARTIFACT_DIR, `character-library-${width}.png`) });
    }
    await f.page.locator(".library-character .character-row").first().click();
    assert.equal(await f.page.locator(".asset-browser").isVisible(), true);
    for (const width of [1440, 960, 640, 320]) {
      await f.page.setViewportSize({ width, height: 900 });
      assert.equal(await f.page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      if (process.env.TEST_ARTIFACT_DIR) await f.page.screenshot({ path: path.join(process.env.TEST_ARTIFACT_DIR, `character-workspace-${width}.png`) });
    }
    await f.page.locator("#back-to-library").click();
    assert.equal(await f.page.locator(".character-library").isVisible(), true);
    assert.equal(f.zipCount(), 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test("clearing an administrator note preserves unsaved grants and account state", browserTest, async () => {
  const user = { id: "note-user", code: "ABCDEF123456", nickname: "测试伙伴", createdAt: new Date().toISOString(), lastSeenAt: new Date().toISOString(), enabled: true, grants: [], adminNote: "待删除备注" };
  const f = await fixture({ users: [user] });
  try {
    await f.page.locator('[data-tab="users"]').click();
    await f.page.locator('#user-list button').click();
    await f.page.locator('#user-form [name="enabled"]').uncheck();
    await f.page.locator('#user-grants [name="characterIds"]').check();
    f.page.once("dialog", dialog => dialog.dismiss());
    await f.page.locator("#clear-user-note").click();
    await f.page.waitForFunction(() => !working);
    assert.equal(f.requests.filter(item => item.method === "DELETE").length, 0);
    f.page.once("dialog", dialog => dialog.accept());
    await f.page.locator("#clear-user-note").click();
    await f.page.waitForFunction(() => !working);
    const mutations = f.requests.filter(item => item.path.includes("/users/") && item.method !== "GET");
    assert.deepEqual(mutations.map(item => [item.path, item.method, item.body]), [["/api/v1/admin/users/note-user/note", "DELETE", null]]);
    assert.equal(user.adminNote, "");
    assert.equal(user.enabled, true);
    assert.deepEqual(user.grants, []);
    assert.equal(await f.page.locator('#user-form [name="adminNote"]').inputValue(), "");
    assert.equal(await f.page.locator('#user-form [name="enabled"]').isChecked(), false);
    assert.equal(await f.page.locator('#user-grants [name="characterIds"]').isChecked(), true);
    assert.equal(await f.page.locator("#user-dialog").isVisible(), true);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test("administrator modal covers upload processing, publishing, errors and deleting current releases", browserTest, async () => {
  const f = await fixture({ slowMutation: true });
  try {
    await f.page.evaluate(() => { const form = new FormData(); form.set("file", new Blob(["fixture"]), "setup.exe"); void run(async () => { await upload("/releases", form, "上传安装包"); }); });
    // Route interception holds the upload itself; explicitly deliver its completed-transfer event.
    await f.page.evaluate(() => window.lastUpload.upload.dispatchEvent(new ProgressEvent("load")));
    await f.page.waitForFunction(() => document.querySelector("#progress-detail").textContent.includes("服务器正在校验"));
    assert.equal(await f.page.locator("#progress-dialog").isVisible(), true);
    assert.equal(await f.page.locator("#progress").getAttribute("value"), null);
    await f.page.keyboard.press("Escape");
    assert.equal(await f.page.locator("#progress-dialog").isVisible(), true);
    const screenshots = fs.mkdtempSync(path.join(os.tmpdir(), "twogether-progress-"));
    for (const width of [320, 640, 1440]) {
      await f.page.setViewportSize({ width, height: 900 });
      const box = await f.page.locator("#progress-dialog").boundingBox();
      assert(box.x >= 0 && box.x + box.width <= width);
      assert.equal(await f.page.locator("#progress-dialog").evaluate(el => el.scrollWidth > el.clientWidth), false);
      await f.page.screenshot({ path: path.join(screenshots, `progress-${width}.png`) });
    }
    f.pending.splice(0).forEach(resolve => resolve());
    await f.page.waitForFunction(() => !working);
    assert.equal(await f.page.locator("#progress-dialog").isVisible(), false);
    f.state.shareQuotes = ["测试语录"];
    await f.page.evaluate(() => refresh());
    const confirmations = [];
    f.page.on("dialog", async dialog => { confirmations.push(dialog.message()); await dialog.accept(); });
    await f.page.locator("#publish-content").click();
    await f.page.locator("#progress-dialog").waitFor();
    assert.equal(await f.page.locator("#progress-title").textContent(), "发布分享语录");
    f.pending.splice(0).forEach(resolve => resolve());
    await f.page.waitForFunction(() => !working);
    assert.equal(await f.page.locator("#notice").textContent(), "分享语录已发布");
    assert.match(confirmations[0], /^发布分享语录/);
    f.state.releases = [{ id: "current", version: "0.0.5", platform: "windows-x86_64", title: "Windows", notes: "", createdAt: new Date().toISOString(), publishedAt: new Date().toISOString(), url: "/downloads/test.exe" }];
    f.state.latest = { version: "0.0.5", platforms: { "windows-x86_64": { version: "0.0.5", url: "http://localhost:5926/downloads/test.exe" } } };
    await f.page.evaluate(() => refresh());
    await f.page.locator('[data-tab="releases"]').click();
    await f.page.getByRole("button", { name: "发布更新", exact: true }).click();
    await f.page.locator("#progress-dialog").waitFor();
    assert.equal(await f.page.locator("#progress-title").textContent(), "发布安装包更新");
    f.options.failMutation = true;
    f.pending.splice(0).forEach(resolve => resolve());
    await f.page.waitForFunction(() => !working);
    assert.equal(await f.page.locator("#progress-dialog").isVisible(), false);
    assert.equal(await f.page.locator("#notice").textContent(), "测试发布失败");
    f.options.failMutation = false;
    await f.page.locator("#release-list").getByRole("button", { name: "删除", exact: true }).click();
    await f.page.locator("#progress-dialog").waitFor();
    f.pending.splice(0).forEach(resolve => resolve());
    await f.page.waitForFunction(() => !working);
    assert.equal(f.state.releases.length, 0);
    assert(f.requests.some(item => item.method === "DELETE" && item.path.endsWith("/releases/current")));
    assert.deepEqual(f.errors, []);
    console.log(`Progress screenshots: ${screenshots}`);
  } finally { await f.close(); }
});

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
