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

test('new clients expose character actions while old clients keep their capabilities', () => {
  const hub = new InboxHub();
  hub.subscribe('ABCDEF', {}, 'male');
  assert.deepEqual(hub.status('ABCDEF').actionIds, ['idle']);
  const male = {};
  hub.subscribe('ABCDEF', male, 'male', ['idle', 'wave', 'heart']);
  assert.deepEqual(hub.status('ABCDEF').actionIds, ['idle', 'wave', 'heart']);
  hub.subscribe('FEMALE', {}, 'female', ['idle', 'wave', 'heart']);
  assert.deepEqual(hub.status('FEMALE').actionIds, ['idle', 'wave']);
  hub.subscribe('OLDGIR', {}, 'female', ['idle']);
  assert.deepEqual(hub.status('OLDGIR').actionIds, ['idle']);
  hub.unsubscribe('ABCDEF', male);
  assert.deepEqual(hub.status('ABCDEF').actionIds, ['idle']);
});

test('actions go only to capable clients; messages still reach every client', () => {
  const hub = new InboxHub();
  const events = { male: [], female: [], old: [], oldFemale: [] };
  for (const [name, character, actions] of [['female', 'female', ['idle', 'wave']], ['oldFemale', 'female', ['idle']], ['old', 'male', ['idle']], ['male', 'male', ['idle', 'wave', 'heart']]]) {
    hub.subscribe('ABCDEF', { write: text => events[name].push(text) }, character, actions);
  }
  const controller = new MessagesController(hub);
  assert.equal(controller.sendAction('ABCDEF', { actionId: 'wave' }).data.delivered, 2);
  assert.equal(events.male.length, 1);
  assert.equal(events.female.length, 1);
  assert.equal(events.oldFemale.length, 0);
  assert.equal(events.old.length, 0);
  assert.equal(controller.sendAction('ABCDEF', { actionId: 'heart' }).data.delivered, 1);
  assert.equal(events.female.length, 1);
  assert.equal(controller.send('ABCDEF', { text: 'hello' }).data.delivered, 4);
});

test('unsupported female action and offline actions fail with distinct errors', () => {
  const hub = new InboxHub();
  const controller = new MessagesController(hub);
  hub.subscribe('FEMALE', { write() {} }, 'female');
  assert.throws(() => controller.sendAction('FEMALE', { actionId: 'heart' }), error => error.getStatus() === 400);
  assert.throws(() => controller.sendAction('OFFLIN', { actionId: 'heart' }), error => error.getStatus() === 404);
  for (const actionId of ['idle', 'wave', 'heart']) assert.equal(validateSync(Object.assign(new SendInboxActionDto(), { actionId })).length, 0);
  assert.equal(validateSync(Object.assign(new SendInboxActionDto(), { actionId: 'dance' })).length, 0);
  assert(validateSync(Object.assign(new SendInboxActionDto(), { actionId: '../invalid' })).length > 0);
});
