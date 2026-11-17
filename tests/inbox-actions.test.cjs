const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createRequire } = require('node:module');
const server = createRequire(path.resolve(__dirname, '../apps/server/package.json'));
server('reflect-metadata');
const { InboxHub } = server('./dist/messages/inbox.hub');
const { MessagesController } = server('./dist/messages/messages.controller');
const { SendInboxActionDto } = server('./dist/messages/dto/send-inbox-action.dto');
const { validateSync } = server('class-validator');
const { database, databaseTest } = require('./helpers/database.cjs');

test('personal characters receive text mail without advertising private identifiers or actions', async () => {
  const fs = require('node:fs'), vm = require('node:vm');
  const desktop = createRequire(path.resolve(__dirname, '../apps/desktop/package.json'));
  const ts = desktop('typescript'), exports = {};
  let stream, target;
  const source = fs.readFileSync(path.resolve(__dirname, '../apps/desktop/src/desktop/inbox.ts'), 'utf8');
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, {
    exports, URLSearchParams, AbortController,
    require: name => name === '../api/client' ? { apiBaseUrl: () => 'https://example.test/api/v1' }
      : name === '../character/animations' ? { getActions: () => [{ actionId: 'private-wave' }] }
      : name === './user' ? { desktopHeaders: async () => ({}) }
      : { fetchEventSource: async (url, options) => { target = url; stream = options; } },
  });
  const messages = [], actions = [];
  const close = exports.subscribeInbox('ABCDEF', { onMessage: text => messages.push(text), onAction: id => actions.push(id) }, 'local_private');
  await new Promise(resolve => setImmediate(resolve));
  assert(!target.includes('local_private')); assert(!target.includes('private-wave'));
  stream.onmessage({ data: JSON.stringify({ text: 'hello' }) });
  stream.onmessage({ data: JSON.stringify({ actionId: 'private-wave' }) });
  assert.deepEqual(messages, ['hello']); assert.deepEqual(actions, []);
  close(); assert.equal(stream.signal.aborted, true);
});

test('new clients expose character actions while old clients keep their capabilities', async () => {
  const hub = new InboxHub();
  await hub.subscribe('ABCDEF', {}, 'male');
  assert.deepEqual((await hub.status('ABCDEF')).actionIds, ['idle']);
  const male = {};
  await hub.subscribe('ABCDEF', male, 'male', ['idle', 'wave', 'heart']);
  assert.deepEqual((await hub.status('ABCDEF')).actionIds, ['idle', 'wave', 'heart']);
  await hub.subscribe('FEMALE', {}, 'female', ['idle', 'wave', 'heart']);
  assert.deepEqual((await hub.status('FEMALE')).actionIds, ['idle', 'wave']);
  await hub.subscribe('OLDGIR', {}, 'female', ['idle']);
  assert.deepEqual((await hub.status('OLDGIR')).actionIds, ['idle']);
  hub.unsubscribe('ABCDEF', male);
  assert.deepEqual((await hub.status('ABCDEF')).actionIds, ['idle']);
});

test('actions go only to capable clients; messages still reach every client', databaseTest, async () => {
  const db = await database();
  try {
  const hub = new InboxHub();
  const events = { male: [], female: [], old: [], oldFemale: [] };
  for (const [name, character, actions] of [['female', 'female', ['idle', 'wave']], ['oldFemale', 'female', ['idle']], ['old', 'male', ['idle']], ['male', 'male', ['idle', 'wave', 'heart']]]) {
    await hub.subscribe('ABCDEF', { write: text => events[name].push(text) }, character, actions);
  }
  const controller = new MessagesController(hub, db.prisma);
  assert.equal((await controller.sendAction('ABCDEF', { actionId: 'wave' })).data.delivered, 2);
  assert.equal(events.male.length, 1);
  assert.equal(events.female.length, 1);
  assert.equal(events.oldFemale.length, 0);
  assert.equal(events.old.length, 0);
  assert.equal((await controller.sendAction('ABCDEF', { actionId: 'heart' })).data.delivered, 1);
  assert.equal(events.female.length, 1);
  assert.equal((await controller.send('ABCDEF', { text: 'hello' })).data.delivered, 4);
  const saved = await db.prisma.inboxEvent.findMany({ orderBy: { createdAt: 'asc' } });
  assert.equal(saved.length, 3);
  assert.deepEqual(saved.map(item => item.delivered), [2, 1, 4]);
  assert(saved.every(item => item.status === 'dispatched'));
  assert.equal(saved[2].text, 'hello');
  } finally { await db.close(); }
});

test('unsupported female action and offline actions fail with distinct errors', databaseTest, async () => {
  const db = await database();
  try {
  const hub = new InboxHub();
  const controller = new MessagesController(hub, db.prisma);
  await hub.subscribe('FEMALE', { write() {} }, 'female');
  await assert.rejects(controller.sendAction('FEMALE', { actionId: 'heart' }), error => error.getStatus() === 400);
  await assert.rejects(controller.sendAction('OFFLIN', { actionId: 'heart' }), error => error.getStatus() === 404);
  const offline = await db.prisma.inboxEvent.findFirstOrThrow({ where: { code: 'OFFLIN' } });
  assert.equal(offline.status, 'offline');
  assert.equal(offline.delivered, 0);
  for (const actionId of ['idle', 'wave', 'heart']) assert.equal(validateSync(Object.assign(new SendInboxActionDto(), { actionId })).length, 0);
  assert.equal(validateSync(Object.assign(new SendInboxActionDto(), { actionId: 'dance' })).length, 0);
  assert(validateSync(Object.assign(new SendInboxActionDto(), { actionId: '../invalid' })).length > 0);
  } finally { await db.close(); }
});
