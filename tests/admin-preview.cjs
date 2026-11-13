const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const crypto = require("node:crypto");
const { createRequire } = require("node:module");
const server = createRequire(path.resolve(__dirname, "../apps/server/package.json"));
server("reflect-metadata");
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "twogether-admin-preview-"));
process.env.ADMIN_DATA_DIR = path.join(directory, "data");
process.env.DOWNLOADS_DIR = path.join(directory, "downloads");
process.env.CONTENT_SEED_PATH = path.resolve(__dirname, "../deploy/content-seed/catalog.json");
process.env.ADMIN_USERNAME = "admin";
process.env.ADMIN_PASSWORD = "local-preview-password";
process.env.ADMIN_JWT_SECRET = crypto.randomBytes(32).toString("hex");
const { Module, ValidationPipe } = server("@nestjs/common");
const { NestFactory } = server("@nestjs/core");
const express = createRequire(server.resolve("@nestjs/platform-express"))("express");
const { AdminModule } = server("./dist/admin/admin.module");
const { AllExceptionsFilter } = server("./dist/common/filters/http-exception.filter");

// Run the real management API and static pages using disposable local data for browser verification.
async function main() {
  class FixtureModule {}
  Module({ imports: [AdminModule] })(FixtureModule);
  const app = await NestFactory.create(FixtureModule, { logger: false });
  app.setGlobalPrefix("api/v1");
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.useGlobalFilters(new AllExceptionsFilter());
  app.use("/downloads", express.static(process.env.DOWNLOADS_DIR));
  app.use(express.static(path.resolve(__dirname, "../apps/say")));
  await app.listen(19424, "127.0.0.1");
  process.stdout.write("Admin preview ready: http://127.0.0.1:19424/admin/\n");
}
main().catch((error) => { process.stderr.write(error.stack); process.exitCode = 1; });
