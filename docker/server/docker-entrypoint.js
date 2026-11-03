const { spawn } = require("node:child_process");
const { createRequire } = require("node:module");
const path = require("node:path");

const serverDir = path.join("/app", "apps", "server");
process.chdir(serverDir);

const requireFromServer = createRequire(path.join(serverDir, "package.json"));
const { PrismaClient } = requireFromServer("@prisma/client");

async function waitForDatabase(retries = 60) {
  const prisma = new PrismaClient();
  for (let i = 0; i < retries; i += 1) {
    try {
      await prisma.$connect();
      await prisma.$disconnect();
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  throw new Error("Database not ready after 60s");
}

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: "inherit",
      shell: false,
      cwd: serverDir,
      env: process.env,
    });
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} exited with ${code}`));
    });
  });
}

async function main() {
  console.log("Waiting for database...");
  await waitForDatabase();
  console.log("Running migrations...");
  await run("pnpm", ["exec", "prisma", "migrate", "deploy"]);
  const args = process.argv.slice(2);
  if (args.length === 0) {
    throw new Error("No command provided to entrypoint");
  }
  console.log("Starting server...");
  const child = spawn(args[0], args.slice(1), {
    stdio: "inherit",
    shell: false,
    cwd: serverDir,
    env: process.env,
  });
  child.on("exit", (code) => process.exit(code ?? 1));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
