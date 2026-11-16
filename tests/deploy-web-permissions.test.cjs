const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createRequire } = require("node:module");
const { execFileSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const server = createRequire(path.resolve(__dirname, "../apps/server/package.json"));
const { zipSync } = server("fflate");

// Run only against a disposable Nginx container, never the project's services or database.
test("private ZIP extraction restores public pages and preserves protected permissions", {
  skip: process.env.TEST_WEB_PERMISSIONS !== "1" && "Set TEST_WEB_PERMISSIONS=1 to run Docker Nginx verification",
  timeout: 60000,
}, async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "twogether-web-"));
  const container = `twogether-web-test-${randomUUID()}`;
  // Keep Docker arguments separate from the shell and surface fixture failures.
  const docker = (...args) => execFileSync("docker", args, { encoding: "utf8", timeout: 15000 }).trim();
  try {
    const entries = {};
    for (const file of ["apps/say/index.html", "apps/say/admin/index.html", "apps/say/logo.png", "apps/say/say.css", "apps/say/admin/admin.css", "deploy/fix-web-permissions.sh"]) {
      const data = fs.readFileSync(path.resolve(__dirname, "..", file));
      entries[file] = file.endsWith(".sh") ? Buffer.from(data.toString().replace(/\r\n/g, "\n")) : data;
    }
    const archive = path.join(directory, "release.zip");
    fs.writeFileSync(archive, zipSync(entries));
    docker("create", "--name", container, "-p", "127.0.0.1::80", "nginx:alpine", "sh", "-c", `
set -eu
umask 077
mkdir -p /srv/site
unzip -q /tmp/release.zip -d /srv/site
cd /srv/site
printf secret > .env
mkdir -p apps/say/downloads/content apps/say/.well-known /srv/private
printf private > apps/say/downloads/content/private.zip
printf protected > apps/say/.well-known/token
printf protected > apps/say/.user.ini
printf secret > /srv/private/key
ln -s /srv/private apps/say/link
sed -i 's@/usr/share/nginx/html@/srv/site/apps/say@g' /etc/nginx/conf.d/default.conf
exec nginx -g 'daemon off;'
`);
    docker("cp", archive, `${container}:/tmp/release.zip`);
    docker("start", container);
    const inspect = JSON.parse(docker("inspect", container))[0];
    const origin = `http://127.0.0.1:${inspect.NetworkSettings.Ports["80/tcp"][0].HostPort}`;
    // Wait briefly for this container's Nginx listener before asserting responses.
    for (let attempt = 0; ; attempt++) {
      try { await fetch(origin); break; } catch (error) {
        if (attempt === 19) throw error;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
    const paths = ["/", "/admin", "/admin/", "/index.html", "/admin/index.html", "/logo.png?v=20261116", "/say.css", "/admin/admin.css"];
    for (const url of paths) assert.equal((await fetch(origin + url, { redirect: "manual" })).status, 403, `before repair: ${url}`);
    docker("exec", container, "sh", "/srv/site/deploy/fix-web-permissions.sh");
    for (const url of paths) assert.equal((await fetch(origin + url, { redirect: "manual" })).status, url === "/admin" ? 301 : 200, `after repair: ${url}`);
    const logo = await fetch(origin + "/logo.png?v=20261116");
    assert.match(logo.headers.get("content-type"), /image\/png/);
    assert.deepEqual(Buffer.from(await logo.arrayBuffer()), entries["apps/say/logo.png"]);
    for (const page of ["/", "/admin/", "/message.html"]) {
      const file = page === "/" ? "apps/say/index.html" : page === "/admin/" ? "apps/say/admin/index.html" : "apps/say/message.html";
      assert.match(fs.readFileSync(path.resolve(__dirname, "..", file), "utf8"), /rel="icon" type="image\/png" href="\/logo\.png\?v=20261116"/);
    }
    docker("exec", container, "sh", "/srv/site/deploy/fix-web-permissions.sh");
    for (const [file, mode] of [[".env", "600"], ["apps/say/.user.ini", "600"], ["apps/say/.well-known", "700"], ["apps/say/downloads/content", "700"], ["apps/say/downloads/content/private.zip", "600"], ["/srv/private", "700"], ["/srv/private/key", "600"]]) {
      assert.equal(docker("exec", "-w", "/srv/site", container, "stat", "-c", "%a", file), mode, `protected: ${file}`);
    }
    docker("exec", container, "rm", "-rf", "/srv/site/apps/say/downloads");
    docker("exec", container, "sh", "/srv/site/deploy/fix-web-permissions.sh");
    assert.equal(docker("exec", container, "stat", "-c", "%a", "/srv/site/apps/say/downloads"), "755", "empty seed creates readable downloads directory");
    docker("exec", container, "mv", "/srv/site/apps/say/admin/index.html", "/srv/site/apps/say/admin/missing.html");
    assert.throws(() => docker("exec", container, "sh", "/srv/site/deploy/fix-web-permissions.sh"), "missing entry page must stop repair");
  } finally {
    try { docker("rm", "-f", container); } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  }
});
