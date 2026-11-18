const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const root = path.resolve(__dirname, "..");
const desktop = createRequire(path.join(root, "apps/desktop/package.json"));
const source = fs.readFileSync(path.join(root, "apps/desktop/src/views/PanelWindow.vue"), "utf8");
const browserTest = { skip: !process.env.TEST_BROWSER_MODULE, timeout: 60000 };

test("real canvas exports 2:3 posters without text collisions for long copy and 0 to 15 apps", browserTest, async () => {
  const browser = await require(process.env.TEST_BROWSER_MODULE).chromium.launch({ headless: true, channel: "msedge" });
  try {
    const page = await browser.newPage({ viewport: { width: 760, height: 1120 } });
    const logo = fs.readFileSync(path.join(root, "apps/desktop/src/assets/logo/logo.png"));
    const character = process.env.TEST_CHARACTER_PNG ? fs.readFileSync(process.env.TEST_CHARACTER_PNG) : logo;
    await page.route("**/*", route => {
      const name = new URL(route.request().url()).pathname;
      if (name === "/logo.png" || name === "/character.png") return route.fulfill({ body: name === "/logo.png" ? logo : character, contentType: "image/png" });
      return route.fulfill({ contentType: "text/html", body: '<!doctype html><body style="margin:0"><img id="preview" style="display:block;width:720px;margin:20px"></body>' });
    });
    await page.goto("https://poster.test/");
    const start = source.indexOf("async function loadShareImage(");
    const end = source.indexOf("/** Save the PNG", start);
    const duration = source.slice(source.indexOf("function formatCompactDuration("), source.indexOf("const activityCompanion"));
    const code = desktop("typescript").transpileModule(duration + source.slice(start, end), {
      compilerOptions: { target: desktop("typescript").ScriptTarget.ES2022 },
    }).outputText;
    const qr = await desktop("qrcode").toDataURL("https://twogether.dacongya.cn", { width: 148, margin: 2 });
    await page.evaluate(({ code, qr }) => {
      window.shareBusy = { value: false }; window.shareStatus = { value: "" }; window.sharePreview = { value: "" };
      window.activityStats = { value: {} }; window.appVersion = { value: "0.0.5" };
      window.characterId = { value: "fixture" }; window.characterChoices = { value: [] };
      window.developer = { value: {} }; window.rankedApps = { value: [] }; window.appIcons = { value: {} };
      window.logoUrl = "/logo.png"; window.sayPageBase = "https://twogether.dacongya.cn";
      window.getAction = () => ({ frames: ["/character.png"] }); window.getDefaultAction = () => "idle";
      window.refreshActivityStats = async () => {}; window.refreshAppIcons = async () => {}; window.QRCode = { toDataURL: async () => qr };
      window.textBounds = [];
      const original = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function (text, x, y, ...args) {
        const m = this.measureText(text);
        const left = this.textAlign === "center" ? x - m.width / 2 : this.textAlign === "right" ? x - m.width : x;
        textBounds.push({ text: String(text), left, right: left + m.width, top: y - m.actualBoundingBoxAscent, bottom: y + m.actualBoundingBoxDescent });
        return original.call(this, text, x, y, ...args);
      };
      (0, eval)(code + '\nwindow.renderPoster = buildShareImage; window.posterWrap = wrapShareText;');
    }, { code, qr });
    for (const count of [0, 1, 5, 10, 15]) {
      const result = await page.evaluate(async (count) => {
        textBounds.length = 0;
        characterChoices.value = [{ id: "fixture", label: count === 10 ? "一个特别长的伙伴名字需要正确换行显示" : "今天的伙伴" }];
        developer.value = { name: "开发者姓名".repeat(30), email: "long-email-".repeat(20) + "@example.test" };
        activityStats.value = { companionMs: 3600000, totalCompanionMs: 9007199254740991, streakDays: 12345, appUsageEnabled: true };
        rankedApps.value = Array.from({ length: count }, (_, i) => ({ name: "应用" + i, path: String(i), ms: 18000000 + i * 60000 }));
        appIcons.value = { 0: "/logo.png" };
        window.pickShareWarmLine = () => "你已经走得很远了，今晚可以歇一歇";
        await renderPoster();
        if (!sharePreview.value) throw new Error(shareStatus.value);
        const image = document.getElementById("preview"); image.src = sharePreview.value; await image.decode();
        const canvas = document.createElement("canvas"); canvas.width = 720; canvas.height = 1080;
        const ctx = canvas.getContext("2d"); ctx.drawImage(image, 0, 0);
        const pixels = ctx.getImageData(0, 0, 720, 1080).data;
        let nonBackground = 0;
        for (let i = 0; i < pixels.length; i += 4) if (pixels[i] < 200) nonBackground++;
        return { width: image.naturalWidth, height: image.naturalHeight, busy: shareBusy.value, status: shareStatus.value, bounds: textBounds, nonBackground, data: sharePreview.value };
      }, count);
      assert.equal(result.width, 720); assert.equal(result.height, 1080); assert.equal(result.busy, false);
      assert(result.nonBackground > 5000, "export contains visible content");
      assert(result.bounds.some(item => item.text === "今日使用"));
      assert.equal(result.bounds.filter(item => /h\d+m$/.test(item.text)).length, Math.min(count, count > 10 ? 9 : 10));
      if (count > 10) assert(result.bounds.some(item => item.text === "+6"));
      for (const rect of result.bounds) assert(rect.left >= 0 && rect.right <= 720 && rect.top >= 0 && rect.bottom <= 1080, JSON.stringify(rect));
      for (let i = 0; i < result.bounds.length; i++) for (const b of result.bounds.slice(i + 1)) {
        const a = result.bounds[i];
        assert(!(a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top), `overlap: ${a.text} / ${b.text}`);
      }
      if (count === 10 && process.env.TEST_ARTIFACT_DIR) {
        fs.mkdirSync(process.env.TEST_ARTIFACT_DIR, { recursive: true });
        fs.writeFileSync(path.join(process.env.TEST_ARTIFACT_DIR, "share-0.0.5.png"), Buffer.from(result.data.split(",")[1], "base64"));
      }
    }
    await page.evaluate(() => { characterChoices.value = []; activityStats.value.appUsageEnabled = false; });
    await page.evaluate(() => renderPoster());
    assert(await page.evaluate(() => textBounds.some(item => item.text === "软件统计未开启")));
    assert(await page.evaluate(() => textBounds.some(item => item.text === "未选择伙伴")));
  } finally { await browser.close(); }
});
