const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const root = path.resolve(__dirname, "..");
const browserTest = { skip: !process.env.TEST_BROWSER_MODULE, timeout: 60000 };

/** Run actual built/static pages with isolated HTTP and native IPC fixtures. */
async function fixture() {
  const browser = await require(process.env.TEST_BROWSER_MODULE).chromium.launch({ headless: true, channel: "msedge" });
  const context = await browser.newContext(), errors = [], requests = [];
  context.on("page", page => page.on("pageerror", error => errors.push(error.message)));
  await context.addInitScript(() => {
    if (!location.hostname) return;
    sessionStorage.setItem("twogether-admin", "fixture-admin");
    const stores = new Map(), callbacks = new Map(); let id = 0;
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "panel" }, currentWebview: { label: "panel" } },
      transformCallback(fn) { callbacks.set(++id, fn); return id; }, unregisterCallback(key) { callbacks.delete(key); },
      async invoke(command, args = {}) {
        if (command === "plugin:store|load") { stores.set(++id, new Map([["pet", { characterId: "", ownerName: "Test", onboardingComplete: true }]])); return id; }
        const store = stores.get(args.rid);
        if (command === "plugin:store|entries") return [...store];
        if (command === "plugin:store|get") return [store.get(args.key), store.has(args.key)];
        if (command === "plugin:store|set") store.set(args.key, args.value);
        if (command === "plugin:event|listen") return ++id;
        if (command === "plugin:app|version") return "0.0.1";
        if (command === "plugin:autostart|is_enabled") return false;
        return null;
      },
    };
  });
  const user = { id: "fixture", code: "123456789ABC", nickname: "测试用户", enabled: true, grants: [], lastSeenAt: new Date().toISOString() };
  const roles = ["可申请伙伴", "A".repeat(40)].map((name, index) => ({ id: `request${index}`, name, gender: "female", enabled: true, restricted: true, accessMode: "request", actions: [] }));
  const discovery = roles.map((item, index) => ({ ...item, canUse: false, status: index ? "rejected" : "none", reason: "", reviewNote: index ? "<img src=x onerror=alert(1)> 暂不开放" : "" }));
  const application = { id: "application1", user, characterId: roles[0].id, characterName: roles[0].name, reason: "请让我使用这个角色\n谢谢", status: "pending", reviewNote: "", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  const state = { characters: roles, catalog: { revision: "fixture", characters: roles }, releases: [], latest: null, defaultInstructions: {}, developer: { name: "Test", email: "", wechatQr: "", qqQr: "" } };
  await context.route("**/*", route => {
    const request = route.request(), url = new URL(request.url()), p = url.pathname, method = request.method();
    if (p.includes("/api/")) {
      const body = request.postDataJSON(); requests.push({ path: p, method, body, authorization: request.headers().authorization });
      let data = {};
      if (p.endsWith("/admin/state")) data = state;
      else if (p.endsWith("/admin/account")) data = { username: "admin" };
      else if (p.endsWith("/admin/users/applications")) data = [application];
      else if (p.endsWith("/admin/users/applications/application1")) { Object.assign(application, body); data = { ok: true }; }
      else if (p.endsWith("/admin/users")) data = [user];
      else if (p.includes("/admin/users/invitations/")) data = { code: method === "DELETE" ? "" : `TG-${"1".repeat(32)}` };
      else if (p.includes("/admin/characters/")) { Object.assign(roles.find(item => p.endsWith(item.id)), body); data = roles[0]; }
      else if (p.endsWith("/desktop-user/session")) data = user;
      else if (p.endsWith("/desktop-user/characters")) data = discovery;
      else if (p.endsWith("/desktop-user/invitation")) data = { id: "invited", name: "邀请伙伴" };
      else if (p.endsWith("/apply")) { const role = discovery.find(item => p.includes(`/${item.id}/`)); if (role) role.status = "pending"; data = { id: "new-application", status: "pending" }; }
      else if (p.endsWith("/content/catalog")) data = { revision: "empty", characters: [] };
      else if (p.endsWith("/content/developer")) data = state.developer;
      return route.fulfill({ json: { data } });
    }
    const file = path.join(root, url.port === "5900" ? "apps/desktop/dist" : "apps/say", p.endsWith("/") ? p + "index.html" : p);
    return fs.existsSync(file) && fs.statSync(file).isFile() ? route.fulfill({ path: file }) : route.fulfill({ status: 404 });
  });
  return { browser, context, requests, errors, roles, discovery, application };
}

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
    assert.equal(await page.locator("dialog h2").textContent(), "邀请伙伴");
    await page.getByRole("button", { name: "提交申请", exact: true }).click();
    await page.waitForFunction(() => !document.querySelector("dialog[open]"));
    assert.equal(f.requests.find(item => item.path.endsWith("/invited/apply")).body.inviteCode, `TG-${"1".repeat(32)}`);
    assert.deepEqual(f.errors, []);
  } finally { await f.browser.close(); }
});

test("administrator reviews in the user workbench and manages invitations in character details", browserTest, async () => {
  const f = await fixture();
  try {
    const page = await f.context.newPage();
    await page.goto("http://localhost:5926/admin/");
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
  } finally { await f.browser.close(); }
});
