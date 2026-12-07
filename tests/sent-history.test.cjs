const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const os = require('node:os');
const owned = 'V2-' + 'A'.repeat(32);
const other = 'V2-' + 'B'.repeat(32);
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2ioAAAAASUVORK5CYII=', 'base64');

/** Serve the real sender page and browser storage with isolated delivery/receipt HTTP boundaries. */
async function fixture() {
  const receipts = new Map(), watchers = new Map(), queries = [];
  let sequence = 0, rejectSend = false, rejectStatus = false;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const ok = (data) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ data })); };
    if (url.pathname === '/message.html' || url.pathname === '/say.css' || url.pathname === '/logo.png') {
      res.setHeader('Content-Type', url.pathname.endsWith('.html') ? 'text/html; charset=utf-8' : url.pathname.endsWith('.css') ? 'text/css' : 'image/png');
      return res.end(fs.readFileSync(path.resolve(__dirname, '../apps/say', url.pathname.slice(1))));
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    const data = req.headers['content-type']?.includes('application/json') && body ? JSON.parse(body) : {};
    if (!url.pathname.includes('/receipts/') && /\/inbox\/[^/]+\/status$/.test(url.pathname)) return ok({ online: true, acceptsImages: true });
    if (/\/inbox\/[^/]+\/(messages|images)$/.test(url.pathname)) {
      if (rejectSend) { res.statusCode = 500; return ok({}); }
      if (url.pathname.includes('/ABCDEF/')) return ok({ delivered: 1 });
      const receipt = (++sequence).toString(16).padStart(64, '0');
      receipts.set(receipt, 'unread');
      return ok({ delivered: 1, receipt });
    }
    if (url.pathname.endsWith('/inbox/receipts/status')) {
      queries.push({ url: req.url, receipt: data.receipt });
      if (rejectStatus) { res.statusCode = 500; return ok({}); }
      if (!receipts.has(data.receipt)) { res.statusCode = 404; return ok({}); }
      return ok({ status: receipts.get(data.receipt) });
    }
    if (url.pathname.endsWith('/inbox/receipts/stream')) {
      if (!receipts.has(data.receipt)) { res.statusCode = 404; return res.end(); }
      res.setHeader('Content-Type', 'text/event-stream');
      res.write(`data: ${JSON.stringify({ status: receipts.get(data.receipt) })}\n\n`);
      const set = watchers.get(data.receipt) || new Set();
      watchers.set(data.receipt, set);
      set.add(res);
      res.on('close', () => set.delete(res));
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    origin: `http://127.0.0.1:${server.address().port}`, receipts, queries,
    rejectSend(value) { rejectSend = value; },
    rejectStatus(value) { rejectStatus = value; },
    /** Deliver only the chosen receipt's state to its live subscribers. */
    update(receipt, state) {
      receipts.set(receipt, state);
      for (const response of watchers.get(receipt) || []) response.write(`data: ${JSON.stringify({ status: state })}\n\n`);
    },
    /** Dispose all SSE connections before closing the fixture. */
    async close() { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); },
  };
}

test('sender history survives reload and isolates recipients, environments and browsers', { skip: !process.env.TEST_BROWSER_MODULE, timeout: 90000 }, async (t) => {
  const browser = await require(process.env.TEST_BROWSER_MODULE).chromium.launch({ headless: true, channel: 'msedge' });
  const f = await fixture();
  const context = await browser.newContext();
  await context.route('**/*', route => new URL(route.request().url()).origin === f.origin ? route.continue() : route.abort());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  /** Open an actual sender link; history must not require the desktop to be present in this test. */
  async function visit(target, code = owned, api = '/api/v1') {
    await target.goto(`${f.origin}/message.html?api=${encodeURIComponent(api)}&code=${code}`);
    await target.locator('#submit').waitFor({ state: 'visible' });
    await target.waitForFunction(() => !document.getElementById('submit').disabled);
  }
  /** Wait until successful delivery has finished its separate local transaction. */
  async function send(target, text) {
    await target.locator('#text').fill(text);
    await target.locator('#submit').click();
    await target.waitForFunction(() => document.getElementById('status').textContent.includes('送到啦') && !document.getElementById('submit').disabled);
  }
  /** Expand the native disclosure and wait for local rendering and optional receipt refresh. */
  async function open(target) {
    if (!(await target.locator('#sent-history').evaluate(el => el.open))) await target.locator('#sent-history summary').click();
    await target.waitForFunction(() => document.getElementById('history-list').getAttribute('aria-busy') === 'false');
  }
  try {
    await t.test('successful text/image records survive reload; failed sends are excluded', async () => {
      await visit(page);
      await open(page);
      assert.equal(await page.locator('#history-notice').textContent(), '还没有发送记录。');
      const text = '<img src=x onerror="window.injected=true">\n今天也要加油呀';
      await send(page, text);
      const firstReceipt = [...f.receipts.keys()].at(-1);
      await page.locator('#image-file').setInputFiles({ name: 'hello.png', mimeType: 'image/png', buffer: png });
      await page.waitForFunction(() => !document.getElementById('image-preview').hidden && !document.getElementById('submit').disabled);
      await send(page, '一张小图片');
      assert.equal(await page.locator('#history-list li').count(), 2);
      assert.equal(await page.locator('#history-list .history-text').nth(1).textContent(), text);
      assert.equal(await page.evaluate(() => window.injected), undefined);
      const imageReceipt = [...f.receipts.keys()].at(-1);
      f.update(imageReceipt, 'read');
      await page.waitForFunction(() => document.querySelector('#history-list .history-state')?.textContent === '已读');
      await page.reload();
      await open(page);
      assert.equal(await page.locator('#history-list li').count(), 2);
      await page.waitForFunction(() => document.querySelector('#history-list img')?.naturalWidth === 1);
      f.update(imageReceipt, 'liked');
      await page.waitForFunction(() => document.querySelector('#history-list .history-state')?.textContent === '对方已点赞');
      f.receipts.set(firstReceipt, 'read');
      await page.locator('#history-refresh').click();
      await page.waitForFunction(() => document.querySelectorAll('#history-list .history-state')[1]?.textContent === '已读');
      await page.reload();
      await open(page);
      assert.deepEqual(await page.locator('#history-list .history-state').allTextContents(), ['对方已点赞', '已读']);
      f.rejectSend(true);
      await page.locator('#text').fill('失败的留言');
      await page.locator('#submit').click();
      await page.waitForFunction(() => document.getElementById('status').textContent.includes('发送失败'));
      assert.equal(await page.locator('#history-list li').count(), 2);
      assert.equal(await page.locator('#text').inputValue(), '失败的留言');
      f.rejectSend(false);
      assert(f.queries.every(query => !query.url.includes(query.receipt)));
    });

    await t.test('another recipient, API environment and browser cannot see these records', async () => {
      const separated = await context.newPage();
      await visit(separated, other);
      await open(separated);
      assert.equal(await separated.locator('#history-list li').count(), 0);
      await visit(separated, owned, '/alternate/v1');
      await open(separated);
      assert.equal(await separated.locator('#history-list li').count(), 0);
      const privateContext = await browser.newContext();
      await privateContext.route('**/*', route => new URL(route.request().url()).origin === f.origin ? route.continue() : route.abort());
      const stranger = await privateContext.newPage();
      await visit(stranger);
      await open(stranger);
      assert.equal(await stranger.locator('#history-list li').count(), 0);
      await privateContext.close();
      await separated.close();
    });

    await t.test('receipt outages and expired receipts retain the sent content', async () => {
      await page.bringToFront();
      await send(page, '等待回执的留言');
      const pending = [...f.receipts.keys()].at(-1);
      await send(page, '最新的留言');
      f.rejectStatus(true);
      await page.locator('#history-refresh').click();
      await page.waitForFunction(() => document.getElementById('history-notice').textContent.includes('部分回执暂未更新'));
      assert.equal(await page.locator('#history-list .history-state').nth(1).textContent(), '未读');
      f.rejectStatus(false);
      f.receipts.delete(pending);
      await page.locator('#history-refresh').click();
      await page.waitForFunction(() => document.querySelectorAll('#history-list .history-state')[1]?.textContent === '回执已不可用');
      assert.equal(await page.locator('#history-list .history-text').nth(1).textContent(), '等待回执的留言');
    });

    await t.test('legacy links keep local records and reveal earlier batches without receipt requests', async () => {
      await visit(page, 'ABCDEF');
      for (let i = 1; i <= 12; i++) await send(page, `旧链接留言 ${i}`);
      const before = f.queries.length;
      await open(page);
      assert.equal(await page.locator('#history-list li').count(), 10);
      assert.equal(await page.locator('#history-list .history-text').first().textContent(), '旧链接留言 12');
      await page.locator('#history-more').click();
      await page.waitForFunction(() => document.querySelectorAll('#history-list li').length === 12);
      assert.equal(await page.locator('#history-list .history-text').last().textContent(), '旧链接留言 1');
      assert.equal(await page.locator('#history-more').isHidden(), true);
      assert.equal(await page.locator('#receipt-status').isHidden(), true);
      assert.equal(f.queries.length, before);
    });

    await t.test('browser storage denial preserves sending and shows session-only records', async () => {
      const denied = await browser.newContext();
      await denied.route('**/*', route => new URL(route.request().url()).origin === f.origin ? route.continue() : route.abort());
      await denied.addInitScript(() => Object.defineProperty(window, 'indexedDB', { get() { throw new DOMException('Denied', 'SecurityError'); } }));
      const target = await denied.newPage();
      await visit(target);
      await send(target, '无法保存但已经送达');
      await send(target, '本页第二条');
      await open(target);
      assert.equal(await target.locator('#history-list li').count(), 2);
      assert((await target.locator('#history-notice').textContent()).includes('刷新后会丢失'));
      assert((await target.locator('#status').textContent()).includes('送到啦'));
      await denied.close();
    });

    await t.test('concurrent tabs append records without overwriting and long text fits mobile/desktop', async () => {
      await visit(page, other);
      const second = await context.newPage();
      await visit(second, other);
      await Promise.all([send(page, 'X'.repeat(100)), send(second, '另一个窗口的留言')]);
      await page.bringToFront();
      await open(page);
      assert.equal(await page.locator('#history-list li').count(), 2);
      assert((await page.locator('#history-list').textContent()).includes('另一个窗口的留言'));
      for (const width of [320, 768, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      }
      await page.setViewportSize({ width: 320, height: 900 });
      await page.locator('#sent-history').scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(os.tmpdir(), 'twogether-sent-history-mobile.png'), fullPage: true });
      await page.setViewportSize({ width: 1280, height: 1000 });
      await page.screenshot({ path: path.join(os.tmpdir(), 'twogether-sent-history-desktop.png'), fullPage: true });
      await second.close();
      assert.deepEqual(errors, []);
    });
  } finally {
    await browser.close();
    await f.close();
  }
});
