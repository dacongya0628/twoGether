const path = require("node:path");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { createRequire } = require("node:module");
const server = createRequire(path.resolve(__dirname, "../../apps/server/package.json"));
server("reflect-metadata");
const { Global, Module } = server("@nestjs/common");
const { PrismaClient } = server("@prisma/client");
const { PrismaService } = server("./dist/common/prisma/prisma.service");
const { ContentRepository } = server("./dist/admin/content.repository");
const { ContentService } = server("./dist/admin/content.service");

/** Create a disposable database using only the explicitly supplied test connection. */
async function database() {
  if (!process.env.TEST_DATABASE_URL) throw new Error("Set TEST_DATABASE_URL to a dedicated test MySQL connection");
  const admin = new PrismaClient({ datasourceUrl: process.env.TEST_DATABASE_URL });
  const name = `twogether_test_${crypto.randomBytes(10).toString("hex")}`;
  const url = new URL(process.env.TEST_DATABASE_URL);
  url.pathname = `/${name}`;
  let prisma;
  try {
    await admin.$executeRawUnsafe(`CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    execFileSync(process.execPath, [server.resolve("prisma/build/index.js"), "migrate", "deploy"], {
      cwd: path.resolve(__dirname, "../../apps/server"), env: { ...process.env, DATABASE_URL: url.href }, stdio: "pipe",
    });
    prisma = new PrismaService({ datasourceUrl: url.href });
    await prisma.$connect();
  } catch (error) {
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS \`${name}\``);
    await admin.$disconnect();
    throw error;
  }
  class TestDatabaseModule {}
  Global()(TestDatabaseModule);
  Module({ providers: [{ provide: PrismaService, useValue: prisma }], exports: [PrismaService] })(TestDatabaseModule);
  return {
    prisma, module: TestDatabaseModule,
    /** Recreate the content service against the same database to exercise restarts. */
    async content() {
      const content = new ContentService(new ContentRepository(prisma));
      await content.onModuleInit();
      return content;
    },
    /** Remove only the random database created by this fixture. */
    async close() {
      await prisma.$disconnect();
      await admin.$executeRawUnsafe(`DROP DATABASE \`${name}\``);
      await admin.$disconnect();
    },
  };
}

module.exports = { database, databaseTest: { skip: !process.env.TEST_DATABASE_URL } };
