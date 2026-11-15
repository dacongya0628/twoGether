const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { createRequire } = require("node:module");
const { database, databaseTest } = require("./helpers/database.cjs");
const server = createRequire(path.resolve(__dirname, "../apps/server/package.json"));
const { AdminAccountService } = server("./dist/admin/admin-account.service");
const { FeedbackController } = server("./dist/feedback/feedback.controller");

/** Isolate legacy migration files without reading the project's real credentials. */
function legacyFiles() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "twogether-database-"));
  const keys = ["ADMIN_DATA_DIR", "DOWNLOADS_DIR", "CONTENT_SEED_PATH"];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  process.env.ADMIN_DATA_DIR = path.join(directory, "admin");
  process.env.DOWNLOADS_DIR = path.join(directory, "downloads");
  process.env.CONTENT_SEED_PATH = path.join(directory, "missing.json");
  fs.mkdirSync(process.env.ADMIN_DATA_DIR);
  fs.mkdirSync(process.env.DOWNLOADS_DIR);
  const action = { id: "idle", name: "待机", fps: 24, loop: true, enabled: true, sha256: "a".repeat(64), url: "/downloads/content/test.zip", preview: "/downloads/content/test.png", frameCount: 1 };
  const character = { id: "male", name: "陪伴角色", gender: "male", enabled: true, defaultActionId: "idle", actions: [action] };
  const state = {
    characters: [structuredClone(character)], catalog: { revision: "legacy-revision", characters: [character] }, releases: [],
    instructions: "保留自定义安装说明", developer: { name: "开发者", email: "dev@example.com", wechatQr: "/downloads/wechat.png", qqQr: "" }, latest: null,
  };
  const stateFile = path.join(process.env.ADMIN_DATA_DIR, "state.json");
  const accountFile = path.join(process.env.ADMIN_DATA_DIR, "account.json");
  fs.writeFileSync(stateFile, JSON.stringify(state));
  return {
    state, stateFile, accountFile,
    /** Restore environment settings and remove only this fixture directory. */
    close() {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
      fs.rmSync(directory, { recursive: true, force: true });
    },
  };
}

test("legacy content and administrator migrate once; database edits survive restarts and concurrent requests", databaseTest, async () => {
  const files = legacyFiles();
  const db = await database();
  try {
    const password = "legacy-admin-password-2026", salt = "existing-salt";
    const account = { username: "existing-admin", salt, passwordHash: crypto.scryptSync(password, salt, 32).toString("hex") };
    fs.writeFileSync(files.accountFile, JSON.stringify(account));
    const original = fs.readFileSync(files.stateFile, "utf8");
    const content = await db.content();
    const accounts = new AdminAccountService(db.prisma);
    await accounts.onModuleInit();
    assert.equal((await accounts.account()).passwordHash, account.passwordHash);
    assert.equal((await accounts.account()).salt, salt);
    assert.equal(fs.readFileSync(files.accountFile, "utf8"), JSON.stringify(account));
    assert.equal(fs.readFileSync(files.stateFile, "utf8"), original);
    assert.equal(await db.prisma.contentCharacter.count(), 2);
    assert.equal(await db.prisma.contentAction.count(), 2);
    assert.equal((await content.developerInfo()).email, "dev@example.com");
    const updates = [];
    const subscription = content.updates.subscribe((update) => updates.push(update));
    await db.prisma.contentCharacter.update({ where: { stage_id: { stage: "draft", id: "male" } }, data: { name: "Navicat 修改" } });
    assert.equal((await content.snapshot()).characters[0].name, "Navicat 修改");
    assert.equal((await content.catalog()).characters[0].name, "陪伴角色");
    await content.publish();
    assert.equal((await content.catalog()).characters[0].name, "Navicat 修改");
    assert.deepEqual(updates[0].characterIds, ["male"]);
    await Promise.all([
      content.putCharacter("first", { name: "并发一", gender: "male", enabled: false }),
      (await db.content()).putCharacter("second", { name: "并发二", gender: "female", enabled: false }),
    ]);
    assert.deepEqual((await content.snapshot()).characters.map((item) => item.id).sort(), ["first", "male", "second"]);
    fs.writeFileSync(files.stateFile, "invalid legacy json");
    fs.writeFileSync(files.accountFile, "invalid legacy account");
    fs.writeFileSync(path.join(process.env.DOWNLOADS_DIR, "latest.json"), "invalid legacy manifest");
    const restarted = await db.content();
    await new AdminAccountService(db.prisma).onModuleInit();
    assert.equal((await restarted.catalog()).characters[0].name, "Navicat 修改");
    assert.equal((await accounts.account()).username, "existing-admin");
    assert.equal((await restarted.downloadInfo()).instructions, "保留自定义安装说明");
    subscription.unsubscribe();
  } finally {
    await db.close();
    files.close();
  }
});

test("failed legacy import rolls back all content rows and can be retried without data loss", databaseTest, async () => {
  const files = legacyFiles();
  const db = await database();
  try {
    files.state.characters[0].name = "x".repeat(100);
    fs.writeFileSync(files.stateFile, JSON.stringify(files.state));
    await assert.rejects(db.content());
    assert.equal(await db.prisma.contentCharacter.count(), 0);
    assert.equal(await db.prisma.contentAction.count(), 0);
    assert.equal(await db.prisma.siteSettings.count({ where: { initialized: true } }), 0);
    assert.equal(JSON.parse(fs.readFileSync(files.stateFile)).characters[0].name.length, 100);
    files.state.characters[0].name = "修复后的角色";
    fs.writeFileSync(files.stateFile, JSON.stringify(files.state));
    const content = await db.content();
    assert.equal((await content.snapshot()).characters[0].name, "修复后的角色");
    fs.writeFileSync(files.accountFile, "broken account");
    const accounts = new AdminAccountService(db.prisma);
    await assert.rejects(accounts.onModuleInit(), /迁移失败/);
    assert.equal(await db.prisma.adminAccount.count(), 0);
    const salt = "legacy", passwordHash = crypto.scryptSync("long-enough-password", salt, 32).toString("hex");
    fs.writeFileSync(files.accountFile, JSON.stringify({ username: "recovered", salt, passwordHash }));
    await accounts.onModuleInit();
    assert.equal((await accounts.account()).username, "recovered");
  } finally {
    await db.close();
    files.close();
  }
});

test("a database publication failure rolls back the revision and emits no client notification", databaseTest, async () => {
  const files = legacyFiles();
  const db = await database();
  try {
    const content = await db.content();
    const before = await content.catalog();
    await content.putAction("male", "idle", { name: "新动作名称", fps: 30, loop: true, enabled: true });
    // Keep the draft valid while forcing its published copy to fail after revision changes.
    await db.prisma.contentAction.update({ where: { stage_characterId_id: { stage: "draft", characterId: "male", id: "idle" } }, data: { sortOrder: 1 } });
    await db.prisma.$executeRawUnsafe("ALTER TABLE ContentAction ADD CONSTRAINT reject_publication CHECK (fps <> 30 OR sortOrder <> 0)");
    const updates = [];
    const subscription = content.updates.subscribe((update) => updates.push(update));
    await assert.rejects(content.publish());
    assert.deepEqual(await content.catalog(), before);
    assert.equal((await content.snapshot()).characters[0].actions[0].name, "新动作名称");
    assert.equal(updates.length, 0);
    await db.prisma.$executeRawUnsafe("ALTER TABLE ContentAction DROP CHECK reject_publication");
    await content.publish();
    assert.equal(updates.length, 1);
    assert.equal((await content.catalog()).characters[0].actions[0].name, "新动作名称");
    subscription.unsubscribe();
  } finally {
    await db.close();
    files.close();
  }
});

test("feedback is kept in MySQL even when mail delivery is unavailable", databaseTest, async () => {
  const db = await database();
  const previous = { user: process.env.SMTP_USER, pass: process.env.SMTP_AUTH_CODE };
  const nodemailer = server("nodemailer");
  const transport = nodemailer.createTransport;
  try {
    delete process.env.SMTP_USER;
    delete process.env.SMTP_AUTH_CODE;
    const request = { socket: { remoteAddress: "127.0.0.1" }, headers: {} };
    await assert.rejects(new FeedbackController(db.prisma).send({ text: "邮件不可用时也保存", source: "desktop" }, request));
    const failed = await db.prisma.feedback.findFirstOrThrow();
    assert.equal(failed.text, "邮件不可用时也保存");
    assert.equal(failed.source, "desktop");
    assert.equal(failed.mailStatus, "failed");
    process.env.SMTP_USER = "test@example.com";
    process.env.SMTP_AUTH_CODE = "test-only";
    nodemailer.createTransport = () => ({ sendMail: async () => ({}) });
    await new FeedbackController(db.prisma).send({ text: "发送成功", source: "web" }, request);
    const sent = await db.prisma.feedback.findFirstOrThrow({ where: { mailStatus: "sent" } });
    assert(sent.mailedAt instanceof Date);
  } finally {
    nodemailer.createTransport = transport;
    if (previous.user === undefined) delete process.env.SMTP_USER; else process.env.SMTP_USER = previous.user;
    if (previous.pass === undefined) delete process.env.SMTP_AUTH_CODE; else process.env.SMTP_AUTH_CODE = previous.pass;
    await db.close();
  }
});

test("HTTP inbox SSE receives a message after its database record is created", databaseTest, async () => {
  const files = legacyFiles();
  const db = await database();
  const abort = new AbortController();
  let app;
  try {
    fs.writeFileSync(files.accountFile, JSON.stringify({ username: "admin", salt: "test", passwordHash: "a".repeat(64) }));
    const { Module, ValidationPipe } = server("@nestjs/common");
    const { NestFactory } = server("@nestjs/core");
    const { MessagesModule } = server("./dist/messages/messages.module");
    class FixtureModule {}
    Module({ imports: [db.module, MessagesModule] })(FixtureModule);
    app = await NestFactory.create(FixtureModule, { logger: false });
    app.setGlobalPrefix("api/v1");
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.listen(0, "127.0.0.1");
    const base = await app.getUrl();
    const response = await fetch(`${base}/api/v1/inbox/ABCDEF/stream?characterId=male&actionIds=idle`, { signal: abort.signal });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /text\/event-stream/);
    const reader = response.body.getReader();
    const status = await fetch(`${base}/api/v1/inbox/ABCDEF/status`).then((result) => result.json());
    assert.equal(status.data.online, true);
    assert.equal(status.data.characterName, "陪伴角色");
    assert.deepEqual(status.data.actionIds, ["idle"]);
    const sent = await fetch(`${base}/api/v1/inbox/ABCDEF/messages`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "真实连接留言" }),
    });
    assert.equal(sent.status, 200);
    assert.equal((await sent.json()).data.delivered, 1);
    let text = "";
    const timeout = setTimeout(() => abort.abort(), 5000);
    try {
      while (!text.includes("真实连接留言")) {
        const chunk = await reader.read();
        assert.equal(chunk.done, false);
        text += new TextDecoder().decode(chunk.value);
      }
    } finally { clearTimeout(timeout); }
    const record = await db.prisma.inboxEvent.findFirstOrThrow({ where: { code: "ABCDEF" } });
    assert.equal(record.text, "真实连接留言");
    assert.equal(record.status, "dispatched");
    assert.equal(record.delivered, 1);
  } finally {
    abort.abort();
    if (app) await app.close();
    await db.close();
    files.close();
  }
});
