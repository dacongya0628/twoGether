const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { createRequire } = require("node:module");
const server = createRequire(path.resolve(__dirname, "../apps/server/package.json"));
server("reflect-metadata");
const { CharacterAccessService } = server("./dist/users/character-access.service");
const { ContentState } = server("./dist/admin/content-state");
const { ContentService } = server("./dist/admin/content.service");

/** Exercise real permission decisions with isolated rows; database locking is tested separately. */
function fixture() {
  const characters = ["public", "request", "invite"].map(accessMode => ({ id: accessMode, name: accessMode, gender: "female", stage: "published", enabled: true, restricted: accessMode !== "public", accessMode, sortOrder: 0, actions: [{ url: `/downloads/content/${"a".repeat(64)}.zip`, preview: `/downloads/content/${"a".repeat(64)}.png` }] }));
  const user = { id: "user", code: "123456789ABC", nickname: "Test", enabled: true, grants: [], applications: [] };
  let invitation, sequence = 0;
  const prisma = {
    $transaction: async work => work(prisma), $queryRaw: async () => [],
    desktopUser: { findUniqueOrThrow: async () => user },
    contentCharacter: {
      findUnique: async ({ where }) => characters.find(item => item.id === where.stage_id.id),
      findMany: async () => characters,
    },
    characterApplication: {
      findMany: async ({ where, take }) => user.applications.filter(item => item.userId === where.userId && where.status.in.includes(item.status) && !item.resultReadAt).slice(0, take),
      updateMany: async ({ where, data }) => {
        const matches = user.applications.filter(item => item.id === where.id && item.userId === where.userId && where.status.in.includes(item.status) && !item.resultReadAt && item.reviewedAt?.getTime() === where.reviewedAt.getTime());
        matches.forEach(item => Object.assign(item, data)); return { count: matches.length };
      },
      findUnique: async ({ where }) => user.applications.find(item => where.id ? item.id === where.id : item.characterId === where.userId_characterId.characterId),
      upsert: async ({ where, create, update }) => {
        let item = user.applications.find(item => item.characterId === where.userId_characterId.characterId);
        if (item) Object.assign(item, update, { updatedAt: new Date() });
        else { item = { ...create, id: String(++sequence), status: "pending", reviewNote: "", createdAt: new Date(), updatedAt: new Date() }; user.applications.push(item); }
        return { ...item };
      },
      update: async ({ where, data }) => Object.assign(user.applications.find(item => item.id === where.id), data),
      aggregate: async ({ where }) => { const pending = user.applications.filter(item => item.status === where.status); return { _count: pending.length, _max: { updatedAt: pending.at(-1)?.updatedAt ?? null } }; },
    },
    characterGrant: { upsert: async ({ create }) => { if (!user.grants.some(item => item.characterId === create.characterId)) user.grants.push(create); } },
    characterInvite: {
      findUnique: async ({ where }) => invitation?.codeHash === where.codeHash ? invitation : null,
      upsert: async ({ create }) => { invitation = create; },
      deleteMany: async () => { invitation = null; },
    },
  };
  const access = new CharacterAccessService(prisma, { optional: async req => req.authenticated === false ? null : user });
  const state = { characters, catalog: { revision: "fixture", characters } };
  const content = new ContentService({
    read: async work => work(state),
    hasResource: async (path, stage, ids) => characters.some(character => (stage === "draft" || !character.restricted || ids.includes(character.id)) && character.actions.some(action => action.url === path || action.preview === path)),
  });
  return { access, user, characters, content, prisma, invitation: () => invitation };
}

test("discovery separates requestable labels from protected archives and invite-only roles", async () => {
  const f = fixture();
  await assert.rejects(f.access.discover({ authenticated: false }), error => error.getStatus() === 401);
  const discovery = await f.access.discover({});
  assert.deepEqual(discovery.map(item => item.id), ["public", "request"]);
  assert.equal(discovery[1].canUse, false);
  for (const field of ["actions", "url", "preview", "secretHash"]) assert(!JSON.stringify(discovery).includes(`"${field}"`));
  assert.deepEqual((await f.content.visibleCatalog(f.user)).characters.map(item => item.id), ["public"]);
  f.characters[0].actions = [];
  await assert.rejects(f.content.resource(`${"a".repeat(64)}.zip`, f.user), error => error.getStatus() === 404);
  const before = (await f.content.visibleCatalog(f.user)).revision;
  const application = await f.access.apply({}, "request", { reason: "  我想使用这个角色  " });
  assert.equal(application.reason, "我想使用这个角色");
  assert.equal((await f.access.apply({}, "request", {})).id, application.id);
  assert.equal(f.user.applications.length, 1);
  assert.equal((await f.access.discover({}))[1].status, "pending");
  await assert.rejects(f.content.resource(`${"a".repeat(64)}.zip`, f.user));
  await f.access.review(application.id, { status: "approved", reviewNote: "欢迎" });
  assert.equal((await f.access.discover({}))[1].status, "available");
  assert.notEqual((await f.content.visibleCatalog(f.user)).revision, before);
  assert((await f.content.resource(`${"a".repeat(64)}.zip`, f.user)).endsWith(".zip"));
  await assert.rejects(f.access.review(application.id, { status: "rejected" }), error => error.getStatus() === 409);
  f.user.grants = [];
  assert.equal((await f.access.discover({}))[1].status, "revoked");
  await assert.rejects(f.content.resource(`${"a".repeat(64)}.zip`, f.user));
  await f.access.apply({}, "request", {});
  assert.equal((await f.access.discover({}))[1].status, "pending");
});

test("workbench summary includes only pending requests and changes after review", async () => {
  const f = fixture();
  assert.deepEqual(await f.access.applicationSummary(), { count: 0, updatedAt: null });
  const application = await f.access.apply({}, "request", {});
  assert.equal((await f.access.applicationSummary()).count, 1);
  await f.access.review(application.id, { status: "rejected" });
  assert.deepEqual(await f.access.applicationSummary(), { count: 0, updatedAt: null });
  f.user.applications.push(...Array.from({ length: 130 }, (_, index) => ({ id: `pending-${index}`, status: "pending", updatedAt: new Date() })));
  assert.equal((await f.access.applicationSummary()).count, 130);
});

test("private review results survive disconnection and acknowledge only the owned current decision", async () => {
  const f = fixture();
  const item = await f.access.apply({}, "request", {});
  await f.access.review(item.id, { status: "rejected", reviewNote: "暂不开放" });
  f.user.applications.push({ ...f.user.applications[0], id: "other", userId: "other-user" });
  await assert.rejects(f.access.results({ authenticated: false }), error => error.getStatus() === 401);
  const results = await f.access.results({});
  const decisionAt = f.user.applications[0].reviewedAt.toISOString();
  assert.equal(results.length, 1); assert.equal(results[0].reviewNote, "暂不开放");
  assert(!JSON.stringify(results).includes("actions"));
  await f.access.readResult({}, "other", decisionAt);
  await f.access.readResult({}, item.id, new Date(0).toISOString());
  assert.equal((await f.access.results({})).length, 1);
  await assert.rejects(f.access.readResult({}, item.id, "bad"), error => error.getStatus() === 400);
  await f.access.readResult({}, item.id, decisionAt);
  assert.equal((await f.access.results({})).length, 0);
  await f.access.apply({}, "request", {});
  assert.equal(f.user.applications[0].resultReadAt, null);
  assert.equal((await f.access.results({})).length, 0);
  await f.access.review(item.id, { status: "approved", reviewNote: "欢迎" });
  assert.equal((await f.access.results({}))[0].status, "approved");
});

test("application events follow successful commits and skip duplicate or failed writes", async () => {
  const f = fixture(), statuses = [];
  let committed = false;
  f.prisma.$transaction = async work => {
    committed = false;
    const result = await work(f.prisma);
    committed = true;
    return result;
  };
  const subscription = f.access.applicationUpdates.subscribe(() => {
    assert.equal(committed, true);
    statuses.push(f.user.applications[0].status);
  });
  try {
    const item = await f.access.apply({}, "request", {});
    await f.access.apply({}, "request", {});
    await f.access.review(item.id, { status: "rejected" });
    await assert.rejects(f.access.review(item.id, { status: "approved" }));
    assert.deepEqual(statuses, ["pending", "rejected"]);
    f.prisma.$transaction = async work => { await work(f.prisma); throw new Error("commit failed"); };
    await assert.rejects(f.access.apply({}, "request", {}), /commit failed/);
    assert.deepEqual(statuses, ["pending", "rejected"]);
  } finally { subscription.unsubscribe(); }
});

test("invites only open an application, rotate safely and never appear in discovery", async () => {
  const f = fixture();
  const first = await f.access.invitation("invite");
  assert.match(first.code, /^TG-[a-f0-9]{32}$/);
  assert.equal(f.invitation().codeHash, createHash("sha256").update(first.code.toLowerCase()).digest("hex"));
  assert(!JSON.stringify(f.invitation()).includes(first.code));
  assert.equal((await f.access.resolveInvite({}, first.code.toUpperCase())).name, "invite");
  assert(!(await f.access.discover({})).some(item => item.id === "invite"));
  await assert.rejects(f.access.apply({}, "invite", {}), error => error.getStatus() === 404);
  await assert.rejects(f.access.apply({}, "request", { reason: "a".repeat(501) }), error => error.getStatus() === 400);
  const item = await f.access.apply({}, "invite", { inviteCode: first.code, reason: "邀请申请" });
  assert.equal(f.user.grants.length, 0);
  assert.equal((await f.access.discover({})).at(-1).status, "pending");
  const second = await f.access.invitation("invite");
  assert.notEqual(first.code, second.code);
  await assert.rejects(f.access.resolveInvite({}, first.code), error => error.getStatus() === 404);
  await f.access.review(item.id, { status: "rejected", reviewNote: "暂不开放" });
  assert.equal((await f.access.discover({})).at(-1).reviewNote, "暂不开放");
  await assert.rejects(f.access.apply({}, "invite", { inviteCode: first.code }));
  await f.access.apply({}, "invite", { inviteCode: second.code });
  await f.access.invitation("invite", true);
  await assert.rejects(f.access.resolveInvite({}, second.code));
  assert.equal(f.user.applications[0].status, "pending");
  await f.access.review(item.id, { status: "approved" });
  assert.equal((await f.access.discover({})).at(-1).canUse, true);
});

test("disabled users, unpublished roles, malformed decisions and stale approvals are rejected", async () => {
  const f = fixture();
  f.user.enabled = false;
  await assert.rejects(f.access.apply({}, "request", {}), error => error.getStatus() === 403);
  await assert.rejects(f.access.resolveInvite({}, "bad"), error => error.getStatus() === 403);
  f.user.enabled = true;
  const item = await f.access.apply({}, "request", {});
  f.user.enabled = false;
  await assert.rejects(f.access.review(item.id, { status: "approved" }), error => error.getStatus() === 400);
  f.user.enabled = true; f.characters[1].enabled = false;
  await assert.rejects(f.access.review(item.id, { status: "approved" }), error => error.getStatus() === 400);
  assert.equal(f.user.grants.length, 0);
  await assert.rejects(f.access.apply({}, "missing", {}), error => error.getStatus() === 404);
  await assert.rejects(f.access.apply({}, "public", {}), error => error.getStatus() === 400);
  await assert.rejects(f.access.review(item.id, { status: "other" }), error => error.getStatus() === 400);
  await assert.rejects(f.access.review(item.id, { status: "approved", reviewNote: "x".repeat(501) }), error => error.getStatus() === 400);
  await f.access.review(item.id, { status: "rejected" });
  assert.equal(f.user.applications[0].status, "rejected");
});

test("legacy restricted edits stay invite-only; access mode controls the legacy restricted bit", () => {
  const state = { characters: [{ id: "legacy", name: "旧角色", gender: "male", enabled: true, restricted: true, actions: [] }], catalog: { revision: "initial", characters: [] } };
  const content = new ContentState(state);
  assert.equal(content.putCharacter("legacy", { name: "改名", gender: "male", enabled: true }).accessMode, "invite");
  assert.equal(content.putCharacter("legacy", { name: "改名", gender: "male", enabled: true, accessMode: "request" }).restricted, true);
  assert.equal(content.putCharacter("legacy", { name: "改名", gender: "male", enabled: true, accessMode: "public" }).restricted, false);
  assert.equal(content.putCharacter("legacy", { name: "改名", gender: "male", enabled: true, restricted: true }).accessMode, "invite");
  assert.throws(() => content.putCharacter("legacy", { name: "改名", gender: "male", enabled: true, accessMode: "invalid" }));
});
