const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const root = path.resolve(__dirname, "..");
const desktop = createRequire(path.join(root, "apps/desktop/package.json"));
const source = fs.readFileSync(path.join(root, "apps/desktop/src/views/PanelWindow.vue"), "utf8");
const browserTest = { skip: !process.env.TEST_BROWSER_MODULE, timeout: 60000 };

test("all four randomly selected poster layouts export complete 2:3 images without collisions", browserTest, async () => {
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
      window.textBounds = []; window.imageBounds = [];
      const drawImage = CanvasRenderingContext2D.prototype.drawImage;
      CanvasRenderingContext2D.prototype.drawImage = function (image, ...args) {
        if (image instanceof ImageBitmap) imageBounds.push({ x: args[0], y: args[1], width: args[2], height: args[3], originalWidth: image.width, originalHeight: image.height });
        return drawImage.call(this, image, ...args);
      };
      const original = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function (text, x, y, ...args) {
        const m = this.measureText(text);
        const left = this.textAlign === "center" ? x - m.width / 2 : this.textAlign === "right" ? x - m.width : x;
        textBounds.push({ text: String(text), left, right: left + m.width, top: y - m.actualBoundingBoxAscent, bottom: y + m.actualBoundingBoxDescent });
        return original.call(this, text, x, y, ...args);
      };
      (0, eval)(code + '\nwindow.renderPoster = buildShareImage; window.posterWrap = wrapShareText; window.posterStyles = SHARE_POSTER_STYLES; window.resetShareStyleMemory = () => { lastShareStyleId = ""; }; window.currentShareStyleId = () => lastShareStyleId;');
    }, { code, qr });
    const compositions = new Set();
    for (let styleIndex = 0; styleIndex < 4; styleIndex++) {
    for (const [count, keyPresses, mouseClicks, expectedInput] of [
      [0, 0, 0, "0 次"],
      [1, 0, 5200, "5,200 次"],
      [5, 2400, 0, "2,400 次"],
      [10, 2400, 5200, "7,600 次"],
      [15, 987654321, 123456789, "1,111,111,110 次"],
    ]) {
      const result = await page.evaluate(async ({ count, keyPresses, mouseClicks, styleIndex }) => {
        textBounds.length = 0; imageBounds.length = 0;
        resetShareStyleMemory();
        Math.random = () => (styleIndex + 0.5) / posterStyles.length;
        sharePreview.value = "";
        characterId.value = "fixture";
        characterChoices.value = [{ id: "fixture", label: count === 10 ? "一个特别长的伙伴名字需要正确换行显示" : "今天的伙伴" }];
        developer.value = { name: "开发者姓名".repeat(30), email: "long-email-".repeat(20) + "@example.test" };
        activityStats.value = { companionMs: 3600000, totalCompanionMs: 9007199254740991, streakDays: 12345, keyboardEnabled: true, keyPresses, mouseClicks, appUsageEnabled: true };
        rankedApps.value = Array.from({ length: count }, (_, i) => ({ name: "应用" + i, path: String(i), ms: 18000000 + i * 60000 }));
        const square = document.createElement("canvas"); square.width = square.height = 48;
        square.getContext("2d").fillStyle = "#00bb00"; square.getContext("2d").fillRect(0, 0, 48, 48);
        const rectangle = document.createElement("canvas"); rectangle.width = 48; rectangle.height = 24;
        rectangle.getContext("2d").fillStyle = "#0088ee"; rectangle.getContext("2d").fillRect(0, 0, 48, 24);
        appIcons.value = { 0: square.toDataURL(), 1: rectangle.toDataURL() };
        window.posterQuote = count === 10 ? "你已经走得很远了，今晚可以歇一歇。愿每个努力生活的日子，都有人陪你一起慢慢走过。" : count === 15 ? "慢慢来，生活总会给你温柔的回答。".repeat(20) + "🌸" : "你已经走得很远了，今晚可以歇一歇";
        characterChoices.value[0].shareQuotes = [posterQuote];
        await renderPoster();
        if (!sharePreview.value) throw new Error(shareStatus.value);
        const image = document.getElementById("preview"); image.src = sharePreview.value; await image.decode();
        const canvas = document.createElement("canvas"); canvas.width = 720; canvas.height = 1080;
        const ctx = canvas.getContext("2d"); ctx.drawImage(image, 0, 0);
        const pixels = ctx.getImageData(0, 0, 720, 1080).data;
        let nonBackground = 0;
        for (let i = 0; i < pixels.length; i += 4) if (pixels[i] < 200) nonBackground++;
        const icons = imageBounds.filter(item => item.y > 300 && item.width <= 48);
        const corners = icons[0] ? [[1, 1], [46, 1], [1, 46], [46, 46]].map(([x, y]) => Array.from(ctx.getImageData(icons[0].x + x, icons[0].y + y, 1, 1).data)) : [];
        return { style: posterStyles[styleIndex], width: image.naturalWidth, height: image.naturalHeight, busy: shareBusy.value, status: shareStatus.value, bounds: textBounds, nonBackground, data: sharePreview.value, quote: posterQuote, images: imageBounds, icons, corners };
      }, { count, keyPresses, mouseClicks, styleIndex });
      const { style } = result;
      assert(result.status.includes(style.name), "random selection renders the requested layout");
      assert.equal(result.width, 720); assert.equal(result.height, 1080); assert.equal(result.busy, false);
      assert(result.nonBackground > 5000, "export contains visible content");
      assert(result.bounds.some(item => item.text === "今日软件使用统计"));
      assert.deepEqual(result.bounds.filter(item => ["今日陪伴", "今日操作", "连续陪伴"].includes(item.text)).map(item => item.text), ["今日陪伴", "今日操作", "连续陪伴"]);
      assert.equal(result.bounds.some(item => item.text === "累计陪伴"), false);
      const input = result.bounds.find(item => item.text === expectedInput);
      const inputPosition = style.stats.positions?.[1];
      const statWidth = inputPosition?.width ?? style.stats.width / 3;
      const inputLeft = inputPosition ? inputPosition.cx - statWidth / 2 : style.stats.x + statWidth;
      assert(input && input.left >= inputLeft && input.right <= inputLeft + statWidth, "keyboard presses and mouse clicks fit their statistic area");
      if (style.id === "journal") {
        const labels = ["今日陪伴", "今日操作", "连续陪伴"].map(text => result.bounds.find(item => item.text === text));
        assert(labels[0].top < labels[1].top && labels[1].top < labels[2].top, "journal statistics form staggered annotations rather than a horizontal row");
        assert(labels[0].right < style.hero.x && labels[1].left > style.hero.x + style.hero.width && labels[2].right < style.hero.x, "journal annotations alternate on both sides of the central character");
      }
      const quoteStart = result.bounds.findIndex(item => item.text.startsWith("“"));
      const quoteEnd = result.bounds.findIndex(item => item.text === "今天也在身边陪着你");
      const quoteLines = result.bounds.slice(quoteStart, quoteEnd);
      assert.equal(quoteLines.map(item => item.text).join(""), `“${result.quote}”`, "complete quote survives wrapping without an ellipsis or broken emoji");
      const quote = style.quote || { x: style.copy.x, width: style.copy.width };
      const copyLeft = quote.x - (style.copy.align === "center" ? quote.width / 2 : 0);
      assert(quoteLines.every(item => item.left >= copyLeft - 0.01 && item.right <= copyLeft + quote.width + 0.01 && item.bottom <= style.copy.quoteBottom), "complete quote fits its reserved area");
      const hero = result.images[1];
      assert(hero && hero.width > 200 && hero.height > 200, "character remains prominent");
      assert(hero.x >= style.hero.x && hero.y >= style.hero.y && hero.x + hero.width <= style.hero.x + style.hero.width + 1 && hero.y + hero.height <= style.hero.y + style.hero.height + 1, "complete character fits its composition");
      assert(Math.abs(hero.width / hero.height - hero.originalWidth / hero.originalHeight) < 0.01, "character aspect ratio is preserved");
      if (count === 10) compositions.add(JSON.stringify([hero.x, hero.y, style.copy.x, style.copy.nameY, input.left, input.top]));
      if (count) for (const pixel of result.corners) assert.deepEqual(pixel, [0, 187, 0, 255], "all square icon corners remain visible");
      if (count >= 5) assert.equal(result.icons[1].width / result.icons[1].height, 2, "rectangular icons retain their aspect ratio");
      assert.equal(result.bounds.filter(item => /h\d+m$/.test(item.text)).length, Math.min(count, count > 10 ? 9 : 10));
      if (count > 10) assert(result.bounds.some(item => item.text === "+6"));
      for (const rect of result.bounds) assert(rect.left >= 0 && rect.right <= 720 && rect.top >= 0 && rect.bottom <= 1080, JSON.stringify(rect));
      for (let i = 0; i < result.bounds.length; i++) for (const b of result.bounds.slice(i + 1)) {
        const a = result.bounds[i];
        assert(!(a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top), `overlap: ${a.text} / ${b.text}`);
      }
      for (const a of result.bounds) for (const image of result.images) {
        assert(!(a.left < image.x + image.width && a.right > image.x && a.top < image.y + image.height && a.bottom > image.y), `text overlaps an image in ${style.id}: ${a.text}`);
      }
      if (count === 10 && process.env.TEST_ARTIFACT_DIR) {
        fs.mkdirSync(process.env.TEST_ARTIFACT_DIR, { recursive: true });
        fs.writeFileSync(path.join(process.env.TEST_ARTIFACT_DIR, `share-${style.id}.png`), Buffer.from(result.data.split(",")[1], "base64"));
      }
    }
    await page.evaluate(async () => {
      textBounds.length = 0;
      characterChoices.value = []; characterId.value = ""; activityStats.value.appUsageEnabled = false; activityStats.value.keyboardEnabled = false;
      await renderPoster();
    });
    assert(await page.evaluate(() => textBounds.some(item => item.text === "软件统计未开启")));
    assert(await page.evaluate(() => textBounds.some(item => item.text === "未选择伙伴")));
    assert(await page.evaluate(() => textBounds.some(item => item.text === "暂无伙伴形象")));
    assert(await page.evaluate(() => textBounds.some(item => item.text === "未开启")));
    assert.equal(await page.evaluate(() => textBounds.some(item => /[\d,]+ 次$/.test(item.text))), false, "disabled input statistics do not expose retained counts or show a misleading zero");
    }
    assert.equal(compositions.size, 4, "layouts change composition rather than just colors");
    const switched = await page.evaluate(async () => {
      resetShareStyleMemory();
      Math.random = () => 0.1;
      await renderPoster();
      const first = currentShareStyleId();
      Math.random = () => 0;
      await renderPoster();
      return { first, second: currentShareStyleId(), status: shareStatus.value };
    });
    assert.notEqual(switched.first, switched.second, "regenerating excludes the previous layout");
    assert(switched.status.includes("已生成"), "style switch regenerates a preview");
  } finally { await browser.close(); }
});
