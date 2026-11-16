const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { createRequire } = require("node:module");
const serverRequire = createRequire(path.resolve(__dirname, "../apps/server/package.json"));
const { zipSync } = serverRequire("fflate");
const root = path.resolve(__dirname, "..");
const packRoot = path.join(root, "deploy/pack-characters");
const desktopAssets = path.join(root, "apps/desktop/src/assets/characters");
const output = path.join(root, "apps/say/downloads/content");
const seed = path.join(root, "deploy/content-seed");
const ID = /^[a-z][a-z0-9_-]{0,39}$/;
const GENDERS = { nan: "male", nv: "female" };
fs.mkdirSync(output, { recursive: true });
fs.mkdirSync(seed, { recursive: true });
if (!fs.existsSync(packRoot)) throw new Error(`缺少打包角色目录: ${packRoot}`);

/** Copy pack characters into the desktop mirror without relying on fs.cpSync. */
function copyDir(source, target) {
  fs.mkdirSync(target, { recursive: true });
  for (const name of fs.readdirSync(source)) {
    const from = path.join(source, name);
    const to = path.join(target, name);
    if (fs.statSync(from).isDirectory()) copyDir(from, to);
    else fs.copyFileSync(from, to);
  }
}

// Keep the desktop mirror identical to the pack directory used for seeds.
fs.rmSync(desktopAssets, { recursive: true, force: true });
copyDir(packRoot, desktopAssets);

const catalog = { revision: "", characters: [] };
const seen = new Set();

// Path: pack-characters/nan|nv/<character>/<action>/*.png
for (const genderKey of fs.readdirSync(packRoot).sort()) {
  const genderDir = path.join(packRoot, genderKey);
  if (!fs.statSync(genderDir).isDirectory()) continue;
  const gender = GENDERS[genderKey];
  if (!gender) throw new Error(`打包根目录只允许 nan 或 nv: ${genderKey}`);
  for (const characterId of fs.readdirSync(genderDir).sort()) {
    const characterDir = path.join(genderDir, characterId);
    if (!fs.statSync(characterDir).isDirectory()) continue;
    if (!ID.test(characterId)) {
      throw new Error(`角色目录名须以小写字母开头，仅含字母、数字、下划线和短横线: ${genderKey}/${characterId}`);
    }
    if (seen.has(characterId)) throw new Error(`角色名重复: ${characterId}`);
    seen.add(characterId);
    const character = { id: characterId, name: characterId, gender, enabled: true, actions: [] };
    for (const actionId of fs.readdirSync(characterDir).sort()) {
      const directory = path.join(characterDir, actionId);
      if (!fs.statSync(directory).isDirectory()) continue;
      if (!ID.test(actionId)) {
        throw new Error(`动作目录名须以小写字母开头，仅含字母、数字、下划线和短横线: ${genderKey}/${characterId}/${actionId}`);
      }
      const names = fs.readdirSync(directory).filter((name) => name.endsWith(".png")).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
      if (!names.length) continue;
      const files = Object.fromEntries(names.map((name, index) => [`frame_${String(index + 1).padStart(4, "0")}.png`, fs.readFileSync(path.join(directory, name))]));
      const zip = zipSync(files, { level: 0, mtime: new Date("2020-01-01T00:00:00Z") });
      const sha256 = crypto.createHash("sha256").update(zip).digest("hex");
      fs.writeFileSync(path.join(output, `${sha256}.zip`), zip);
      fs.writeFileSync(path.join(output, `${sha256}.png`), files[Object.keys(files)[0]]);
      character.actions.push({
        id: actionId,
        name: actionId,
        fps: 24,
        loop: actionId === "idle",
        enabled: true,
        sha256,
        url: `/downloads/content/${sha256}.zip`,
        preview: `/downloads/content/${sha256}.png`,
        frameCount: names.length,
      });
    }
    if (!character.actions.length) throw new Error(`角色没有任何动作帧: ${genderKey}/${characterId}`);
    if (!character.actions.some((item) => item.id === "idle" && item.loop)) {
      throw new Error(`角色缺少循环待机动作 idle: ${genderKey}/${characterId}`);
    }
    catalog.characters.push(character);
  }
}
if (!catalog.characters.length) throw new Error("deploy/pack-characters 下没有可打包角色");
catalog.revision = crypto.createHash("sha256").update(JSON.stringify(catalog.characters)).digest("hex");
fs.writeFileSync(path.join(seed, "catalog.json"), JSON.stringify(catalog, null, 2));
const fflateDir = path.dirname(serverRequire.resolve("fflate/package.json"));
fs.copyFileSync(path.join(fflateDir, "umd/index.js"), path.join(root, "apps/say/admin/fflate.js"));
fs.copyFileSync(path.join(fflateDir, "LICENSE"), path.join(root, "apps/say/admin/fflate.LICENSE"));
process.stdout.write(`Prepared ${catalog.characters.length} characters and ${catalog.characters.reduce((count, item) => count + item.actions.length, 0)} actions.\n`);
