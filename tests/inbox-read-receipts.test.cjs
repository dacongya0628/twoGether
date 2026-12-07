const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');
const path = require('node:path');
const server = createRequire(path.resolve(__dirname, '../apps/server/package.json'));
server('reflect-metadata');
const { InboxHub } = server('./dist/messages/inbox.hub');
const { MessagesController } = server('./dist/messages/messages.controller');
const { DesktopUsersService } = server('./dist/users/desktop-users.service');
const { database, databaseTest } = require('./helpers/database.cjs');

/** Capture SSE frames and support the same close event as an Express response. */
function response() {
  const frames = [];
  return Object.assign(new EventEmitter(), {
    frames, setHeader() {}, flushHeaders() {},
    write(frame) { if (frame.startsWith('data: ')) frames.push(JSON.parse(frame.slice(6))); },
    end(frame) { if (frame) this.write(frame); this.destroyed = true; this.emit('close'); },
    destroy() { this.end(); },
  });
}

/** Match Nest exceptions without depending on their display text. */
const http = status => error => error.getStatus() === status;

test('authenticated inbox ownership, explicit read, and per-message receipt isolation', databaseTest, async () => {
  const db = await database();
  try {
    const { prisma } = db;
    const hub = new InboxHub();
    const users = new DesktopUsersService(prisma);
    const controller = new MessagesController(hub, prisma, users);
    const owner = { headers: { authorization: `Bearer tg_${'a'.repeat(64)}` } };
    const other = { headers: { authorization: `Bearer tg_${'b'.repeat(64)}` } };
    const disabled = { headers: { authorization: `Bearer tg_${'c'.repeat(64)}` } };
    const unknown = { headers: { authorization: `Bearer tg_${'d'.repeat(64)}` } };
    const anonymous = { headers: {} };
    await Promise.all([owner, other, disabled].map(req => users.session(req)));
    await prisma.desktopUser.update({ where: { id: (await users.optional(disabled)).id }, data: { enabled: false } });
    const ownerId = (await users.optional(owner)).id;
    const otherId = (await users.optional(other)).id;
    owner.body = { ownerId: otherId };
    other.body = { ownerId, recipientId: ownerId };

    for (const req of [anonymous, unknown, disabled]) await assert.rejects(controller.issueCode(req), http(401));
    const issued = await Promise.all(Array.from({ length: 8 }, () => controller.issueCode(owner)));
    const code = issued[0].data.code;
    assert(issued.every(item => item.data.code === code));
    assert.match(code, /^V2-[A-F0-9]{32}$/);
    assert.equal((await controller.issueCode(owner)).data.code, code);
    assert.equal((await prisma.inboxCode.findUniqueOrThrow({ where: { code } })).ownerId, ownerId);
    await assert.rejects(controller.stream(code, 'male', 'idle', other, response()), http(404));
    for (const req of [anonymous, unknown, disabled]) await assert.rejects(controller.stream(code, 'male', 'idle', req, response()), http(401));
    const unissued = `V2-${'0'.repeat(32)}`;
    await assert.rejects(controller.stream(unissued, 'male', 'idle', owner, response()), http(404));
    assert.equal((await controller.status(code)).data.online, false);

    const live = response();
    await controller.stream(code, 'male', 'idle', owner, live);
    const first = (await controller.send(code, { text: 'first' })).data;
    const second = (await controller.send(code, { text: 'second' })).data;
    assert.equal(first.delivered, 1);
    assert.notEqual(first.receipt, second.receipt);
    const [{ id }, { id: secondId }] = live.frames;
    assert.deepEqual(live.frames, [{ type: 'message', text: 'first', id }, { type: 'message', text: 'second', id: secondId }]);
    const persisted = () => prisma.inboxEvent.findUniqueOrThrow({ where: { id } });
    assert.equal((await persisted()).receiptHash, createHash('sha256').update(first.receipt).digest('hex'));
    assert.equal((await persisted()).readAt, null);
    await assert.rejects(controller.markRead(id, other), http(404));
    for (const req of [anonymous, unknown, disabled]) await assert.rejects(controller.markRead(id, req), http(401));
    assert.equal((await persisted()).readAt, null);
    assert.deepEqual(await controller.receiptStatus(first.receipt), { data: { status: 'unread' } });
    const watcher = response(), unrelated = response();
    await controller.receiptStream(first.receipt, watcher);
    await controller.receiptStream(second.receipt, unrelated);
    assert.deepEqual(watcher.frames, [{ status: 'unread' }]);
    for (const invalid of [id, code, undefined, '0'.repeat(64)]) {
      await assert.rejects(controller.receiptStatus(invalid), http(404));
    }
    await Promise.all(Array.from({ length: 5 }, () => controller.markRead(id, owner)));
    const initialRead = (await persisted()).readAt;
    assert(initialRead instanceof Date);
    await controller.markRead(id, owner);
    assert.deepEqual((await persisted()).readAt, initialRead);
    assert.deepEqual(await controller.receiptStatus(first.receipt), { data: { status: 'read' } });
    assert.deepEqual(await controller.receiptStatus(second.receipt), { data: { status: 'unread' } });
    assert.deepEqual(watcher.frames, [{ status: 'unread' }, { status: 'read' }]);
    assert.equal(watcher.destroyed, true);
    assert.deepEqual(unrelated.frames, [{ status: 'unread' }]);
    unrelated.emit('close');
    live.emit('close');
    assert.equal((await controller.status(code)).data.online, false);

    const legacy = response();
    await controller.stream('OLD123', 'male', 'idle', anonymous, legacy);
    assert.deepEqual((await controller.send('OLD123', { text: 'old' })).data, { ok: true, delivered: 1 });
    assert.deepEqual(legacy.frames, [{ type: 'message', text: 'old' }]);
    const old = await prisma.inboxEvent.findFirstOrThrow({ where: { code: 'OLD123' } });
    assert.deepEqual([old.recipientId, old.receiptHash, old.readAt], [null, null, null]);
    await assert.rejects(controller.markRead(old.id, owner), http(404));
    legacy.emit('close');
  } finally { await db.close(); }
});

test('receipt SSE isolates messages, closes watchers and rechecks reads during subscription', async () => {
  const hash = createHash('sha256').update('a'.repeat(64)).digest('hex');
  const hub = new InboxHub();
  let reads = 0;
  let readAt = null;
  const controller = new MessagesController(hub, {
    inboxEvent: { findUnique: async () => { reads++; return { receiptHash: hash, readAt }; } },
  });
  const live = response(), other = response();
  const stopOther = hub.subscribeReceipt('unrelated', other);
  await controller.receiptStream('a'.repeat(64), live);
  assert.equal(reads, 2);
  assert.deepEqual(live.frames, [{ status: 'unread' }]);
  hub.publishReceipt(hash);
  assert.deepEqual(live.frames, [{ status: 'unread' }, { status: 'read' }]);
  assert.deepEqual(other.frames, []);
  stopOther();
  assert.equal(other.listenerCount('close'), 0);
  readAt = new Date();
  const reconnect = response();
  await controller.receiptStream('a'.repeat(64), reconnect);
  assert.deepEqual(reconnect.frames, [{ status: 'read' }]);
  assert.equal(reconnect.destroyed, true);
  assert.equal(reads, 4);
  const disconnected = response();
  hub.subscribeReceipt(hash, disconnected);
  disconnected.emit('close');
  hub.publishReceipt(hash);
  assert.deepEqual(disconnected.frames, []);
  await assert.rejects(controller.receiptStream('invalid', response()), http(404));
});
