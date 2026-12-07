const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const syncFs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createRequire } = require('node:module');
const server = createRequire(path.resolve(__dirname, '../apps/server/package.json'));
const desktop = createRequire(path.resolve(__dirname, '../apps/desktop/package.json'));
server('reflect-metadata');
const { Module, ValidationPipe } = server('@nestjs/common');
const { NestFactory } = server('@nestjs/core');
const { InboxHub } = server('./dist/messages/inbox.hub');
const { InboxImagesService } = server('./dist/messages/inbox-images.service');
const { MessagesController } = server('./dist/messages/messages.controller');
const { PrismaService } = server('./dist/common/prisma/prisma.service');
const { DesktopUsersService } = server('./dist/users/desktop-users.service');
const { AllExceptionsFilter } = server('./dist/common/filters/http-exception.filter');
const { database, databaseTest } = require('./helpers/database.cjs');
const code = 'V2-' + 'A'.repeat(32);
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2ioAAAAASUVORK5CYII=', 'base64');

/** Compile the real Vue/store modules while replacing only native and account boundaries. */
function browserModules() {
  const ts = desktop('typescript');
  const { parse, compileScript, compileStyle } = desktop('vue/compiler-sfc');
  const modules = {};
  let css = '';
  for (const file of ['desktop/inbox-mail.ts', 'desktop/inbox-images.ts', 'components/InboxImagePreview.vue', 'components/InboxMailList.vue', 'components/InboxImageSettings.vue', 'views/InboxImageWindow.vue']) {
    const source = syncFs.readFileSync(path.resolve(__dirname, '../apps/desktop/src', file), 'utf8');
    let script = source;
    const scopeId = `data-v-image-test-${Object.keys(modules).length}`;
    if (file.endsWith('.vue')) {
      const parsed = parse(source);
      assert.deepEqual(parsed.errors, []);
      script = compileScript(parsed.descriptor, { id: scopeId, inlineTemplate: true }).content;
      for (const style of parsed.descriptor.styles) {
        const compiled = compileStyle({ source: style.content, filename: file, id: scopeId, scoped: style.scoped });
        assert.deepEqual(compiled.errors, []);
        css += compiled.code;
      }
    }
    modules[path.posix.basename(file).replace(/\.(vue|ts)$/, '')] = ts.transpileModule(script, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText + (file.endsWith('.vue') ? `\nexports.default.__scopeId = ${JSON.stringify(scopeId)};` : '');
  }
  return { modules, css };
}

/** Serve actual Nest controllers with disposable files and an explicit in-memory database double. */
async function fixture() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'twogether-image-test-'));
  const previous = process.env.ADMIN_DATA_DIR;
  process.env.ADMIN_DATA_DIR = directory;
  const rows = [];
  const inbox = { code, ownerId: 'owner', imagesEnabled: true, owner: { enabled: true } };
  const model = {
    quota: false,
    /** Match the subset of Prisma filters exercised by the HTTP controllers. */
    match(row, where = {}) {
      return Object.entries(where).every(([key, value]) => {
        if (value && typeof value === 'object') {
          if ('not' in value) return row[key] !== value.not;
          if ('in' in value) return value.in.includes(row[key]);
          if ('lte' in value) return row[key] != null && row[key] <= value.lte;
          if ('gte' in value) return row[key] != null && row[key] >= value.gte;
        }
        return row[key] === value;
      });
    },
    async create({ data }) { const row = { id: `event${rows.length + 1}-${randomUUID()}`, createdAt: new Date(), readAt: null, likedAt: null, imageKey: null, ...data }; rows.push(row); return row; },
    async findUnique({ where }) { return rows.find(row => this.match(row, where)) || null; },
    async findFirst(args) { return this.findUnique(args); },
    async findMany({ where }) { return rows.filter(row => this.match(row, where)); },
    async count({ where }) { return (await this.findMany({ where })).length; },
    async aggregate({ where }) { const found = await this.findMany({ where }); return { _sum: { imageBytes: this.quota ? 1024 ** 3 : found.reduce((sum, row) => sum + (row.imageBytes || 0), 0) }, _count: found.length }; },
    async update({ where, data }) { const row = await this.findUnique({ where }); assert(row); Object.assign(row, data); return row; },
    async updateMany({ where, data }) { const found = await this.findMany({ where }); found.forEach(row => Object.assign(row, data)); return { count: found.length }; },
    async delete({ where }) { const row = await this.findUnique({ where }); rows.splice(rows.indexOf(row), 1); return row; },
  };
  const prisma = { inboxEvent: model, inboxCode: {
    async findUnique({ where }) { return where.code === code || where.ownerId === 'owner' ? inbox : null; },
    async updateMany({ where, data }) { if (where.ownerId !== 'owner') return { count: 0 }; Object.assign(inbox, data); return { count: 1 }; },
  } };
  const users = { async optional(req) {
    const token = req.headers.authorization;
    return token === 'Bearer recipient' ? { id: 'owner', enabled: inbox.owner.enabled }
      : token === 'Bearer other' ? { id: 'other', enabled: true } : null;
  } };
  const hub = new InboxHub();
  const images = new InboxImagesService(prisma, hub);
  const requests = [], frames = [], streams = [];
  class TestModule {}
  Module({ controllers: [MessagesController], providers: [
    { provide: InboxHub, useValue: hub }, { provide: PrismaService, useValue: prisma },
    { provide: DesktopUsersService, useValue: users }, { provide: InboxImagesService, useValue: images },
  ] })(TestModule);
  const app = await NestFactory.create(TestModule, { logger: false });
  const browser = browserModules();
  app.use((req, res, next) => {
    requests.push({ method: req.method, path: req.path });
    const files = { '/message.html': 'message.html', '/say.css': 'say.css', '/logo.png': 'logo.png' };
    if (files[req.path]) return res.sendFile(path.resolve(__dirname, '../apps/say', files[req.path]));
    if (req.path === '/vue.js') return res.sendFile(desktop.resolve('vue/dist/vue.global.js'));
    if (req.path === '/desktop') return res.type('html').send('<!doctype html><html><head><meta charset="utf-8"></head><body><button id="list">留言信箱</button><div id="app"></div></body></html>');
    if (req.path === '/modules.js') return res.type('js').send(`
      const moduleSources = ${JSON.stringify(browser.modules)};
      const loaded = {};
      const token = Vue.ref('recipient');
      window.petSettings = { autoFloatImages: false };
      window.nativeCalls = [];
      window.imageExports = [];
      window.exportResult = '/test/received-image.png';
      let nativeVisible = false;
      const nativeListeners = {};
      const nativeWindow = {
        center: async () => nativeCalls.push('center'), show: async () => { nativeCalls.push('show'); nativeVisible = true; },
        isVisible: async () => nativeVisible, setFocusable: async value => nativeCalls.push('focusable:' + value),
        setFocus: async () => nativeCalls.push('focus'), hide: async () => { nativeCalls.push('hide'); nativeVisible = false; },
        startDragging: async () => nativeCalls.push('drag'),
        onFocusChanged: async () => () => {}, onCloseRequested: async () => () => {},
      };
      /** Resolve actual test modules by basename, stubbing only host platform services. */
      function require(name) {
        if (name === 'vue') return Vue;
        if (name === 'lucide-vue-next') return window.LucideVueNext;
        // Observe export commands without opening a dialog or changing the real desktop.
        if (name === '@tauri-apps/api/core') return { invoke: async (command, args) => {
          imageExports.push({ command, dataUrl: args.dataUrl });
          if (window.exportFailure) throw window.exportFailure;
          if (window.waitForExport) await new Promise(resolve => { window.releaseExport = resolve; });
          return window.exportResult;
        } };
        if (name.endsWith('/client')) return { IS_TEST_BUILD: false, apiBaseUrl: () => '/api/v1', apiRequest: async (path, options = {}) => {
          const response = await fetch('/api/v1' + path, { method: options.method, signal: options.signal, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + options.token }, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
          const json = await response.json(); if (!response.ok) throw new Error(json.error?.message || 'failed'); return json.data;
        } };
        if (name.endsWith('/owned-inbox')) return { useInboxCredential: () => token };
        if (name.endsWith('/storage')) return {
          loadPetState: async () => ({ ...petSettings }),
          savePetState: async patch => {
            if (window.settingsSaveFailure) throw new Error('Settings unavailable');
            Object.assign(petSettings, patch);
          },
        };
        if (name.endsWith('/inbox')) return { acknowledgeInboxMessage: async (id, token) => require('../api/client').apiRequest('/inbox/messages/' + id + '/read', { method: 'POST', token }) };
        if (name.endsWith('/user')) return { loadDesktopUser: async () => {} };
        if (name.endsWith('/events')) return { onInboxMail: async () => () => {}, emitInboxMail: async () => {} };
        if (name === '@tauri-apps/plugin-store') return { LazyStore: class { async get() {} } };
        if (name === '@tauri-apps/api/window') return { Window: { getByLabel: async () => nativeWindow }, getCurrentWindow: () => nativeWindow };
        if (name === '@tauri-apps/api/event') return {
          emitTo: async (_label, event) => { nativeCalls.push('emit'); await nativeListeners[event]?.(); },
          listen: async (event, listener) => { nativeListeners[event] = listener; return () => delete nativeListeners[event]; },
        };
        const key = name.split('/').pop().replace(/\\.(vue|ts)$/, '');
        if (loaded[key]) return loaded[key];
        const exports = {};
        new Function('require', 'exports', moduleSources[key])(require, exports);
        loaded[key] = exports;
        return exports;
      }
      window.mail = require('./inbox-mail');
      window.images = require('./inbox-images');
      window.rows = Vue.ref([]);
      const visible = Vue.ref(false);
      window.refreshMails = async () => { rows.value = await mail.loadMails(); };
      const MailList = require('./InboxMailList').default;
      Vue.createApp({ setup: () => () => visible.value ? Vue.h(MailList, { mails: rows.value, onChanged: refreshMails }) : null }).mount('#app');
      document.getElementById('list').onclick = () => { visible.value = true; };
      /** Mount the real receive/display controls with replaceable native persistence. */
      window.mountImageSettings = () => {
        const root = document.createElement('div'); document.body.append(root);
        const app = Vue.createApp(require('./InboxImageSettings').default); app.mount(root);
        window.unmountImageSettings = () => { app.unmount(); root.remove(); };
      };
      window.mountFloating = async () => {
        const root = document.createElement('div'); root.style = 'position:fixed;inset:0'; document.body.append(root);
        const app = Vue.createApp(require('./InboxImageWindow').default); app.mount(root);
        await new Promise(resolve => setTimeout(resolve, 20)); await nativeListeners['twogether://inbox/floating-image']?.();
        window.unmountFloating = () => { app.unmount(); root.remove(); };
      };
    `);
    next();
  });
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.useGlobalFilters(new AllExceptionsFilter());
  await app.listen(0, '127.0.0.1');
  const origin = await app.getUrl();
  /** Make one HTTP request with a recipient token only where the test explicitly supplies it. */
  async function request(route, { token, data, form, method = data || form ? 'POST' : 'GET' } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (data) headers['Content-Type'] = 'application/json';
    return fetch(origin + '/api/v1/inbox/' + route, { method, headers, body: form || (data && JSON.stringify(data)) });
  }
  /** Send a small real PNG through Multer and the actual upload route. */
  async function send(bytes = png, type = 'image/png') {
    const form = new FormData(); form.append('file', new Blob([bytes], { type }), 'test.png');
    return request(code + '/images', { form });
  }
  return { app, directory, prisma, model, rows, hub, images, inbox, requests, frames, origin, css: browser.css, request, send,
    /** Advertise one image-capable recipient without a business desktop or database. */
    async online() { await hub.subscribe(code, { write: frame => frames.push(JSON.parse(frame.slice(6))) }, 'male', ['idle'], undefined, true); },
    /** Close only test streams and delete the test-specific temporary directory. */
    async close() { streams.forEach(item => item.abort()); app.getHttpServer().closeAllConnections(); await app.close(); if (previous === undefined) delete process.env.ADMIN_DATA_DIR; else process.env.ADMIN_DATA_DIR = previous; await fs.rm(directory, { recursive: true, force: true }); },
    streams,
  };
}

test('private image HTTP upload, capabilities, ownership, receipts, quotas and disk cleanup', { timeout: 45000 }, async () => {
  const f = await fixture();
  try {
    assert.equal((await f.send()).status, 404);
    await f.online();
    assert.equal((await f.request('messages/unknown/image')).status, 401);
    assert.equal((await f.request('ABCDEF/images', { form: new FormData() })).status, 400);
    assert.equal((await f.send(Buffer.from('<svg></svg>'), 'image/jpeg')).status, 400);
    assert.equal((await f.send(Buffer.alloc(5 * 1024 * 1024 + 1))).status, 413);
    const huge = Buffer.from(png); huge.writeUInt32BE(5000, 16);
    assert.equal((await f.send(huge)).status, 400);
    const broken = Buffer.from(png); broken.writeUInt32BE(9000, 8);
    assert.equal((await f.send(broken)).status, 400);
    const animation = Buffer.alloc(12); animation.write('acTL', 4);
    assert.equal((await f.send(Buffer.concat([png.subarray(0, -12), animation, png.subarray(-12)]))).status, 400);
    assert.equal((await fs.readdir(path.join(f.directory, 'inbox-images'))).length, 0);
    assert.equal((await f.request('preferences/images', { data: { enabled: 'true' }, token: 'recipient' })).status, 400);
    assert.equal((await f.request('preferences/images', { data: { enabled: false }, token: 'other' })).status, 404);
    await f.request('preferences/images', { data: { enabled: false }, token: 'recipient' });
    assert.equal((await (await f.request(code + '/status')).json()).data.acceptsImages, false);
    assert.equal((await f.send()).status, 400);
    await f.request('preferences/images', { data: { enabled: true }, token: 'recipient' });
    assert.equal((await (await f.request(code + '/status')).json()).data.acceptsImages, true);
    f.inbox.owner.enabled = false;
    assert.equal((await f.send()).status, 400);
    f.inbox.owner.enabled = true;
    const create = f.model.create;
    f.model.create = async () => { throw new Error('Simulated database failure'); };
    assert.equal((await f.send()).status, 500);
    assert.equal((await fs.readdir(path.join(f.directory, 'inbox-images'))).length, 0);
    f.model.create = create;
    const sent = await f.send();
    assert.equal(sent.status, 200);
    const { receipt } = (await sent.json()).data;
    const event = f.rows[0];
    assert.equal(f.frames[0].image.size, png.length);
    assert(!JSON.stringify(f.frames).includes('imageKey'));
    assert(!JSON.stringify(f.frames).includes('base64'));
    const own = await f.request(`messages/${event.id}/image`, { token: 'recipient' });
    assert.equal(own.status, 200);
    assert.match(own.headers.get('cache-control'), /private/);
    assert.equal(own.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await own.arrayBuffer()), png);
    for (const suffix of ['image', 'like', 'read']) {
      assert.equal((await f.request(`messages/${event.id}/${suffix}`, { token: 'other', method: suffix === 'image' ? 'GET' : 'POST' })).status, 404);
    }
    const abort = new AbortController(); f.streams.push(abort);
    const receiptStream = await fetch(f.origin + '/api/v1/inbox/receipts/stream', { method: 'POST', body: JSON.stringify({ receipt }), headers: { 'Content-Type': 'application/json' }, signal: abort.signal });
    const reader = receiptStream.body.getReader();
    assert.match(new TextDecoder().decode((await reader.read()).value), /unread/);
    await f.request(`messages/${event.id}/read`, { method: 'POST', token: 'recipient' });
    assert.match(new TextDecoder().decode((await reader.read()).value), /"read"/);
    assert.equal(event.likedAt, null);
    await f.request(`messages/${event.id}/like`, { method: 'POST', token: 'recipient' });
    assert.match(new TextDecoder().decode((await reader.read()).value), /liked/);
    const likedAt = event.likedAt;
    await f.request(`messages/${event.id}/like`, { method: 'POST', token: 'recipient' });
    assert.equal(event.likedAt, likedAt);
    assert.equal((await (await f.request('receipts/status', { data: { receipt } })).json()).data.status, 'liked');
    f.model.quota = true;
    assert.equal((await f.send()).status, 429);
    f.model.quota = false;
    const originalPublish = f.hub.publish.bind(f.hub);
    f.hub.publish = () => 0;
    assert.equal((await f.send()).status, 404);
    assert.equal(f.rows.length, 1);
    assert.equal((await fs.readdir(path.join(f.directory, 'inbox-images'))).length, 1);
    f.hub.publish = originalPublish;
    for (let i = 0; i < 4; i++) assert.equal((await f.send()).status, 200);
    assert.equal((await f.send()).status, 429);
    const file = f.images.path(event.imageKey);
    event.imageExpiresAt = new Date(Date.now() - 1);
    assert.equal((await f.request(`messages/${event.id}/image`, { token: 'recipient' })).status, 410);
    const orphan = f.images.path(`${randomUUID()}.png`);
    await fs.writeFile(orphan, png);
    await fs.utimes(orphan, new Date(0), new Date(0));
    await f.images.cleanup();
    await assert.rejects(fs.stat(file), { code: 'ENOENT' });
    await assert.rejects(fs.stat(orphan), { code: 'ENOENT' });
    assert.equal(event.imageKey, null);
    assert.equal(event.likedAt, likedAt);
    assert.equal(f.rows.length, 5);
  } finally { await f.close(); }
});

test('web upload/paste, real desktop image preview/cache and independent like SSE', { skip: !process.env.TEST_BROWSER_MODULE, timeout: 60000 }, async () => {
  const f = await fixture();
  const instance = await require(process.env.TEST_BROWSER_MODULE).chromium.launch({ headless: true, channel: 'msedge' });
  try {
    await f.online();
    const context = await instance.newContext();
    await context.route('**/*', route => new URL(route.request().url()).origin === f.origin ? route.continue() : route.abort());
    const sender = await context.newPage(), panel = await context.newPage();
    const errors = [];
    sender.on('pageerror', error => errors.push(error.message));
    panel.on('pageerror', error => errors.push(error.message));
    await panel.goto(f.origin + '/desktop');
    await panel.addStyleTag({ content: '* { box-sizing:border-box; } body { color:#413e49; font:13px "Microsoft YaHei",sans-serif; margin:16px; } [hidden] { display:none!important; }' + f.css });
    await panel.addScriptTag({ path: desktop.resolve('vue/dist/vue.global.js') });
    await panel.addScriptTag({ content: 'window.vue = Vue;' });
    await panel.addScriptTag({ path: path.resolve(path.dirname(desktop.resolve('lucide-vue-next/package.json')), 'dist/umd/lucide-vue-next.js') });
    await panel.addScriptTag({ url: f.origin + '/modules.js' });
    await sender.goto(f.origin + '/message.html?code=' + code);
    await sender.locator('#choose-image').waitFor({ state: 'visible' });
    await sender.waitForFunction(() => !document.getElementById('choose-image').disabled);
    const source = await sender.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 3000; canvas.height = 1500;
      const ctx = canvas.getContext('2d'); ctx.fillStyle = '#f6e3eb'; ctx.fillRect(0, 0, 3000, 1500);
      ctx.fillStyle = '#b94c6d'; ctx.font = '200px sans-serif'; ctx.fillText('Hello, partner', 180, 800);
      return canvas.toDataURL('image/png').split(',')[1];
    });
    await sender.locator('#image-file').setInputFiles({ name: 'hello.png', mimeType: 'image/png', buffer: Buffer.from(source, 'base64') });
    await sender.waitForFunction(() => document.getElementById('image-info').textContent.startsWith('2048 × 1024'));
    assert.equal(await sender.locator('#image-preview').isVisible(), true);
    await sender.locator('#remove-image').click();
    assert.equal(await sender.locator('#image-preview').isHidden(), true);
    await sender.locator('#text').focus();
    await sender.evaluate(base64 => {
      const file = new File([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], 'paste.png', { type: 'image/png' });
      const data = new DataTransfer(); data.items.add(file);
      document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, source);
    await sender.waitForFunction(() => !document.getElementById('image-preview').hidden && !document.getElementById('submit').disabled);
    await sender.locator('#text').fill('给今天的你');
    await f.request('preferences/images', { data: { enabled: false }, token: 'recipient' });
    await sender.locator('#submit').click();
    await sender.locator('#status.err').filter({ hasText: '关闭图片接收' }).waitFor();
    assert.equal(await sender.locator('#image-preview').isVisible(), true);
    assert.equal(await sender.locator('#text').inputValue(), '给今天的你');
    await f.request('preferences/images', { data: { enabled: true }, token: 'recipient' });
    await sender.evaluate(() => refreshPresence());
    await sender.locator('#submit').click();
    await sender.waitForFunction(() => document.getElementById('receipt-status').textContent === '最近一张图片：未读');
    const event = f.frames.at(-1);
    await panel.evaluate(async event => { await mail.addMail(event.text, event.id, event.image); await refreshMails(); }, event);
    assert.equal(f.requests.filter(item => item.path.endsWith('/image')).length, 0);
    await panel.evaluate(() => images.floatInboxImage(rows.value[0].id, false));
    assert.deepEqual(await panel.evaluate(() => nativeCalls), []);
    assert.equal(f.requests.filter(item => item.path.endsWith('/image')).length, 0);
    const preferenceWrites = f.requests.filter(item => item.method === 'POST' && item.path.endsWith('/preferences/images')).length;
    await panel.evaluate(() => mountImageSettings());
    const autoFloat = panel.getByRole('checkbox', { name: '收到图片时自动悬浮' });
    await panel.waitForFunction(() => !document.querySelector('.image-setting label:last-of-type input').disabled);
    assert.equal(await autoFloat.isChecked(), false);
    await panel.evaluate(() => { window.settingsSaveFailure = true; });
    await autoFloat.evaluate(input => input.click());
    await panel.getByRole('status').filter({ hasText: '自动悬浮设置保存失败' }).waitFor();
    assert.equal(await autoFloat.isChecked(), false);
    await panel.evaluate(() => { window.settingsSaveFailure = false; });
    await autoFloat.check();
    await panel.waitForFunction(() => petSettings.autoFloatImages);
    await panel.evaluate(() => { unmountImageSettings(); mountImageSettings(); });
    await panel.waitForFunction(() => document.querySelector('.image-setting label:last-of-type input').checked);
    await panel.setViewportSize({ width: 320, height: 640 });
    assert(await panel.locator('.image-setting label').evaluateAll(labels => labels.every(label => label.getBoundingClientRect().right <= innerWidth)));
    await panel.screenshot({ path: path.join(os.tmpdir(), 'twogether-inbox-image-settings.png') });
    await panel.setViewportSize({ width: 1280, height: 720 });
    await panel.evaluate(async () => { await mountFloating(); await images.floatInboxImage(rows.value[0].id, false); });
    await panel.locator('.floating-image img').waitFor();
    assert.equal(await panel.locator('.image-caption').textContent(), '给今天的你');
    assert.equal(f.rows[0].readAt, null);
    assert.equal(f.rows[0].likedAt, null);
    assert.equal(await panel.evaluate(() => rows.value[0].read), false);
    assert.deepEqual(await panel.evaluate(() => nativeCalls), ['center', 'focusable:false', 'show', 'focusable:true', 'emit']);
    await panel.evaluate(() => images.floatInboxImage(rows.value[0].id, false));
    assert.deepEqual(await panel.evaluate(() => nativeCalls.slice(5)), ['emit']);
    await panel.evaluate(() => { window.waitForExport = true; });
    await panel.getByRole('button', { name: '保存图片', exact: true }).click();
    await panel.getByRole('button', { name: '保存中…', exact: true }).waitFor();
    assert.equal(await panel.getByRole('button', { name: '设为壁纸', exact: true }).isDisabled(), true);
    await panel.waitForFunction(() => typeof window.releaseExport === 'function');
    await panel.evaluate(() => { window.waitForExport = false; window.releaseExport(); });
    await panel.getByRole('status').filter({ hasText: '图片已保存' }).waitFor();
    const saved = await panel.evaluate(() => imageExports.at(-1));
    assert.equal(saved.command, 'save_inbox_image');
    assert(saved.dataUrl.startsWith('data:image/png;base64,'));
    assert.equal(Buffer.from(saved.dataUrl.split(',')[1], 'base64').length, f.rows[0].imageBytes);
    await panel.evaluate(() => { window.exportResult = null; });
    await panel.getByRole('button', { name: '保存图片', exact: true }).click();
    await panel.waitForFunction(() => imageExports.length === 2 && !document.querySelector('.image-status') && !document.querySelector('.image-error'));
    await panel.evaluate(() => { window.exportFailure = '系统拒绝更改壁纸'; });
    await panel.getByRole('button', { name: '设为壁纸', exact: true }).click();
    await panel.getByRole('status').filter({ hasText: '系统拒绝更改壁纸' }).waitFor();
    assert.equal(await panel.getByRole('img', { name: '伙伴发来的图片' }).isVisible(), true);
    await panel.evaluate(() => { window.exportFailure = ''; window.exportResult = '/test/retained-wallpaper.png'; });
    await panel.getByRole('button', { name: '设为壁纸', exact: true }).click();
    await panel.getByRole('status').filter({ hasText: '已设为桌面壁纸' }).waitFor();
    assert.equal(await panel.evaluate(() => imageExports.at(-1).command), 'set_inbox_wallpaper');
    assert.equal(f.rows[0].readAt, null);
    assert.equal(f.rows[0].likedAt, null);
    await panel.getByRole('button', { name: '关闭悬浮图片' }).click();
    await panel.evaluate(() => { unmountFloating(); nativeCalls.length = 0; });
    await autoFloat.uncheck();
    await panel.waitForFunction(() => !petSettings.autoFloatImages);
    await panel.evaluate(() => images.floatInboxImage(rows.value[0].id, false));
    assert.deepEqual(await panel.evaluate(() => nativeCalls), []);
    assert.equal(f.requests.filter(item => item.method === 'POST' && item.path.endsWith('/preferences/images')).length, preferenceWrites);
    assert.equal(f.inbox.imagesEnabled, true);
    await panel.evaluate(() => unmountImageSettings());
    await panel.locator('#list').click();
    assert.equal(f.rows[0].readAt, null);
    await panel.getByRole('button', { name: /打开未读图片/ }).click();
    const detail = panel.getByRole('dialog', { name: '留言详情' });
    await detail.getByRole('img', { name: '伙伴发来的图片' }).waitFor();
    assert.equal(await detail.locator('header svg path').count() > 0, true);
    await sender.waitForFunction(() => document.getElementById('receipt-status').textContent === '最近一张图片：已读');
    assert.equal(f.rows[0].likedAt, null);
    assert.equal(await panel.evaluate(async id => (await mail.loadMailImage(id)) instanceof Blob, event.id), true);
    for (const width of [320, 640]) {
      await panel.setViewportSize({ width, height: 700 });
      assert(await detail.evaluate(el => el.scrollWidth <= el.clientWidth));
    }
    await panel.screenshot({ path: path.join(os.tmpdir(), 'twogether-inbox-image-detail.png') });
    await detail.getByRole('button', { name: '悬浮到桌面' }).click();
    await panel.waitForFunction(() => nativeCalls.length === 4);
    assert.deepEqual(await panel.evaluate(() => nativeCalls), ['center', 'show', 'focus', 'emit']);
    await detail.getByRole('button', { name: '关闭', exact: true }).click();
    assert.equal(await panel.getByRole('button', { name: /打开图片/ }).evaluate(el => el === document.activeElement), true);
    await panel.route('**/api/v1/**', route => route.abort());
    const downloads = f.requests.filter(item => item.path.endsWith('/image')).length;
    await panel.getByRole('button', { name: /打开图片/ }).click();
    await detail.getByRole('img').waitFor();
    assert.equal(f.requests.filter(item => item.path.endsWith('/image')).length, downloads);
    await detail.getByRole('button', { name: '保存图片', exact: true }).click();
    await detail.getByRole('status').filter({ hasText: '图片已保存' }).waitFor();
    await detail.getByRole('button', { name: '设为壁纸', exact: true }).click();
    await detail.getByRole('status').filter({ hasText: '已设为桌面壁纸' }).waitFor();
    assert.equal(f.requests.filter(item => item.path.endsWith('/image')).length, downloads);
    assert.equal(f.rows[0].likedAt, null);
    await detail.getByRole('button', { name: '点赞', exact: true }).click();
    await detail.getByRole('status').filter({ hasText: 'fetch' }).waitFor();
    assert.equal(f.rows[0].likedAt, null);
    await panel.unroute('**/api/v1/**');
    await detail.getByRole('button', { name: '点赞', exact: true }).click();
    await sender.waitForFunction(() => document.getElementById('receipt-status').textContent === '最近一张图片：对方已点赞');
    await detail.getByRole('button', { name: '关闭', exact: true }).click();
    await panel.setViewportSize({ width: 320, height: 360 });
    await panel.evaluate(() => mountFloating());
    await panel.waitForFunction(() => document.querySelector('.floating-image img')?.naturalWidth > 0);
    assert(await panel.locator('.floating-image').evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
    assert(await panel.locator('.image-tools').evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
    assert(await panel.locator('.image-actions button').evaluateAll(buttons => buttons.every(button => {
      const rect = button.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth && button.scrollWidth <= button.clientWidth;
    })));
    await panel.getByRole('button', { name: '放大图片' }).click();
    assert.equal(await panel.locator('output').textContent(), '125%');
    await panel.getByRole('button', { name: '适应窗口' }).click();
    await panel.locator('.drag-handle').dispatchEvent('pointerdown', { button: 0 });
    assert((await panel.evaluate(() => nativeCalls)).includes('drag'));
    await panel.screenshot({ path: path.join(os.tmpdir(), 'twogether-inbox-image-floating.png') });
    await panel.getByRole('button', { name: '关闭悬浮图片' }).click();
    assert((await panel.evaluate(() => nativeCalls)).includes('hide'));
    await panel.evaluate(() => unmountFloating());
    await panel.evaluate(() => mail.clearMails());
    assert.equal(await panel.evaluate(async id => !!(await mail.loadMailImage(id)), event.id), false);
    await f.request('preferences/images', { data: { enabled: false }, token: 'recipient' });
    await sender.evaluate(() => refreshPresence());
    assert.equal(await sender.locator('#choose-image').isDisabled(), true);
    assert.equal(f.requests.some(item => item.path === '/api/v1/inbox/receipts/status'), false);
    assert.deepEqual(errors, []);
  } finally { await instance.close(); await f.close(); }
});

test('MySQL image migration, metadata, independent idempotent likes and expiration', databaseTest, async () => {
  const db = await database();
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'twogether-image-mysql-'));
  const previous = process.env.ADMIN_DATA_DIR;
  process.env.ADMIN_DATA_DIR = directory;
  const hub = new InboxHub();
  const images = new InboxImagesService(db.prisma, hub);
  try {
    await images.onModuleInit();
    const users = new DesktopUsersService(db.prisma);
    const controller = new MessagesController(hub, db.prisma, users, images);
    const owner = { headers: { authorization: `Bearer tg_${'f'.repeat(64)}` } };
    await users.session(owner);
    const issued = (await controller.issueCode(owner)).data.code;
    const inbox = await db.prisma.inboxCode.findUniqueOrThrow({ where: { code: issued } });
    assert.equal(inbox.imagesEnabled, true);
    const frames = [];
    await hub.subscribe(issued, { write: data => frames.push(JSON.parse(data.slice(6))) }, 'male', ['idle'], undefined, true);
    const sent = await controller.sendImage(issued, 'photo', { buffer: png });
    const row = await db.prisma.inboxEvent.findUniqueOrThrow({ where: { id: frames[0].id } });
    assert.deepEqual([row.imageMime, row.imageWidth, row.imageHeight, row.imageBytes, row.recipientId], ['image/png', 1, 1, png.length, inbox.ownerId]);
    assert.equal(row.likedAt, null);
    await controller.markRead(row.id, owner);
    assert.equal((await controller.receiptStatus(sent.data.receipt)).data.status, 'read');
    await Promise.all(Array.from({ length: 5 }, () => controller.likeImage(row.id, owner)));
    const liked = await db.prisma.inboxEvent.findUniqueOrThrow({ where: { id: row.id } });
    await controller.likeImage(row.id, owner);
    assert.deepEqual((await db.prisma.inboxEvent.findUniqueOrThrow({ where: { id: row.id } })).likedAt, liked.likedAt);
    assert.equal((await controller.receiptStatus(sent.data.receipt)).data.status, 'liked');
    await db.prisma.inboxEvent.update({ where: { id: row.id }, data: { imageExpiresAt: new Date(0) } });
    await images.cleanup();
    assert.equal((await db.prisma.inboxEvent.findUniqueOrThrow({ where: { id: row.id } })).imageKey, null);
    await assert.rejects(fs.stat(images.path(row.imageKey)), { code: 'ENOENT' });
  } finally {
    images.onModuleDestroy();
    if (previous === undefined) delete process.env.ADMIN_DATA_DIR; else process.env.ADMIN_DATA_DIR = previous;
    await fs.rm(directory, { recursive: true, force: true });
    await db.close();
  }
});
