const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const root = path.resolve(__dirname, '..');
const desktop = path.join(root, 'apps/desktop');
const server = path.join(root, 'apps/server');
const desktopRequire = createRequire(path.join(desktop, 'package.json'));
const ts = desktopRequire('typescript');
const shared = require(path.join(root, 'packages/shared/dist/index.js'));
/** 跨 vm 运行域的断言比较前转为普通对象。 */
const plain = (value) => JSON.parse(JSON.stringify(value));

const toPosix = (value) => value.replace(/\\/g, '/');
const desktopModule = (name) => toPosix(path.join(desktop, 'src/desktop', name));
const serverModule = (name) => toPosix(path.join(server, 'src', name));

/** 用真实 TypeScript 源码加载模块，可替换依赖与全局对象。 */
function makeLoader(overrides = {}, globals = {}) {
  const cache = new Map();
  function load(absNoExt) {
    if (overrides[absNoExt]) return overrides[absNoExt];
    if (cache.has(absNoExt)) return cache.get(absNoExt);
    const file = `${absNoExt}.ts`;
    const source = fs.readFileSync(file, 'utf8');
    const code = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, experimentalDecorators: true },
    }).outputText;
    const exports = {};
    cache.set(absNoExt, exports);
    const external = createRequire(file);
    const requireFn = (spec) => {
      if (spec.startsWith('.')) return load(toPosix(path.resolve(path.dirname(file), spec)));
      if (Object.prototype.hasOwnProperty.call(overrides, spec)) return overrides[spec];
      return external(spec);
    };
    vm.runInNewContext(code, {
      exports, module: { exports }, require: requireFn,
      Date, Math, JSON, Promise, structuredClone, console, URL, process, AbortSignal, setTimeout, clearTimeout,
      ...globals,
    });
    return exports;
  }
  return load;
}

test('农历与公历节日在已知日期命中，桌面端与共享节日表一致', () => {
  const load = makeLoader();
  const holidays = load(desktopModule('holidays'));
  assert.deepEqual(plain(holidays.BUILTIN_HOLIDAYS), plain(shared.BUILTIN_HOLIDAYS));
  const ids = (y, m, d) => plain(holidays.holidaysOn(y, m, d).map((item) => item.id));
  assert.deepEqual(ids(2026, 2, 17), ['spring_festival']);
  assert.deepEqual(ids(2026, 2, 16), ['new_year_eve']);
  assert.deepEqual(ids(2026, 9, 25), ['mid_autumn']);
  assert.deepEqual(ids(2026, 6, 19), ['dragon_boat']);
  assert.deepEqual(ids(2026, 8, 19), ['qixi']);
  assert.deepEqual(ids(2025, 1, 29), ['spring_festival']);
  assert.deepEqual(ids(2025, 10, 6), ['mid_autumn']);
  assert.deepEqual(ids(2025, 5, 31), ['dragon_boat']);
  assert.deepEqual(ids(2024, 2, 10), ['spring_festival']);
  assert.deepEqual(ids(2026, 1, 1), ['new_year']);
  assert.deepEqual(ids(2026, 5, 20), ['love_day']);
  assert.deepEqual(ids(2026, 12, 25), ['christmas']);
  assert.deepEqual(ids(2026, 12, 26), []);
  // 闰月不当作正月的元宵节。
  let leapDay = null;
  for (const month of [7, 8]) {
    for (let day = 1; day <= 31 && !leapDay; day += 1) {
      const lunar = holidays.solarToLunar(2025, month, day);
      if (lunar && lunar.leap && lunar.month === 6 && lunar.day === 15) leapDay = [2025, month, day];
    }
  }
  assert.ok(leapDay, '2025 年应有闰六月十五');
  assert.deepEqual(ids(...leapDay), []);
});

test('自定义节日、文案覆盖与配置规范化', () => {
  const load = makeLoader();
  const holidays = load(desktopModule('holidays'));
  const custom = [{ id: 'local_a', name: '纪念日', date: '12-26', greetings: [] }];
  const hits = holidays.holidaysOn(2026, 12, 26, custom);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].name, '纪念日');
  assert.ok(hits[0].greetings[0].includes('纪念日'));
  const withGreeting = holidays.holidaysOn(2026, 12, 26, [{ ...custom[0], greetings: ['今天也要开心'] }]);
  assert.deepEqual(plain(withGreeting[0].greetings), ['今天也要开心']);
  const overridden = holidays.holidaysOn(2026, 12, 25, [], { christmas: ['自定义圣诞', '  '] });
  assert.deepEqual(plain(overridden[0].greetings), ['自定义圣诞']);

  const remote = holidays.normalizeHolidayRemote({
    enabled: true, time: '25:99',
    greetings: { christmas: '第一行\n第二行', 'bad id': ['x'], '': ['y'] },
    customFestivals: [
      { id: 'c1', name: '坏日期', date: '13-40' },
      { id: 'c2', name: '生日', date: '05-01', greetings: ['生日快乐'] },
      { id: 'bad id', name: '坏标识', date: '05-02' },
    ],
  });
  assert.equal(remote.enabled, true);
  assert.equal(remote.time, '09:00');
  assert.deepEqual(plain(remote.greetings), { christmas: ['第一行', '第二行'] });
  assert.equal(remote.customFestivals.length, 1);
  assert.deepEqual(plain(remote.customFestivals[0]), { id: 'c2', name: '生日', date: '05-01', greetings: ['生日快乐'] });

  const defaults = holidays.normalizeHolidayGreeting({});
  assert.equal(defaults.enabled, true);
  assert.equal(defaults.time, '09:00');
  assert.equal(defaults.greetings.christmas, '');
  assert.deepEqual(plain(defaults.customFestivals), []);
  assert.equal(holidays.normalizeHolidayGreeting({ enabled: false, time: 'bad' }).enabled, false);
  assert.equal(holidays.normalizeHolidayGreeting({ enabled: false, time: 'bad' }).time, '09:00');
});

function runnerFixture() {
  const saves = [];
  const messages = [];
  const load = makeLoader({
    [desktopModule('storage')]: { savePetState: async (state) => { saves.push(state); } },
    [toPosix(path.join(desktop, 'src/api/client'))]: { apiRequest: async () => null },
  }, { window: { setInterval: () => 1, clearInterval: () => {} } });
  const { HolidayGreetingRunner } = load(desktopModule('holiday-runner'));
  const holidays = load(desktopModule('holidays'));
  const runner = new HolidayGreetingRunner((text) => { messages.push(text); });
  /** 直接注入设置，避免测试依赖真实日期触发定时检查。 */
  const use = (settings, remote = null) => { runner.settings = settings; runner.remote = remote; };
  return { runner, messages, saves, holidays, use };
}

test('本机祝福运行器：未到点不触发、当天只触发一次、遵守开关', async () => {
  const f = runnerFixture();
  const settings = f.holidays.normalizeHolidayGreeting({ enabled: true, time: '09:00' });
  f.use(settings);
  await f.runner.check(new Date(2026, 11, 25, 8, 59));
  assert.equal(f.messages.length, 0);
  await f.runner.check(new Date(2026, 11, 25, 9, 0));
  assert.equal(f.messages.length, 1);
  assert.ok(f.holidays.BUILTIN_HOLIDAYS.find((item) => item.id === 'christmas').greetings.includes(f.messages[0]));
  assert.equal(f.saves.length, 1);
  assert.deepEqual(plain(f.saves[0].holidayGreeting.greetedKeys), ['2026-12-25:christmas']);
  await f.runner.check(new Date(2026, 11, 25, 10, 0));
  assert.equal(f.messages.length, 1);
  await f.runner.check(new Date(2026, 11, 26, 10, 0));
  assert.equal(f.messages.length, 1);
  await f.runner.check(new Date(2027, 0, 1, 9, 1));
  assert.equal(f.messages.length, 2);

  const off = runnerFixture();
  off.use(off.holidays.normalizeHolidayGreeting({ enabled: false }));
  await off.runner.check(new Date(2026, 11, 25, 9, 0));
  assert.equal(off.messages.length, 0);
});

test('本机祝福运行器：本机文案优先于远程配置，远程与自定义节日生效', async () => {
  const local = runnerFixture();
  local.use(local.holidays.normalizeHolidayGreeting({ enabled: true, greetings: { christmas: '本机圣诞' } }),
    local.holidays.normalizeHolidayRemote({ enabled: true, time: '09:00', greetings: { christmas: ['远程圣诞'] }, customFestivals: [] }));
  await local.runner.check(new Date(2026, 11, 25, 9, 0));
  assert.deepEqual(local.messages, ['本机圣诞']);

  const remote = runnerFixture();
  remote.use(remote.holidays.normalizeHolidayGreeting({ enabled: true }), remote.holidays.normalizeHolidayRemote({
    enabled: true, time: '09:00', greetings: { christmas: ['远程圣诞'] },
    customFestivals: [{ id: 'custom_y', name: '生日', date: '12-27', greetings: ['生日快乐'] }],
  }));
  await remote.runner.check(new Date(2026, 11, 25, 9, 0));
  assert.deepEqual(remote.messages, ['远程圣诞']);
  await remote.runner.check(new Date(2026, 11, 27, 9, 0));
  assert.deepEqual(remote.messages, ['远程圣诞', '生日快乐']);

  const custom = runnerFixture();
  custom.use(custom.holidays.normalizeHolidayGreeting({
    enabled: true,
    customFestivals: [{ id: 'local_x', name: '纪念日', date: '12-26', greeting: '纪念日快乐\n第二行' }],
  }));
  await custom.runner.check(new Date(2026, 11, 26, 9, 0));
  assert.equal(custom.messages.length, 1);
  assert.ok(['纪念日快乐', '第二行'].includes(custom.messages[0]));
});

function serviceFixture(config, options = {}) {
  const state = { initialized: true, holidayGreeting: config, holidayGreetingState: options.state ?? null };
  const calls = { events: [], published: [], stateUpdates: [] };
  const recipients = options.recipients ?? [{ code: 'V2-AAA', ownerId: 'u1' }, { code: 'V2-BBB', ownerId: 'u2' }];
  let eventId = 0;
  const prisma = {
    siteSettings: {
      findUnique: async () => ({ ...state }),
      update: async ({ data }) => { calls.stateUpdates.push(data.holidayGreetingState); state.holidayGreetingState = data.holidayGreetingState; return {}; },
    },
    inboxCode: { findMany: async () => recipients },
    inboxEvent: {
      create: async ({ data }) => { const event = { id: `e${++eventId}`, ...data }; calls.events.push(event); return event; },
      update: async ({ where, data }) => { const event = calls.events.find((item) => item.id === where.id); event.delivered = data.delivered; event.status = data.status; return {}; },
    },
  };
  const hub = { publish: (code, payload) => { calls.published.push({ code, payload }); return options.delivered ?? 1; } };
  const load = makeLoader({
    '@nestjs/common': { Injectable: () => (target) => target, Logger: class { error() {} } },
    '@twogether/shared': shared,
    [serverModule('common/prisma/prisma.service')]: { PrismaService: class {} },
    [serverModule('messages/inbox.hub')]: { InboxHub: class {} },
  }, { setInterval: () => ({ unref() {} }), clearInterval: () => {} });
  const { HolidayGreetingService } = load(serverModule('messages/holiday-greeting.service'));
  return { service: new HolidayGreetingService(prisma, hub), calls, state };
}

test('服务端推送：按北京时间到点推送、同节日每天只推一次、开关与自定义节日', async () => {
  const base = { enabled: true, time: '09:00', greetings: {}, customFestivals: [] };
  const f = serviceFixture(base);
  // UTC 00:30 = 北京 08:30，未到点。
  await f.service.check(new Date('2026-12-25T00:30:00Z'));
  assert.equal(f.calls.events.length, 0);
  // UTC 01:00 = 北京 09:00，圣诞节推送两个用户各一条。
  await f.service.check(new Date('2026-12-25T01:00:00Z'));
  assert.equal(f.calls.events.length, 2);
  assert.deepEqual(f.calls.events.map((item) => item.recipientId).sort(), ['u1', 'u2']);
  assert.ok(f.calls.events.every((item) => item.type === 'message' && item.status === 'dispatched' && item.delivered === 1));
  assert.deepEqual(f.calls.published.map((item) => item.code).sort(), ['V2-AAA', 'V2-BBB']);
  assert.deepEqual(plain(f.state.holidayGreetingState), { date: '2026-12-25', keys: ['christmas'] });
  // 再次检查不重复推送。
  await f.service.check(new Date('2026-12-25T02:00:00Z'));
  assert.equal(f.calls.events.length, 2);
  // 次日北京 2027-01-01 09:00 推送元旦。
  await f.service.check(new Date('2027-01-01T01:00:00Z'));
  assert.equal(f.calls.events.length, 4);
  assert.deepEqual(plain(f.state.holidayGreetingState), { date: '2027-01-01', keys: ['new_year'] });

  const off = serviceFixture({ ...base, enabled: false });
  await off.service.check(new Date('2026-12-25T01:00:00Z'));
  assert.equal(off.calls.events.length, 0);

  const custom = serviceFixture({
    ...base,
    greetings: { christmas: ['管理端圣诞'] },
    customFestivals: [{ id: 'custom_x', name: '纪念日', date: '12-26', greetings: ['纪念日快乐'] }],
  });
  await custom.service.check(new Date('2026-12-25T01:00:00Z'));
  assert.ok(custom.calls.events.every((item) => item.text === '管理端圣诞'));
  await custom.service.check(new Date('2026-12-26T01:00:00Z'));
  assert.deepEqual(custom.calls.events.slice(2).map((item) => item.text), ['纪念日快乐', '纪念日快乐']);

  const offline = serviceFixture(base, { delivered: 0 });
  await offline.service.check(new Date('2026-12-25T01:00:00Z'));
  assert.ok(offline.calls.events.every((item) => item.status === 'offline' && item.delivered === 0));
});

test('服务端管理端配置校验：合法保存、非法拒绝、默认关闭', () => {
  const load = makeLoader({
    '@nestjs/common': {
      BadRequestException: class extends Error {},
      HttpException: class extends Error {},
      NotFoundException: class extends Error {},
    },
    '@twogether/shared': shared,
  });
  const { ContentState } = load(serverModule('admin/content-state'));
  const state = {
    characters: [], catalog: { revision: 'builtin', characters: [] }, releases: [],
    instructions: '', developer: { name: 'dev', email: '', wechatQr: '', qqQr: '' }, latest: null,
  };
  const content = new ContentState(state);
  assert.equal(content.holidayGreeting().enabled, false);
  assert.equal(content.holidayGreeting().time, '09:00');
  const saved = content.putHolidayGreeting({
    enabled: true, time: '08:30',
    greetings: { christmas: ['圣诞快乐', '  '] },
    customFestivals: [{ id: 'custom_1', name: '纪念日', date: '12-26', greetings: ['开心'] }],
  });
  assert.equal(saved.enabled, true);
  assert.equal(saved.time, '08:30');
  assert.deepEqual(saved.greetings, { christmas: ['圣诞快乐'] });
  assert.deepEqual(saved.customFestivals, [{ id: 'custom_1', name: '纪念日', date: '12-26', greetings: ['开心'] }]);
  assert.equal(content.holidayGreeting().time, '08:30');
  assert.throws(() => content.putHolidayGreeting({ enabled: 'yes', time: '09:00' }), /启用状态不正确/);
  assert.throws(() => content.putHolidayGreeting({ enabled: true, time: '9:00' }), /祝福时间/);
  assert.throws(() => content.putHolidayGreeting({ enabled: true, time: '09:00', greetings: ['x'] }), /祝福语格式/);
  assert.throws(() => content.putHolidayGreeting({ enabled: true, time: '09:00', customFestivals: [{ id: 'c', name: '纪念日', date: '13-40' }] }), /MM-DD/);
  assert.throws(() => content.putHolidayGreeting({ enabled: true, time: '09:00', customFestivals: [{ id: 'c', name: '', date: '12-26' }] }), /名称/);
});
