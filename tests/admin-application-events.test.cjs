const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createHash, randomBytes } = require("node:crypto");
const { createRequire } = require("node:module");
const { setTimeout: pause } = require("node:timers/promises");
const server = createRequire(path.resolve(__dirname, "../apps/server/package.json"));
server("reflect-metadata");
const { Module } = server("@nestjs/common");
const { NestFactory } = server("@nestjs/core");
const { JwtService } = server("@nestjs/jwt");
const { Subject } = server("rxjs");
const { AdminDesktopUsersController } = server("./dist/users/desktop-users.controller");
const { CharacterAccessService } = server("./dist/users/character-access.service");
const { DesktopUsersService } = server("./dist/users/desktop-users.service");
const { ContentService } = server("./dist/admin/content.service");
const { AdminGuard } = server("./dist/admin/admin-auth");
const { AdminAccountService } = server("./dist/admin/admin-account.service");

/** Parse real Nest SSE responses independently of HTTP chunk boundaries. */
function events(response) {
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let buffer = "";
  return async () => {
    for (;;) {
      const boundary = buffer.indexOf("\n\n");
      if (boundary >= 0) {
        const message = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
        const lines = message.split("\n"), type = lines.find(line => line.startsWith("event:"))?.slice(6).trim();
        if (type) return { type, data: lines.filter(line => line.startsWith("data:")).map(line => line.slice(5).trim()).join("\n") };
      } else {
        const chunk = await reader.read();
        if (chunk.done) return null;
        buffer = (buffer + decoder.decode(chunk.value, { stream: true })).replace(/\r\n/g, "\n");
      }
    }
  };
}

test("private SSE authenticates, snapshots, pushes, reconnects and revokes without exposing tokens", { timeout: 15000 }, async () => {
  const previous = process.env.ADMIN_JWT_SECRET;
  process.env.ADMIN_JWT_SECRET = randomBytes(32).toString("hex");
  const account = { username: "fixture", passwordHash: "fixture-hash" };
  const jwt = new JwtService(), accountService = { account: async () => ({ ...account }) };
  const access = { applicationUpdates: new Subject(), applicationSummary: async () => ({ count, updatedAt: null }) };
  let count = 0, app;
  const secret = createHash("sha256").update(JSON.stringify([process.env.ADMIN_JWT_SECRET, account.username, account.passwordHash])).digest("hex");
  const token = jwt.sign({ scope: "admin" }, { secret, algorithm: "HS256", expiresIn: "1h" });
  const controllers = [];
  try {
    class FixtureModule {}
    Module({ controllers: [AdminDesktopUsersController], providers: [AdminGuard,
      { provide: JwtService, useValue: jwt }, { provide: AdminAccountService, useValue: accountService },
      { provide: DesktopUsersService, useValue: {} }, { provide: ContentService, useValue: {} },
      { provide: CharacterAccessService, useValue: access },
    ] })(FixtureModule);
    app = await NestFactory.create(FixtureModule, { logger: false });
    app.setGlobalPrefix("api/v1"); await app.listen(0, "127.0.0.1");
    const url = `${await app.getUrl()}/api/v1/admin/users/applications/events`;
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(`${url}?token=${token}`)).status, 401);
    const expired = jwt.sign({ scope: "admin" }, { secret, algorithm: "HS256", expiresIn: -1 });
    assert.equal((await fetch(url, { headers: { Authorization: `Bearer ${expired}` } })).status, 401);
    const controller = new AbortController(); controllers.push(controller);
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /text\/event-stream/);
    assert.equal(response.headers.get("x-accel-buffering"), "no");
    const next = events(response);
    assert.deepEqual(JSON.parse((await next()).data), { count: 0, updatedAt: null });
    count = 1; access.applicationUpdates.next();
    assert.equal(JSON.parse((await next()).data).count, 1);
    controller.abort();
    for (let i = 0; access.applicationUpdates.observers.length && i < 30; i++) await pause(10);
    assert.equal(access.applicationUpdates.observers.length, 0);
    count = 3;
    const reconnected = new AbortController(); controllers.push(reconnected);
    const retry = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: reconnected.signal });
    const retryNext = events(retry);
    assert.equal(JSON.parse((await retryNext()).data).count, 3);
    account.passwordHash = "changed"; access.applicationUpdates.next();
    assert.equal((await retryNext()).type, "error");
    assert.equal(await retryNext(), null);
    assert.equal((await fetch(url, { headers: { Authorization: `Bearer ${token}` } })).status, 401);
  } finally {
    controllers.forEach(controller => controller.abort());
    await app?.close();
    if (previous === undefined) delete process.env.ADMIN_JWT_SECRET; else process.env.ADMIN_JWT_SECRET = previous;
  }
});

test("heartbeats keep the stream alive without querying the application queue", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let queries = 0, authorized = true;
  const access = { applicationUpdates: new Subject(), applicationSummary: async () => { queries++; return { count: 0, updatedAt: null }; } };
  const controller = new AdminDesktopUsersController({}, {}, access, { authorize: async () => { if (!authorized) throw new Error("expired"); } });
  const messages = [], errors = [];
  const subscription = controller.applicationEvents({}).subscribe({ next: message => messages.push(message), error: error => errors.push(error.message) });
  try {
    await pause(0);
    assert.equal(queries, 1);
    t.mock.timers.tick(25_000); await pause(0);
    assert.deepEqual(messages.map(message => message.type), ["applications", "heartbeat"]);
    assert.equal(queries, 1);
    authorized = false;
    t.mock.timers.tick(25_000); await pause(0);
    assert.deepEqual(errors, ["expired"]);
    assert.equal(access.applicationUpdates.observers.length, 0);
  } finally { subscription.unsubscribe(); t.mock.timers.reset(); }
});
