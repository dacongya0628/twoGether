const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const desktop = path.resolve(__dirname, '../apps/desktop');
const ts = createRequire(path.join(desktop, 'package.json'))('typescript');

// Exercise the real TypeScript scheduler with a deterministic clock and isolated timers.
function fixture(start = '2026-11-16T09:00:00') {
  let now = new Date(start).getTime();
  let id = 0;
  const timers = new Map();
  const messages = [];
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  const window = {
    setInterval(fn, ms) { timers.set(++id, { fn, ms, next: now + ms, repeat: true }); return id; },
    setTimeout(fn, ms) { timers.set(++id, { fn, ms, next: now + ms, repeat: false }); return id; },
    clearInterval(key) { timers.delete(key); },
  };
  const modules = new Map();
  function load(name) {
    if (name === './notify') return { notifySystem: async () => {} };
    if (modules.has(name)) return modules.get(name);
    const source = fs.readFileSync(path.join(desktop, 'src/desktop', name + '.ts'), 'utf8');
    const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
    const exports = {};
    vm.runInNewContext(code, { exports, require: load, Date: Clock, window, structuredClone });
    modules.set(name, exports);
    return exports;
  }
  const reminders = load('./reminders');
  const { ReminderRunner } = load('./reminder-runner');
  return {
    ...reminders, messages, timers,
    runner: new ReminderRunner(text => messages.push(text)),
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, timer]) => timer.next <= end).sort((a, b) => a[1].next - b[1].next)[0];
        if (!due) break;
        const [key, timer] = due;
        now = timer.next;
        if (timer.repeat) timer.next += timer.ms;
        else timers.delete(key);
        timer.fn();
      }
      now = end;
    },
  };
}

test('old reminders migrate without restoring deleted presets or sharing weekday arrays', () => {
  const f = fixture();
  const result = f.normalizeReminders({ presets: [{ id: 'water', enabled: true, intervalMin: 45 }], customs: [{ id: 'c1', text: 'test', enabled: true, intervalMin: 10 }], scheduled: [{ id: 's1', text: 'once', at: '2026-11-16T10:00:00', enabled: true }] });
  assert.equal(result.presets.length, 1);
  assert.equal(result.presets[0].weekdays.length, 7);
  assert.equal(result.customs[0].weekdays.length, 7);
  assert.equal(result.scheduled[0].repeat, 'once');
  result.presets[0].weekdays.length = 0;
  assert.equal(result.customs[0].weekdays.length, 7);
  assert.equal(f.normalizeReminders().presets[0].weekdays.length, 7);
});

test('built-in and custom reminders obey their own weekdays and intervals', () => {
  const f = fixture();
  const settings = f.normalizeReminders({ notifySystem: false, presets: [{ id: 'water', text: 'water', enabled: true, intervalMin: 1, weekdays: [1] }, { id: 'rest', text: 'rest', enabled: true, intervalMin: 1, weekdays: [2] }], customs: [{ id: 'c1', text: 'custom', enabled: true, intervalMin: 2, weekdays: [1] }, { id: 'c2', text: 'paused', enabled: true, intervalMin: 1, weekdays: [] }] });
  f.runner.restart(settings);
  f.advance(120_000);
  assert.deepEqual(f.messages, ['water', 'water', 'custom']);
  f.runner.stop();
  assert.equal(f.timers.size, 0);
});

test('weekly reminders recur independently; one-time reminders fire once', () => {
  const f = fixture();
  f.runner.restart(f.normalizeReminders({ notifySystem: false, presets: [], scheduled: [
    { id: 's1', text: 'Monday', enabled: true, at: '2026-11-16T09:01:00', repeat: 'weekly', weekdays: [1] },
    { id: 's2', text: 'Tuesday', enabled: true, at: '2026-11-16T09:02:00', repeat: 'weekly', weekdays: [2] },
    { id: 's3', text: 'once', enabled: true, at: '2026-11-16T09:03:00', repeat: 'once' },
  ] }));
  f.advance(7 * 86_400_000 + 60_000);
  assert.deepEqual(f.messages, ['Monday', 'once', 'Tuesday', 'Monday']);
  f.runner.stop();
  assert.equal(f.timers.size, 0);
});

test('next occurrence respects start dates, paused days, week boundaries and expired one-time dates', () => {
  const f = fixture();
  const item = { enabled: true, at: '2026-12-07T10:00:00', repeat: 'weekly', weekdays: [1] };
  assert.equal(f.nextScheduledAt(item, new Date('2026-11-16T09:00:00').getTime()), new Date(item.at).getTime());
  assert.equal(f.nextScheduledAt({ ...item, weekdays: [] }), null);
  assert.equal(f.nextScheduledAt({ ...item, enabled: false }), null);
  assert.equal(f.nextScheduledAt({ ...item, at: '2026-11-09T09:00:00', repeat: 'once' }), null);
  assert.equal(f.nextScheduledAt({ ...item, at: '2026-11-16T09:00:00' }), new Date('2026-11-23T09:00:00').getTime());
});

test('weekly clock time stays local across daylight-saving transitions', () => {
  const previous = process.env.TZ;
  process.env.TZ = 'America/New_York';
  try {
    const f = fixture('2026-03-07T12:00:00');
    const next = f.nextScheduledAt({ enabled: true, at: '2026-03-01T09:30:00', repeat: 'weekly', weekdays: [0] });
    assert.equal(next, new Date('2026-03-08T09:30:00').getTime());
    assert.equal(new Date(next).getHours(), 9);
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});
