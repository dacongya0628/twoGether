import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from "@nestjs/common";
import { createHash, randomBytes } from "node:crypto";
import { Subject } from "rxjs";
import type { Request } from "express";
import { PrismaService } from "../common/prisma/prisma.service";
import { DesktopUsersService } from "./desktop-users.service";

@Injectable()
export class CharacterAccessService {
  readonly applicationUpdates = new Subject<void>();
  constructor(private readonly prisma: PrismaService, private readonly users: DesktopUsersService) {}

  /** Authenticate the installation without accepting its public user code as a credential. */
  private async viewer(req: Request) {
    const user = await this.users.optional(req);
    if (!user) throw new UnauthorizedException("请先连接用户身份");
    return user;
  }

  /** Bound free-form application and review copy before storing it. */
  private note(value: unknown): string {
    if (typeof value !== "string" || value.trim().length > 500 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)) throw new BadRequestException("说明最多500个字符，不能包含控制字符");
    return value.trim();
  }

  /** Require a high-entropy invite while retaining only its hash in the database. */
  private inviteHash(value: unknown): string {
    if (typeof value !== "string" || !/^TG-[a-f0-9]{32}$/i.test(value.trim())) throw new NotFoundException("邀请码无效或已失效");
    return createHash("sha256").update(value.trim().toLowerCase()).digest("hex");
  }

  /** Return discoverable labels and application states, never animation or preview URLs. */
  async discover(req: Request) {
    const viewer = await this.viewer(req);
    return this.prisma.$transaction(async (tx) => {
      const user = await tx.desktopUser.findUniqueOrThrow({ where: { id: viewer.id }, include: { grants: true, applications: true } });
      const characters = await tx.contentCharacter.findMany({ where: { stage: "published", enabled: true }, orderBy: [{ sortOrder: "asc" }, { id: "asc" }] });
      return characters.filter((character) => character.accessMode !== "invite" || user.grants.some((grant) => grant.characterId === character.id) || user.applications.some((item) => item.characterId === character.id)).map((character) => {
        const application = user.applications.find((item) => item.characterId === character.id);
        const canUse = character.accessMode === "public" || (user.enabled && user.grants.some((grant) => grant.characterId === character.id));
        return { id: character.id, name: character.name, gender: character.gender, accessMode: character.accessMode, canUse,
          status: canUse ? "available" : !user.enabled ? "disabled" : application?.status === "approved" ? "revoked" : application?.status ?? "none",
          reason: application?.reason ?? "", reviewNote: application?.reviewNote ?? "", updatedAt: application?.updatedAt ?? null };
      });
    });
  }

  /** Resolve a hidden character only for someone holding its current invitation. */
  async resolveInvite(req: Request, value: unknown) {
    const user = await this.viewer(req);
    if (!user.enabled) throw new ForbiddenException("受限资源已停用");
    const invite = await this.prisma.characterInvite.findUnique({ where: { codeHash: this.inviteHash(value) } });
    const character = invite && await this.prisma.contentCharacter.findUnique({ where: { stage_id: { stage: "published", id: invite.characterId } } });
    if (!character?.enabled || character.accessMode !== "invite") throw new NotFoundException("邀请码无效或已失效");
    return { id: character.id, name: character.name, gender: character.gender };
  }

  /** Serialize applications with content publication and grant changes to prevent policy races. */
  async apply(req: Request, characterId: string, body: Record<string, unknown>) {
    const viewer = await this.viewer(req), reason = this.note(body.reason ?? "");
    let changed = false;
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM SiteSettings WHERE id = 1 FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM DesktopUser WHERE id = ${viewer.id} FOR UPDATE`;
      const user = await tx.desktopUser.findUniqueOrThrow({ where: { id: viewer.id }, include: { grants: true } });
      if (!user.enabled) throw new ForbiddenException("受限资源已停用，无法提交申请");
      const character = await tx.contentCharacter.findUnique({ where: { stage_id: { stage: "published", id: characterId } } });
      if (!character?.enabled) throw new NotFoundException("角色不存在或已下架");
      if (character.accessMode === "invite") {
        const invite = await tx.characterInvite.findUnique({ where: { codeHash: this.inviteHash(body.inviteCode) } });
        if (invite?.characterId !== characterId) throw new NotFoundException("邀请码无效或已失效");
      }
      if (character.accessMode === "public" || user.grants.some((grant) => grant.characterId === characterId)) throw new BadRequestException("该角色已可使用，无需申请");
      const where = { userId_characterId: { userId: user.id, characterId } };
      const previous = await tx.characterApplication.findUnique({ where });
      if (previous?.status === "pending") return previous;
      changed = true;
      return tx.characterApplication.upsert({ where,
        create: { userId: user.id, characterId, reason },
        update: { reason, status: "pending", reviewNote: "", reviewedAt: null, resultReadAt: null },
      });
    }, { isolationLevel: "ReadCommitted" });
    if (changed) this.applicationUpdates.next();
    return result;
  }

  /** Count pending applications without loading user profiles or the full queue. */
  async applicationSummary() {
    const result = await this.prisma.characterApplication.aggregate({ where: { status: "pending" }, _count: true, _max: { updatedAt: true } });
    return { count: result._count, updatedAt: result._max.updatedAt };
  }

  /** Return only the current installation's unread decisions, including offline reviews. */
  async results(req: Request) {
    const user = await this.viewer(req);
    const items = await this.prisma.characterApplication.findMany({ where: { userId: user.id, status: { in: ["approved", "rejected"] }, resultReadAt: null }, orderBy: [{ reviewedAt: "asc" }, { id: "asc" }], take: 100,
      select: { id: true, characterId: true, status: true, reviewNote: true, reviewedAt: true } });
    const characters = await this.prisma.contentCharacter.findMany({ where: { stage: "published", id: { in: items.map(item => item.characterId) } }, select: { id: true, name: true } });
    return items.map(item => ({ ...item, characterName: characters.find(character => character.id === item.characterId)?.name ?? "已下架角色" }));
  }

  /** Acknowledge only the displayed decision, never a later review or another user's request. */
  async readResult(req: Request, id: string, reviewedAt: unknown) {
    const user = await this.viewer(req);
    if (typeof reviewedAt !== "string" || !Number.isFinite(Date.parse(reviewedAt))) throw new BadRequestException("审核时间不正确");
    await this.prisma.characterApplication.updateMany({ where: { id, userId: user.id, reviewedAt: new Date(reviewedAt), status: { in: ["approved", "rejected"] }, resultReadAt: null }, data: { resultReadAt: new Date() } });
    return { ok: true };
  }

  /** Load a bounded review queue, with exact user codes supported by the existing search. */
  async applications(status = "pending", search = "") {
    if (!["pending", "approved", "rejected", "all"].includes(status)) throw new BadRequestException("申请状态不正确");
    const query = search.trim().slice(0, 80);
    const items = await this.prisma.characterApplication.findMany({
      where: { ...(status === "all" ? {} : { status }), ...(query ? { user: { OR: [{ code: { contains: query } }, { nickname: { contains: query } }] } } : {}) },
      orderBy: [{ updatedAt: status === "pending" ? "asc" : "desc" }, { id: "asc" }], take: 100,
      select: { id: true, characterId: true, reason: true, status: true, reviewNote: true, createdAt: true, updatedAt: true, reviewedAt: true,
        user: { select: { id: true, code: true, nickname: true, enabled: true } } },
    });
    const characters = await this.prisma.contentCharacter.findMany({ where: { id: { in: items.map((item) => item.characterId) } }, select: { id: true, name: true, stage: true } });
    return items.map((item) => ({ ...item, characterName: characters.find((character) => character.id === item.characterId && character.stage === "published")?.name ?? characters.find((character) => character.id === item.characterId)?.name ?? "已删除角色" }));
  }

  /** Approve and grant in one transaction; duplicate or stale reviews cannot change the decision. */
  async review(id: string, body: Record<string, unknown>) {
    if (!["approved", "rejected"].includes(String(body.status))) throw new BadRequestException("请选择通过或拒绝");
    const reviewNote = this.note(body.reviewNote ?? "");
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM SiteSettings WHERE id = 1 FOR UPDATE`;
      const item = await tx.characterApplication.findUnique({ where: { id } });
      if (!item) throw new NotFoundException("申请不存在");
      await tx.$queryRaw`SELECT id FROM DesktopUser WHERE id = ${item.userId} FOR UPDATE`;
      if (item.status !== "pending") throw new ConflictException("申请已被处理，请刷新列表");
      if (body.status === "approved") {
        const character = await tx.contentCharacter.findUnique({ where: { stage_id: { stage: "published", id: item.characterId } } });
        const user = await tx.desktopUser.findUniqueOrThrow({ where: { id: item.userId } });
        if (!character?.enabled) throw new BadRequestException("角色已下架，无法授权");
        if (!user.enabled) throw new BadRequestException("用户已停用，请先恢复用户权限");
        await tx.characterGrant.upsert({ where: { userId_characterId: { userId: item.userId, characterId: item.characterId } }, create: { userId: item.userId, characterId: item.characterId }, update: {} });
      }
      await tx.characterApplication.update({ where: { id }, data: { status: body.status as string, reviewNote, reviewedAt: new Date(), resultReadAt: null } });
      return { ok: true };
    }, { isolationLevel: "ReadCommitted" });
    this.applicationUpdates.next();
    return result;
  }

  /** Rotate or revoke an invitation without granting access or publishing a draft. */
  async invitation(characterId: string, revoke = false) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM SiteSettings WHERE id = 1 FOR UPDATE`;
      const character = await tx.contentCharacter.findUnique({ where: { stage_id: { stage: "draft", id: characterId } } });
      if (!character || character.accessMode !== "invite") throw new BadRequestException("请先将角色保存为仅邀请");
      if (revoke) {
        await tx.characterInvite.deleteMany({ where: { characterId } });
        return { code: "" };
      }
      const code = `TG-${randomBytes(16).toString("hex")}`;
      const codeHash = this.inviteHash(code);
      await tx.characterInvite.upsert({ where: { characterId }, create: { characterId, codeHash }, update: { codeHash } });
      return { code };
    }, { isolationLevel: "ReadCommitted" });
  }
}
