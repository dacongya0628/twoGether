const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { createRequire } = require("node:module");
const { database, databaseTest } = require("./helpers/database.cjs");
const server = createRequire(path.resolve(__dirname, "../apps/server/package.json"));
const { StatisticsService } = server("./dist/statistics/statistics.service");
const { StatisticsController } = server("./dist/statistics/statistics.controller");
const { Module, ValidationPipe } = server("@nestjs/common");
const { NestFactory } = server("@nestjs/core");

test("platform statistics retain legacy totals, validate HTTP reports and count installs once", databaseTest, async () => {
  const db = await database();
  let app;
  try {
    await db.prisma.downloadCounter.create({ data: { id: 1, count: 7 } });
    const old = randomUUID();
    await db.prisma.installation.create({ data: { deviceId: old } });
    class FixtureModule {}
    Module({ imports: [db.module], controllers: [StatisticsController], providers: [StatisticsService] })(FixtureModule);
    app = await NestFactory.create(FixtureModule, { logger: false });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.listen(0, "127.0.0.1");
    const base = await app.getUrl();
    /** Send platform reports to the real controller and DTO validation. */
    const post = (route, body) => fetch(`${base}/statistics/${route}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    let counts = await app.get(StatisticsService).getCounts();
    assert.deepEqual(counts.platforms.unknown, { downloads: 7, installs: 1 });
    assert.equal((await post("downloads", { platform: "Windows.exe" })).status, 400);
    assert.equal((await post("installations", { deviceId: old, platform: "invalid" })).status, 400);
    assert.equal((await post("downloads", {})).status, 200);
    assert.equal((await post("downloads", { platform: null })).status, 200);
    assert.equal((await fetch(`${base}/statistics/downloads`, { method: "POST" })).status, 200);
    const downloads = await Promise.all(Array.from({ length: 12 }, (_, i) => post("downloads", { platform: i % 2 ? "windows" : "macos" })));
    assert(downloads.every((response) => response.status === 200));
    assert.equal((await post("installations", { deviceId: old })).status, 200);
    assert.equal((await post("installations", { deviceId: old, platform: null })).status, 200);
    const mac = randomUUID();
    const installations = await Promise.all(Array.from({ length: 12 }, () => post("installations", { deviceId: mac, platform: "macos" })));
    assert(installations.every((response) => response.status === 200));
    assert.equal((await post("installations", { deviceId: mac, platform: "windows" })).status, 200);
    assert.equal((await post("installations", { deviceId: old, platform: "windows" })).status, 200);
    assert.equal((await post("installations", { deviceId: old })).status, 200);
    counts = await fetch(`${base}/statistics`).then((response) => response.json()).then((json) => json.data);
    assert.deepEqual(counts, { downloads: 22, installs: 2, platforms: { windows: { downloads: 6, installs: 1 }, macos: { downloads: 6, installs: 1 }, unknown: { downloads: 10, installs: 0 } } });
    assert.equal((await new StatisticsService(db.prisma).getCounts()).downloads, 22);
  } finally {
    if (app) await app.close();
    await db.close();
  }
});

test("platform migration keeps populated old tables and supplies unknown defaults", databaseTest, async () => {
  const db = await database();
  try {
    await db.prisma.$executeRawUnsafe("ALTER TABLE DownloadCounter DROP COLUMN windowsCount, DROP COLUMN macosCount");
    await db.prisma.$executeRawUnsafe("ALTER TABLE Installation DROP COLUMN platform");
    const old = randomUUID();
    await db.prisma.$executeRaw`INSERT INTO DownloadCounter (id, count) VALUES (1, 19)`;
    await db.prisma.$executeRaw`INSERT INTO Installation (deviceId) VALUES (${old})`;
    const migration = fs.readFileSync(path.resolve(__dirname, "../apps/server/prisma/migrations/20261116170000_platform_statistics/migration.sql"), "utf8");
    for (const statement of migration.split(";").filter((sql) => sql.trim())) await db.prisma.$executeRawUnsafe(statement);
    const counts = await new StatisticsService(db.prisma).getCounts();
    assert.deepEqual(counts, { downloads: 19, installs: 1, platforms: { windows: { downloads: 0, installs: 0 }, macos: { downloads: 0, installs: 0 }, unknown: { downloads: 19, installs: 1 } } });
    assert.equal((await db.prisma.installation.findUniqueOrThrow({ where: { deviceId: old } })).platform, "unknown");
  } finally { await db.close(); }
});
