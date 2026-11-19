const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const http = require("node:http");
const { createRequire } = require("node:module");
const root = path.resolve(__dirname, "..");
const browserTest = { skip: !process.env.TEST_BROWSER_MODULE, timeout: 60000 };

/** Run actual built/static pages with isolated HTTP and native IPC fixtures. */
async function fixture(options = {}) {
  const browser = await require(process.env.TEST_BROWSER_MODULE).chromium.launch({ headless: true, channel: "msedge" });
  const context = await browser.newContext(), errors = [], requests = [];
  context.on("page", page => page.on("pageerror", error => errors.push(error.message)));
  await context.addInitScript((options) => {
    if (!location.hostname) return;
    sessionStorage.setItem("twogether-admin", "fixture-admin");
    const stores = new Map(), callbacks = new Map(), listeners = new Map(); let id = 0;
    window.__fixtureEmit = (event, payload) => callbacks.get(listeners.get(event))?.({ event, id: 0, payload });
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "panel" }, currentWebview: { label: "panel" } },
      transformCallback(fn) { callbacks.set(++id, fn); return id; }, unregisterCallback(key) { callbacks.delete(key); },
      async invoke(command, args = {}) {
        if (command === "plugin:store|load") { stores.set(++id, new Map([["pet", { characterId: "", ownerName: "Test", onboardingComplete: !options.onboarding }]])); return id; }
        const store = stores.get(args.rid);
        if (command === "plugin:store|entries") return [...store];
        if (command === "plugin:store|get") return [store.get(args.key), store.has(args.key)];
        if (command === "plugin:store|set") { store.set(args.key, args.value); window.__fixtureSaved = Object.fromEntries(store); }
        if (command === "plugin:event|listen") { listeners.set(args.event, args.handler); return ++id; }
        if (command === "plugin:app|version") return "0.0.1";
        if (command === "plugin:autostart|is_enabled") return false;
        if (command === "plugin:dialog|message") return "Yes";
        if (command === "get_activity_stats") return { companionMs: 60000, totalCompanionMs: 120000, usageDays: 2, streakDays: 2, keyboardEnabled: false, keyboardStatus: "disabled", appUsageEnabled: false, apps: [], keyPresses: 0, mouseClicks: 0 };
        return null;
      },
    };
  }, options);
  const user = { id: "fixture", code: "123456789ABC", nickname: "测试用户", enabled: true, grants: [], lastSeenAt: new Date().toISOString() };
  const roles = ["可申请伙伴", "A".repeat(40)].map((name, index) => ({ id: `request${index}`, name, gender: "female", enabled: true, restricted: true, accessMode: "request", actions: [] }));
  const discovery = roles.map((item, index) => ({ ...item, canUse: false, status: index ? "rejected" : "none", reason: "", reviewNote: index ? "<img src=x onerror=alert(1)> 暂不开放" : "" }));
  const application = { id: "application1", user, characterId: roles[0].id, characterName: roles[0].name, reason: "请让我使用这个角色\n谢谢", status: "pending", reviewNote: "", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  const streams = new Set(), streamRequests = [], results = [];
  let streamStatus = 200;
  /** Push actual streamed bytes so browser decoding, lifecycle and reconnects are exercised. */
  const push = () => {
    const data = { count: application.status === "pending" ? 1 : 0, updatedAt: application.status === "pending" ? application.updatedAt : null };
    for (const response of streams) response.write(`event: applications\ndata: ${JSON.stringify(data)}\n\n`);
  };
  const eventServer = http.createServer((request, response) => {
    response.setHeader("Access-Control-Allow-Origin", "*");
    response.setHeader("Access-Control-Allow-Headers", "Authorization, Accept");
    if (request.method === "OPTIONS") { response.writeHead(204); response.end(); return; }
    streamRequests.push({ authorization: request.headers.authorization, url: request.url });
    response.writeHead(streamStatus, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    if (streamStatus !== 200) { response.end(); return; }
    response.flushHeaders(); streams.add(response); response.on("close", () => streams.delete(response)); push();
  });
  await new Promise(resolve => eventServer.listen(0, "127.0.0.1", resolve));
  const state = { characters: roles, catalog: { revision: "fixture", characters: roles }, releases: [], latest: null, defaultInstructions: {}, developer: { name: "Test", email: "", wechatQr: "", qqQr: "" } };
  const desktop = createRequire(path.join(root, "apps/desktop/package.json"));
  const png = fs.readFileSync(path.join(root, "apps/say/logo.png"));
  const archive = Buffer.from(desktop("fflate").zipSync({ "frame_0000.png": png }));
  const hash = require("node:crypto").createHash("sha256").update(archive).digest("hex");
  const catalog = { revision: "roles", characters: Array.from({ length: options.characters ?? 0 }, (_, i) => ({ id: `role${i}`, name: `伙伴${i}`, defaultActionId: "idle", actions: [{ id: "idle", name: "待机", fps: 24, loop: true, frameCount: 1, sha256: hash, url: `/downloads/content/${hash}.zip` }] })) };
  await context.route("**/*", route => {
    const request = route.request(), url = new URL(request.url()), p = url.pathname, method = request.method();
    if (p.includes("/api/")) {
      const body = request.postDataJSON(); requests.push({ path: p, method, body, authorization: request.headers().authorization });
      let data = {};
      if (p.endsWith("/admin/users/applications/events")) return route.continue();
      if (p.endsWith("/admin/state")) data = state;
      else if (p.endsWith("/admin/share-quotes")) { state.shareQuotes = body.shareQuotes; data = body; }
      else if (p.endsWith("/admin/publish")) { state.catalog = { revision: "published", shareQuotes: state.shareQuotes, characters: structuredClone(roles) }; data = state.catalog; }
      else if (p.endsWith("/admin/account")) data = { username: "admin" };
      else if (p.endsWith("/admin/users/applications")) data = [application];
      else if (p.endsWith("/admin/users/applications/application1")) { Object.assign(application, body); push(); data = { ok: true }; }
      else if (p.endsWith("/admin/users")) data = [user];
      else if (p.includes("/admin/users/invitations/")) data = { code: method === "DELETE" ? "" : `TG-${"1".repeat(32)}` };
      else if (p.includes("/admin/characters/")) { Object.assign(roles.find(item => p.endsWith(item.id)), body); data = roles[0]; }
      else if (p.endsWith("/desktop-user/session")) data = user;
      else if (p.endsWith("/desktop-user/application-results")) data = results;
      else if (p.endsWith("/application-results/review1/read")) { results.splice(0); data = { ok: true }; }
      else if (p.endsWith("/desktop-user/characters")) data = discovery;
      else if (p.endsWith("/desktop-user/invitation")) data = { id: "invited", name: "邀请伙伴" };
      else if (p.endsWith("/apply")) { const role = discovery.find(item => p.includes(`/${item.id}/`)); if (role) role.status = "pending"; data = { id: "new-application", status: "pending" }; }
      else if (p.endsWith("/content/catalog")) data = catalog;
      else if (p.endsWith("/content/developer")) data = state.developer;
      return route.fulfill({ json: { data } });
    }
    if (p.endsWith(".zip")) return route.fulfill({ body: archive, contentType: "application/zip" });
    if (p.startsWith("/downloads/content/") && p.endsWith(".png")) return route.fulfill({ body: png, contentType: "image/png" });
    const file = path.join(root, url.port === "5900" ? "apps/desktop/dist" : "apps/say", p.endsWith("/") ? p + "index.html" : p);
    return fs.existsSync(file) && fs.statSync(file).isFile() ? route.fulfill({ path: file }) : route.fulfill({ status: 404 });
  });
  return { browser, context, requests, errors, roles, discovery, application, streams, streamRequests, results, push, adminUrl: `http://127.0.0.1:${eventServer.address().port}/admin/`,
    disconnect: () => { for (const response of streams) response.end(); },
    setStreamStatus: status => { streamStatus = status; },
    close: async () => { await browser.close(); for (const response of streams) response.end(); await new Promise(resolve => eventServer.close(resolve)); },
  };
}

test("onboarding isolates setup, saves a chosen companion and name, and permits deferring message test", browserTest, async () => {
  const f = await fixture({ onboarding: true, characters: 2 });
  try {
    const page = await f.context.newPage(); await page.goto("http://localhost:5900/?window=panel");
    await page.getByRole("heading", { name: "一起开始陪伴" }).waitFor();
    assert.equal(await page.locator(".sidebar").count(), 0);
    assert.equal(await page.getByRole("button", { name: "下一步", exact: true }).isDisabled(), true);
    for (const width of [320, 640, 960]) {
      await page.setViewportSize({ width, height: 900 }); await layout(page);
      if (process.env.TEST_ARTIFACT_DIR) await page.screenshot({ path: path.join(process.env.TEST_ARTIFACT_DIR, `onboarding-characters-${width}.png`) });
    }
    await page.getByRole("button", { name: "使用伙伴0", exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('.onboarding .primary').disabled);
    await page.getByRole("button", { name: "下一步", exact: true }).click();
    await page.getByRole("textbox", { name: "你的名字", exact: true }).fill("新伙伴");
    if (process.env.TEST_ARTIFACT_DIR) await page.screenshot({ path: path.join(process.env.TEST_ARTIFACT_DIR, "onboarding-name.png") });
    await page.getByRole("button", { name: "下一步", exact: true }).click();
    if (process.env.TEST_ARTIFACT_DIR) await page.screenshot({ path: path.join(process.env.TEST_ARTIFACT_DIR, "onboarding-message.png") });
    await page.getByRole("button", { name: "稍后测试，开始陪伴", exact: true }).click();
    await page.getByRole("button", { name: "偏好设置", exact: true }).waitFor();
    assert.equal(await page.locator(".onboarding").count(), 0);
    assert.equal(await page.evaluate(() => window.__fixtureSaved["pet.onboardingComplete"]), true);
    assert.equal(await page.getByRole("heading", { name: "伙伴0", exact: true }).isVisible(), true);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test("desktop character library keeps published order, pages and downloaded filters without selecting on download", browserTest, async () => {
  const f = await fixture({ characters: 25 });
  try {
    const page = await f.context.newPage(); await page.goto("http://localhost:5900/?window=panel");
    await page.getByRole("button", { name: "角色管理", exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.character-option').length === 12);
    assert.equal(await page.locator('.character-caption span').first().textContent(), "伙伴0");
    await page.getByRole("button", { name: "下一页", exact: true }).click();
    assert.equal(await page.locator('.character-caption span').first().textContent(), "伙伴12");
    await page.getByRole("searchbox", { name: "搜索角色", exact: true }).fill("伙伴24");
    assert.equal(await page.locator('.character-option').count(), 1);
    await page.getByRole("button", { name: "下载伙伴24的全部动作", exact: true }).click();
    await page.getByText("角色全部动作已下载，可离线使用", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "使用伙伴24", exact: true }).getAttribute("aria-pressed"), "false");
    await page.getByRole("button", { name: "已下载", exact: true }).click();
    assert.equal(await page.locator('.character-option').count(), 1);
    for (const width of [320, 480, 660, 960]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      assert.equal(await page.locator('.character-option').evaluate(item => item.scrollWidth > item.clientWidth + 1), false);
      if (process.env.TEST_ARTIFACT_DIR) await page.screenshot({ path: path.join(process.env.TEST_ARTIFACT_DIR, `desktop-characters-${width}.png`) });
    }
    await page.getByRole("searchbox", { name: "搜索角色", exact: true }).fill("");
    await page.getByRole("button", { name: "全部角色", exact: true }).click();
    assert.equal(await page.evaluate(async () => {
      const [first, second] = document.querySelectorAll('.character-select');
      first.click(); second.click(); await Promise.resolve(); return second.disabled;
    }), true);
    await page.getByText("已切换伙伴", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.__fixtureSaved["pet.characterId"]), "role0");
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test("preferences and statistics keep controls separated and visible at desktop and narrow widths", browserTest, async () => {
  const f = await fixture();
  try {
    const page = await f.context.newPage(); await page.goto("http://localhost:5900/?window=panel");
    await page.getByRole("button", { name: "偏好设置", exact: true }).click();
    const privacy = page.getByRole("region", { name: "隐私设置" });
    const toggle = privacy.getByRole("checkbox");
    await toggle.waitFor(); assert.equal(await toggle.isChecked(), false);
    await toggle.check(); await page.waitForFunction(() => !document.querySelector('[aria-label="隐私设置"] input').disabled);
    assert.equal(await toggle.isChecked(), true);
    await toggle.uncheck();
    for (const width of [320, 480, 660, 960]) {
      await page.setViewportSize({ width, height: 900 });
      const spacing = await page.locator(".user-code").evaluate(item => {
        const code = item.querySelector("code").getBoundingClientRect(), button = item.querySelector("button").getBoundingClientRect();
        return { gap: button.left - code.right, buttonWidth: button.width, right: button.right };
      });
      assert(spacing.gap >= 9); assert.equal(spacing.buttonWidth, 32); assert(spacing.right <= width);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    }
    if (process.env.TEST_ARTIFACT_DIR) {
      await page.setViewportSize({ width: 320, height: 900 });
      await page.screenshot({ path: path.join(process.env.TEST_ARTIFACT_DIR, "preferences-320.png") });
    }
    await page.getByRole("button", { name: "陪伴统计", exact: true }).click();
    for (const width of [320, 480, 660, 960]) {
      await page.setViewportSize({ width, height: 900 });
      const buttons = page.getByRole("region", { name: "分享图" }).getByRole("button");
      assert.equal(await buttons.count(), 3);
      assert(await buttons.evaluateAll(items => items.every(item => item.scrollWidth <= item.clientWidth + 1)));
      const separate = await buttons.evaluateAll(items => {
        const a = items[0].getBoundingClientRect(), b = items[1].getBoundingClientRect();
        return b.left >= a.right + 9 || b.top >= a.bottom + 9;
      });
      assert(separate); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    }
    if (process.env.TEST_ARTIFACT_DIR) await page.screenshot({ path: path.join(process.env.TEST_ARTIFACT_DIR, "statistics-960.png") });
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test("desktop imports, previews, edits and deletes personal characters with a readable tutorial", browserTest, async () => {
  const f = await fixture();
  try {
    const page = await f.context.newPage(); await page.goto("http://localhost:5900/?window=panel");
    await page.getByRole("button", { name: "角色管理", exact: true }).click();
    await page.getByRole("button", { name: "本地导入", exact: true }).click();
    await page.getByRole("button", { name: "导入角色", exact: true }).click();
    const editor = page.locator("dialog[open]");
    await editor.getByLabel("角色名称", { exact: true }).fill("我的本地伙伴");
    const desktop = createRequire(path.join(root, "apps/desktop/package.json"));
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6XcAAAAASUVORK5CYII=", "base64");
    const buffer = Buffer.from(desktop("fflate").zipSync({ "frame_0000.png": png, "frame_0001.png": png }));
    await editor.locator('input[type="file"]').setInputFiles({ name: "idle.zip", mimeType: "application/zip", buffer });
    await editor.getByRole("button", { name: "预览本地动作" }).click();
    await editor.getByRole("button", { name: "保存到本机" }).waitFor();
    await page.waitForFunction(() => document.querySelector('.local-dialog canvas')?.getContext('2d').getImageData(0, 0, 280, 274).data.some(value => value));
    for (const width of [320, 640, 1000]) {
      await page.setViewportSize({ width, height: 780 });
      const overflow = await editor.evaluate(dialog => dialog.scrollWidth > dialog.clientWidth + 1 || dialog.getBoundingClientRect().right > innerWidth + 1);
      assert.equal(overflow, false);
    }
    await page.screenshot({ path: path.join(os.tmpdir(), "twogether-local-editor.png") });
    await editor.getByRole("button", { name: "保存到本机" }).click();
    await page.locator(".local-row strong").getByText("我的本地伙伴", { exact: true }).waitFor();
    await page.getByRole("button", { name: "打开本地角色导入教程" }).click();
    await page.getByRole("heading", { name: "本地角色导入教程" }).waitFor();
    assert(await page.locator("dialog[open]").getByText("2. 一个动作一个ZIP", { exact: true }).isVisible());
    await page.screenshot({ path: path.join(os.tmpdir(), "twogether-local-guide.png") });
    await page.getByRole("button", { name: "关闭导入教程" }).click();
    await page.getByRole("button", { name: "编辑本地角色我的本地伙伴" }).click();
    await editor.getByLabel("角色名称", { exact: true }).fill("新名字");
    await editor.getByRole("button", { name: "保存到本机" }).click();
    await page.getByRole("button", { name: "删除本地角色新名字" }).click();
    await page.getByText("本地角色已删除", { exact: true }).waitFor();
    assert.equal(await page.locator(".local-row").count(), 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test("desktop shows private review copy across tabs and acknowledges it before reload", browserTest, async () => {
  const f = await fixture();
  try {
    f.results.push({ id: "review1", characterId: "request0", characterName: "申请伙伴", status: "rejected", reviewNote: "暂不开放 <img src=x onerror=alert(1)>", reviewedAt: "2026-11-17T08:00:00.000Z" });
    const page = await f.context.newPage(); await page.goto("http://localhost:5900/?window=panel");
    await page.getByLabel("授权审核结果").waitFor();
    await page.getByRole("button", { name: "偏好设置", exact: true }).click();
    assert(await page.getByText("申请伙伴 · 申请未通过", { exact: true }).isVisible());
    assert.equal(await page.locator(".application-result img").count(), 0);
    for (const width of [320, 640, 1000]) {
      await page.setViewportSize({ width, height: 780 });
      assert.equal(await page.locator(".application-results").evaluate(item => item.scrollWidth > item.clientWidth + 1), false);
    }
    await page.screenshot({ path: path.join(os.tmpdir(), "twogether-review-result.png") });
    await page.getByRole("button", { name: "标记审核结果已读" }).click();
    await page.waitForFunction(() => !document.querySelector(".application-result"));
    await page.waitForTimeout(150);
    const acknowledgement = f.requests.find(item => item.path.endsWith("/review1/read"));
    assert.equal(acknowledgement.body.reviewedAt, "2026-11-17T08:00:00.000Z");
    await page.reload(); await page.getByRole("button", { name: "角色管理", exact: true }).waitFor();
    assert.equal(await page.locator(".application-result").count(), 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

/** Detect clipped new controls while respecting the administrator's intentional table scrolling. */
async function layout(page) {
  const result = await page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth > innerWidth + 1,
    clipped: [...document.querySelectorAll(".access-row button,.invitation-form button,.access-dialog h2,#character-invitation button,#application-search button,.user-views button")]
      .filter(item => item.getClientRects().length)
      .filter(item => item.scrollWidth > item.clientWidth + 2 || item.getBoundingClientRect().right > innerWidth + 1)
      .map(item => item.textContent),
  }));
  assert.equal(result.overflow, false); assert.deepEqual(result.clipped, []);
}

test("desktop applies under its automatic identity and renders pending, rejected and invite states", browserTest, async () => {
  const f = await fixture();
  try {
    const page = await f.context.newPage();
    await page.goto("http://localhost:5900/?window=panel");
    await page.getByRole("button", { name: "角色管理", exact: true }).click();
    await page.getByRole("button", { name: "申请使用", exact: true }).waitFor();
    assert.equal(await page.locator(".review-copy img").count(), 0);
    assert.equal(await page.getByText("暂无已解锁角色", { exact: true }).count(), 1);
    for (const width of [1440, 780, 640, 390, 320]) {
      await page.setViewportSize({ width, height: 780 });
      await page.locator(".invitation-form").scrollIntoViewIfNeeded(); await layout(page);
      if (width === 390) await page.screenshot({ path: path.join(os.tmpdir(), "twogether-access-desktop-390.png") });
    }
    await page.getByRole("button", { name: "申请使用", exact: true }).click();
    await page.getByRole("textbox", { name: "申请说明（选填）" }).fill("我想申请这个角色");
    await layout(page);
    await page.screenshot({ path: path.join(os.tmpdir(), "twogether-access-apply-320.png") });
    await page.getByRole("button", { name: "提交申请", exact: true }).click();
    await page.getByRole("button", { name: "待审核", exact: true }).waitFor();
    assert(await page.getByRole("button", { name: "待审核", exact: true }).isDisabled());
    const submitted = f.requests.find(item => item.path.endsWith("/request0/apply"));
    assert.equal(submitted.body.reason, "我想申请这个角色");
    assert.match(submitted.authorization, /^Bearer tg_[a-f0-9]{64}$/);
    assert(!submitted.body.userId); assert(!submitted.body.code);
    await page.getByRole("textbox", { name: "角色邀请码", exact: true }).fill(`TG-${"1".repeat(32)}`);
    await page.getByRole("button", { name: "添加邀请角色", exact: true }).click();
    await page.locator("dialog[open]").waitFor();
    assert.equal(await page.locator("dialog[open] h2").textContent(), "邀请伙伴");
    await page.getByRole("button", { name: "提交申请", exact: true }).click();
    await page.waitForFunction(() => !document.querySelector("dialog[open]"));
    assert.equal(f.requests.find(item => item.path.endsWith("/invited/apply")).body.inviteCode, `TG-${"1".repeat(32)}`);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test("admin quote workbench appends batches, edits and deletes individual common and character quotes", browserTest, async () => {
  const f = await fixture();
  try {
    const page = await f.context.newPage(); page.on("dialog", dialog => dialog.accept()); await page.goto(f.adminUrl);
    await page.locator('[data-tab="quotes"]').click();
    await page.locator("#add-quotes").click();
    const common = page.locator("#share-quotes-dialog");
    await common.locator('[name="quoteSeparator"]').selectOption("comma");
    await common.locator("textarea").fill("Common quote，Second quote");
    for (const width of [1440, 640, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await common.evaluate(item => item.scrollWidth > item.clientWidth + 1 || item.getBoundingClientRect().right > innerWidth + 1), false);
    }
    await common.getByRole("button", { name: "保存语录", exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('#share-quotes-dialog').open);
    assert.deepEqual(f.requests.find(item => item.path.endsWith("/share-quotes")).body.shareQuotes, ["Common quote", "Second quote"]);
    assert.equal(await page.locator("#quote-list .quote-row").count(), 2);
    await page.getByRole("button", { name: "编辑第1条语录", exact: true }).click();
    assert.equal(await common.locator("textarea").inputValue(), "Common quote");
    assert.equal(await page.locator("#quote-separator-field").isVisible(), false);
    await common.locator("textarea").fill("Edited, punctuation preserved");
    await common.getByRole("button", { name: "保存语录", exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('#share-quotes-dialog').open);
    await page.getByRole("button", { name: "删除第2条语录", exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('#quote-list .quote-row').length === 1);
    assert.equal(await page.locator("#quote-list .quote-copy").textContent(), "Edited, punctuation preserved");
    await page.locator("#publish-quotes").click();
    await page.waitForFunction(() => document.querySelector('#publish-quotes').disabled);
    await page.reload(); await page.locator('[data-tab="quotes"]').click();
    assert.equal(await page.locator("#quote-list .quote-copy").textContent(), "Edited, punctuation preserved");
    await page.locator("#add-quotes").click();
    assert.equal(await common.locator("textarea").inputValue(), "");
    assert.equal(await common.locator('[name="quoteSeparator"]').inputValue(), "newline");
    await common.getByRole("button", { name: "取消", exact: true }).click();
    await page.locator("#quote-scope").selectOption("request0");
    await page.locator("#add-quotes").click();
    await common.locator('[name="quoteSeparator"]').selectOption("semicolon");
    await common.locator("textarea").fill("Special quote；Another quote;Third quote");
    for (const width of [1440, 640, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await common.evaluate(item => item.scrollWidth > item.clientWidth + 1 || item.getBoundingClientRect().right > innerWidth + 1), false);
    }
    await common.getByRole("button", { name: "保存语录", exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('#share-quotes-dialog').open);
    assert.deepEqual(f.roles[0].shareQuotes, ["Special quote", "Another quote", "Third quote"]);
    await page.locator("#add-quotes").click(); await common.locator("textarea").fill("<img src=x onerror=alert(1)>");
    await common.getByRole("button", { name: "保存语录", exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('#share-quotes-dialog').open);
    assert.equal(await page.locator("#quote-list .quote-row").count(), 4);
    assert.equal(await page.locator("#quote-list img").count(), 0);
    for (const width of [1440, 960, 640, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await page.locator("#quotes").evaluate(item => item.scrollWidth > item.clientWidth + 1), false);
      assert.equal(await page.locator("#quote-scope").evaluate(item => item.getBoundingClientRect().right > innerWidth), false);
      if ((width === 1440 || width === 320) && process.env.TEST_ARTIFACT_DIR) await page.screenshot({ path: path.join(process.env.TEST_ARTIFACT_DIR, `quotes-workbench-${width}.png`) });
    }
    while (await page.locator("#quote-list .quote-row").count()) {
      const count = await page.locator("#quote-list .quote-row").count();
      await page.getByRole("button", { name: "删除第1条语录", exact: true }).click();
      await page.waitForFunction(count => document.querySelectorAll('#quote-list .quote-row').length === count - 1, count);
    }
    assert.deepEqual(f.roles[0].shareQuotes, []);
    assert.match(await page.locator("#quote-fallback").textContent(), /公用语录/);
    await page.locator("#quote-scope").selectOption("");
    assert.equal(await page.locator("#quote-list .quote-copy").textContent(), "Edited, punctuation preserved");
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test("pending applications notify across admin tabs, link to review and clear after approval", browserTest, async () => {
  const f = await fixture();
  try {
    const page = await f.context.newPage();
    await page.clock.install();
    await page.goto(f.adminUrl);
    await page.locator("#application-alert").waitFor();
    assert.match(await page.title(), /1 条待审核/);
    assert.equal(await page.locator("#pending-application-count").textContent(), "1");
    for (const width of [1440, 780, 390, 320]) {
      await page.setViewportSize({ width, height: 780 }); await layout(page);
      assert.equal(await page.locator("#application-alert").evaluate(item => item.scrollWidth > item.clientWidth + 1), false);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({ path: path.join(os.tmpdir(), "twogether-admin-notifications-1440.png") });
    await page.locator("#application-alert").click();
    await page.locator("#application-list button").first().waitFor();
    assert.equal(await page.locator("#users").isVisible(), true);
    await page.locator("#application-list button").first().click();
    await page.getByRole("button", { name: "确认审核", exact: true }).click();
    await page.waitForFunction(() => document.querySelector("#application-alert").hidden);
    assert.equal(await page.title(), "TwoGether 管理端");
    assert.equal(await page.locator("#pending-application-count").isHidden(), true);
    const connections = f.streamRequests.length;
    await page.clock.runFor(30_000);
    assert.equal(f.streamRequests.length, connections);
    assert.equal(f.requests.filter(item => item.path.endsWith("/applications/summary")).length, 0);
    assert.equal(f.streamRequests[0].authorization, "Bearer fixture-admin");
    assert.equal(f.streamRequests[0].url, "/api/v1/admin/users/applications/events");
    f.application.status = "pending"; f.application.updatedAt = "2026-11-17T12:00:00Z"; f.push();
    await page.locator("#application-alert").waitFor();
    assert.match(await page.locator("#notice").textContent(), /待审核/);
    await page.locator("#logout").click();
    const checks = () => f.streamRequests.length;
    const before = checks(); await page.clock.runFor(30_000);
    assert.equal(checks(), before); assert.equal(await page.locator("#application-alert").isHidden(), true);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test("admin SSE restores missed counts, remains connected in background and stops on expired login", browserTest, async () => {
  const f = await fixture();
  try {
    const page = await f.context.newPage();
    await page.clock.install(); await page.goto(f.adminUrl);
    await page.locator("#application-alert").waitFor();
    f.disconnect();
    await page.waitForFunction(() => !applicationStream);
    f.application.status = "rejected";
    await page.clock.runFor(1000);
    await page.waitForFunction(() => document.querySelector("#application-alert").hidden);
    assert.equal(f.streamRequests.length, 2);
    await page.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, value: true }); document.dispatchEvent(new Event("visibilitychange")); });
    f.application.status = "pending"; f.push();
    await page.locator("#application-alert").waitFor();
    assert.match(await page.title(), /1 条待审核/);
    assert.equal(f.streamRequests.length, 2);
    f.setStreamStatus(401); f.disconnect();
    await page.waitForFunction(() => !applicationStream);
    await page.clock.runFor(1000);
    await page.waitForFunction(() => !sessionStorage.getItem("twogether-admin"));
    const connections = f.streamRequests.length;
    await page.clock.runFor(60_000);
    assert.equal(f.streamRequests.length, connections);
    assert.equal(await page.locator("#application-alert").isHidden(), true);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test("desktop resource notice survives reload, appears in every tab and stays dismissed", browserTest, async () => {
  const f = await fixture();
  try {
    const page = await f.context.newPage();
    await page.goto("http://localhost:5900/?window=panel");
    await page.getByRole("button", { name: "角色管理", exact: true }).click();
    await page.getByRole("button", { name: "申请使用", exact: true }).waitFor();
    await page.evaluate(async () => {
      const database = await new Promise((resolve, reject) => { const request = indexedDB.open("twogether-content", 1); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
      await new Promise((resolve, reject) => { const tx = database.transaction("settings", "readwrite"); tx.objectStore("settings").put({ id: "new-action", text: "伙伴资源已更新，可在「我的伙伴」查看角色和动作" }, "contentNotice"); tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
      database.close(); window.__fixtureEmit("twogether://content/updated", { updated: true });
    });
    await page.locator(".resource-notice").waitFor();
    await page.reload(); await page.locator(".resource-notice").waitFor();
    for (const width of [1440, 780, 640, 390, 320]) {
      await page.setViewportSize({ width, height: 780 }); await layout(page);
      assert.equal(await page.locator(".resource-notice-link").evaluate(item => item.scrollWidth > item.clientWidth + 1), false);
    }
    await page.screenshot({ path: path.join(os.tmpdir(), "twogether-desktop-resource-notice-320.png") });
    await page.getByRole("button", { name: "偏好设置", exact: true }).click();
    assert.equal(await page.locator(".resource-notice").isVisible(), true);
    await page.getByRole("button", { name: "关闭资源更新提示", exact: true }).click();
    await page.waitForFunction(() => !document.querySelector(".resource-notice"));
    await page.reload(); await page.getByRole("button", { name: "角色管理", exact: true }).click(); await page.getByRole("button", { name: "申请使用", exact: true }).waitFor();
    assert.equal(await page.locator(".resource-notice").count(), 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test("administrator reviews in the user workbench and manages invitations in character details", browserTest, async () => {
  const f = await fixture();
  try {
    const page = await f.context.newPage();
    await page.goto(f.adminUrl);
    await page.locator("#workspace").waitFor();
    await page.locator('[data-tab="users"]').click();
    await page.locator('[data-user-view="applications"]').click();
    await page.locator("#application-list button").first().waitFor();
    for (const width of [1440, 780, 640, 390, 320]) {
      await page.setViewportSize({ width, height: 780 }); await layout(page);
      if (width === 1440) await page.screenshot({ path: path.join(os.tmpdir(), "twogether-access-admin-1440.png") });
    }
    await page.locator("#application-list button").first().click();
    await page.locator('#application-form [name="reviewNote"]').fill("欢迎使用");
    await layout(page); await page.getByRole("button", { name: "确认审核", exact: true }).click();
    await page.waitForFunction(() => !document.querySelector("#application-dialog[open]"));
    assert.deepEqual(f.requests.find(item => item.method === "PUT" && item.path.endsWith("/applications/application1")).body, { status: "approved", reviewNote: "欢迎使用" });
    await page.locator('[data-tab="characters"]').click();
    await page.locator(".library-character .character-row").first().click();
    await page.locator("#edit-character").click();
    await page.locator('#character-form [name="accessMode"]').selectOption("invite");
    await page.getByRole("button", { name: "保存角色", exact: true }).click();
    await page.waitForFunction(() => !document.querySelector("#character-dialog[open]"));
    await page.locator("#edit-character").click();
    await page.locator("#generate-invitation").click();
    await page.waitForFunction(() => !document.querySelector("#invitation-result").hidden);
    assert.equal(await page.locator("#invitation-code").inputValue(), `TG-${"1".repeat(32)}`);
    await layout(page); await page.screenshot({ path: path.join(os.tmpdir(), "twogether-access-invitation-320.png") });
    await page.locator("#revoke-invitation").click();
    await page.waitForFunction(() => document.querySelector("#invitation-result").hidden);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
