const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { createRequire } = require("node:module");
const serverRequire = createRequire(path.resolve(__dirname, "../apps/server/package.json"));
const { zipSync } = serverRequire("fflate");
const root = path.resolve(__dirname, "..");
const assets = path.join(root, "apps/desktop/src/assets/characters");
const output = path.join(root, "apps/say/downloads/content");
const seed = path.join(root, "deploy/content-seed");
fs.mkdirSync(output, { recursive: true });
fs.mkdirSync(seed, { recursive: true });
const catalog = { revision: "", characters: [] };
const labels = { idle: "待机", wave: "挥手", heart: "比心" };

// Seed the administrator with existing artwork without overwriting deployed administrator data.
for (const gender of ["male", "female"]) {
  const character = { id: gender, name: gender === "male" ? "男生" : "女生", gender, enabled: true, actions: [] };
  for (const actionId of fs.readdirSync(path.join(assets, gender)).sort()) {
    if (actionId === "wave" || (gender === "male" && actionId === "heart")) continue;
    const directory = path.join(assets, gender, actionId);
    if (!fs.statSync(directory).isDirectory()) continue;
    const names = fs.readdirSync(directory).filter((name) => name.endsWith(".png")).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
    if (!names.length) continue;
    const files = Object.fromEntries(names.map((name, index) => [`frame_${String(index + 1).padStart(4, "0")}.png`, fs.readFileSync(path.join(directory, name))]));
    const zip = zipSync(files, { level: 0, mtime: new Date("2020-01-01T00:00:00Z") });
    const sha256 = crypto.createHash("sha256").update(zip).digest("hex");
    fs.writeFileSync(path.join(output, `${sha256}.zip`), zip);
    fs.writeFileSync(path.join(output, `${sha256}.png`), files[Object.keys(files)[0]]);
    character.actions.push({ id: actionId, name: labels[actionId] || actionId, fps: 24, loop: actionId === "idle", enabled: true, sha256, url: `/downloads/content/${sha256}.zip`, preview: `/downloads/content/${sha256}.png`, frameCount: names.length });
  }
  catalog.characters.push(character);
}
catalog.revision = crypto.createHash("sha256").update(JSON.stringify(catalog.characters)).digest("hex");
fs.writeFileSync(path.join(seed, "catalog.json"), JSON.stringify(catalog, null, 2));
const fflateDir = path.dirname(serverRequire.resolve("fflate/package.json"));
fs.copyFileSync(path.join(fflateDir, "umd/index.js"), path.join(root, "apps/say/admin/fflate.js"));
fs.copyFileSync(path.join(fflateDir, "LICENSE"), path.join(root, "apps/say/admin/fflate.LICENSE"));
process.stdout.write(`Prepared ${catalog.characters.length} characters and ${catalog.characters.reduce((count, item) => count + item.actions.length, 0)} actions.\n`);
