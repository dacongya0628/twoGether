const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const os = require('node:os');
const { createRequire } = require('node:module');
const desktopRoot = path.resolve(__dirname, '../apps/desktop');
const desktop = createRequire(path.join(desktopRoot, 'package.json'));
const owned = 'V2-' + 'A'.repeat(32);
const legacy = 'ABCDEF';

test('desktop details and sender pages isolate receipts (browser with isolated HTTP/SSE fixture)', { skip: !process.env.TEST_BROWSER_MODULE, timeout: 60000 }, async () => {
  const { parse, compileScript } = desktop('vue/compiler-sfc');
  const ts = desktop('typescript');
  const file = path.join(desktopRoot, 'src/components/InboxMailList.vue');
  const result = parse(fs.readFileSync(file, 'utf8'), { filename: file });
  assert.deepEqual(result.errors, []);
  const script = compileScript(result.descriptor, { id: 'inbox-test', inlineTemplate: true }).content;
  const js = ts.transpileModule(script, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const instance = await require(process.env.TEST_BROWSER_MODULE).chromium.launch({ headless: true, channel: 'msedge' });
  const messages = new Map(), receipts = new Map(), watchers = new Map(), marks = [];
  let sequence = 0, rejectRead = false, statusQueries = 0;
  const fixture = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const ok = (data) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ data })); };
    if (url.pathname === '/desktop') { res.setHeader('Content-Type', 'text/html; charset=utf-8'); return res.end('<button id="focus">聚焦窗口</button><button id="list">留言信箱</button><div id="app"></div><div role="status" id="notice"></div>'); }
    if (url.pathname === '/message.html') { res.setHeader('Content-Type', 'text/html; charset=utf-8'); return res.end(fs.readFileSync(path.resolve(__dirname, '../apps/say/message.html'))); }
    let body = '';
    for await (const part of req) body += part;
    const data = body ? JSON.parse(body) : {};
    if (url.pathname === '/api/v1/inbox/receipts/status') { statusQueries++; return ok({ status: 'unread' }); }
    if (url.pathname === '/api/v1/inbox/receipts/stream') {
      const id = receipts.get(data.receipt);
      if (!id) { res.statusCode = 404; return res.end(); }
      res.setHeader('Content-Type', 'text/event-stream');
      res.write(`data: ${JSON.stringify({ status: messages.get(id).read ? 'read' : 'unread' })}\n\n`);
      const set = watchers.get(id) || new Set();
      watchers.set(id, set);
      set.add(res);
      res.on('close', () => set.delete(res));
      return;
    }
    const mark = url.pathname.match(/^\/api\/v1\/inbox\/messages\/(.*)\/read$/);
    if (mark) {
      const id = mark[1];
      if (rejectRead || req.headers.authorization !== 'Bearer integration-recipient' || !messages.get(id)?.eventId) { res.statusCode = 401; return res.end(); }
      marks.push(id);
      messages.get(id).read = true;
      for (const watcher of watchers.get(id) || []) watcher.end('data: {"status":"read"}\n\n');
      return ok({ ok: true });
    }
    if (/\/inbox\/[^/]+\/status$/.test(url.pathname)) return ok({ online: true });
    const send = url.pathname.match(/^\/api\/v1\/inbox\/([^/]+)\/messages$/);
    if (send) {
      const id = String(++sequence), eventId = send[1] === owned ? id : undefined;
      messages.set(id, { id, eventId, text: data.text, at: Date.now(), read: false });
      if (!eventId) return ok({ delivered: 1 });
      const receipt = sequence.toString(16).padStart(64, '0');
      receipts.set(receipt, id);
      return ok({ delivered: 1, receipt });
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${fixture.address().port}`;
  try {
    const context = await instance.newContext();
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    async function send(code, text) {
      const page = await context.newPage();
      await page.goto(`${origin}/message.html?api=/api/v1&code=${code}`);
      await page.locator('#text').fill(text);
      await page.locator('#submit').click();
      await page.waitForFunction(() => document.getElementById('status').textContent.includes('送到啦'));
      return page;
    }
    const first = await send(owned, '愿今天的你忙里有闲，也有人惦记。\n'.repeat(5).trim());
    const second = await send(owned, '第二条');
    const old = await send(legacy, '旧留言');
    const panel = await context.newPage();
    await panel.goto(origin + '/desktop');
    await panel.addStyleTag({ content: 'body { font: 13px "Microsoft YaHei", sans-serif; margin: 16px; color: #3e3a44; }' + result.descriptor.styles[0].content });
    await panel.addScriptTag({ path: desktop.resolve('vue/dist/vue.global.js') });
    await panel.addScriptTag({ content: 'window.vue = Vue;' });
    await panel.addScriptTag({ path: path.resolve(path.dirname(desktop.resolve('lucide-vue-next/package.json')), 'dist/umd/lucide-vue-next.js') });
    await panel.addScriptTag({ content: `(() => {
      const exports = {};
      const require = (name) => {
        if (name === 'vue') return Vue;
        if (name === 'lucide-vue-next') return window.LucideVueNext;
        if (name.endsWith('/InboxImagePreview.vue')) return { default: { render: () => null } };
        if (name.endsWith('/owned-inbox')) return { useInboxCredential: () => Vue.ref('integration-recipient') };
        if (name.endsWith('/inbox-mail')) return { markMailRead: async () => {} };
        if (name.endsWith('/inbox')) return { acknowledgeInboxMessage: async (id, token) => {
          const response = await fetch('/api/v1/inbox/messages/' + id + '/read', { method: 'POST', headers: { Authorization: 'Bearer ' + token } });
          if (!response.ok) throw new Error('rejected');
        } };
        throw new Error(name);
      };
      ${js}
      const inbox = Vue.ref([]), visible = Vue.ref(false);
      document.getElementById('list').onclick = () => { visible.value = true; };
      window.deliver = (mails) => {
        inbox.value = mails;
        document.getElementById('notice').textContent = '收到新留言';
      };
      Vue.createApp({ setup: () => () => visible.value ? Vue.h(exports.default, { mails: inbox.value }) : null }).mount('#app');
    })();` });
    await panel.evaluate((mails) => window.deliver(mails), [...messages.values()]);
    assert.equal(await panel.locator('#notice').textContent(), '收到新留言');
    await panel.bringToFront();
    await panel.locator('#focus').focus();
    assert.deepEqual(marks, []);
    await panel.locator('#list').click();
    const rows = panel.getByRole('list', { name: '留言列表' }).getByRole('button');
    assert.equal(await rows.count(), 3);
    assert(!(await panel.locator('.mail-list').textContent()).includes('第一条'));
    assert.deepEqual(marks, []);
    await rows.nth(1).click();
    const detail = panel.getByRole('dialog', { name: '留言详情' });
    assert.equal(await detail.locator('.detail-text').textContent(), '第二条');
    await second.bringToFront();
    await second.waitForFunction(() => document.getElementById('receipt-status').textContent === '最近一条留言：已读');
    await first.bringToFront();
    await first.waitForFunction(() => document.getElementById('receipt-status').textContent === '最近一条留言：未读');
    assert.equal(await first.locator('#receipt-status').textContent(), '最近一条留言：未读');
    assert.deepEqual(marks, ['2']);
    await panel.bringToFront();
    await detail.getByRole('button', { name: '关闭' }).click();
    await rows.nth(2).click();
    assert.equal(await detail.locator('.detail-text').textContent(), '旧留言');
    assert.equal(await old.locator('#receipt-status').isHidden(), true);
    assert.deepEqual(marks, ['2']);
    await detail.getByRole('button', { name: '关闭' }).click();
    rejectRead = true;
    await rows.nth(0).click();
    await panel.waitForFunction(() => document.querySelector('.receipt-error')?.textContent.includes('未能发送'));
    assert.equal(messages.get('1').read, false);
    await detail.getByRole('button', { name: '关闭' }).click();
    rejectRead = false;
    await rows.nth(0).click();
    for (const [width, height] of [[320, 360], [640, 360], [640, 640]]) {
      await panel.setViewportSize({ width, height });
      assert.equal(await detail.evaluate(el => el.scrollWidth > el.clientWidth), false);
      assert.equal(await panel.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      assert.equal(await detail.getByRole('button', { name: '关闭', exact: true }).evaluate(el => {
        const box = el.getBoundingClientRect();
        return box.top >= 0 && box.bottom <= innerHeight;
      }), true);
    }
    await panel.screenshot({ path: path.join(os.tmpdir(), 'twogether-receipts-detail.png') });
    await first.bringToFront();
    await first.waitForFunction(() => document.getElementById('receipt-status').textContent === '最近一条留言：已读');
    assert.deepEqual(marks, ['2', '1']);
    assert.equal(statusQueries, 0);
  } finally {
    await instance.close();
    fixture.closeAllConnections();
    await new Promise(resolve => fixture.close(resolve));
  }
});
