import { BadRequestException, Injectable, NotFoundException, UnauthorizedException } from "@nestjs/common";
import { createHash, randomBytes } from "node:crypto";
import type { Request } from "express";
import { PrismaService } from "../common/prisma/prisma.service";
import { Prisma } from "@prisma/client";

@Injectable()
export class DesktopUsersService {
  constructor(private readonly prisma: PrismaService) {}

  /** Keep the public user code separate from the unguessable per-install credential. */
  private hash(req: Request): string | undefined {
    const token = req.headers.authorization?.match(/^Bearer (tg_[a-f0-9]{64})$/)?.[1];
    return token ? createHash("sha256").update(token).digest("hex") : undefined;
  }

  /** Resolve a registered device without treating its visible user code as a password. */
  async optional(req: Request) {
    const hash = this.hash(req);
    if (!hash) return null;
    return this.prisma.desktopUser.findUnique({ where: { secretHash: hash }, include: { grants: true } });
  }

  /** Register idempotently so retries and two desktop windows retain one identity. */
  async session(req: Request) {
    const secretHash = this.hash(req);
    if (!secretHash) throw new UnauthorizedException("自动身份凭据无效");
    for (let attempt = 0; attempt < 3; attempt++) {
      const code = randomBytes(6).toString("hex").toUpperCase();
      try {
        const user = await this.prisma.desktopUser.upsert({
          where: { secretHash },
          create: { secretHash, code, nickname: `伙伴${code.slice(-6)}` },
          update: { lastSeenAt: new Date() },
        });
        return { code: user.code, nickname: user.nickname, enabled: user.enabled };
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002" || attempt === 2) throw error;
      }
    }
    throw new BadRequestException("自动身份登记失败，请重试");
  }

  /** Validate a display nickname before saving it for the current device. */
  async nickname(req: Request, value: unknown) {
    const user = await this.optional(req);
    if (!user) throw new UnauthorizedException("请先自动连接用户身份");
    if (typeof value !== "string" || !value.trim() || value.trim().length > 20 || /[\x00-\x1f\x7f]/.test(value)) throw new BadRequestException("昵称须为1至20个字符，不能包含控制字符");
    const updated = await this.prisma.desktopUser.update({ where: { id: user.id }, data: { nickname: value.trim() } });
    return { code: updated.code, nickname: updated.nickname, enabled: updated.enabled };
  }

  /** Persist desktop-reported usage / version / OS and refresh lastSeenAt for online status. */
  async presence(req: Request, body: Record<string, unknown>) {
    const user = await this.optional(req);
    if (!user) throw new UnauthorizedException("请先自动连接用户身份");
    if (!user.enabled) throw new UnauthorizedException("用户已停用");
    const totalCompanionMs = Number(body.totalCompanionMs);
    const usageDays = Number(body.usageDays);
    const includesUsage = "totalCompanionMs" in body || "usageDays" in body;
    if (includesUsage && (!Number.isFinite(totalCompanionMs) || totalCompanionMs < 0 || totalCompanionMs > Number.MAX_SAFE_INTEGER)) {
      throw new BadRequestException("累计陪伴时长不正确");
    }
    if (includesUsage && (!Number.isInteger(usageDays) || usageDays < 0 || usageDays > 100_000)) {
      throw new BadRequestException("累计使用天数不正确");
    }
    const appVersion = typeof body.appVersion === "string" ? body.appVersion.trim().slice(0, 32) : "";
    const platformRaw = typeof body.platform === "string" ? body.platform.trim().toLowerCase() : "";
    const platform = platformRaw === "windows" || platformRaw === "macos" ? platformRaw : platformRaw ? "unknown" : "";
    await this.prisma.desktopUser.update({
      where: { id: user.id },
      data: {
        lastSeenAt: new Date(),
        ...(includesUsage ? { totalCompanionMs: BigInt(Math.floor(totalCompanionMs)), usageDays } : {}),
        ...(appVersion ? { appVersion } : {}),
        ...(platform ? { platform } : {}),
      },
    });
    return { ok: true };
  }

  /** Return bounded administrator search results without credential hashes. */
  async list(search = "") {
    const query = search.trim().slice(0, 80);
    const onlineAfter = new Date(Date.now() - 2 * 60 * 1000);
    const rows = await this.prisma.desktopUser.findMany({
      where: query ? { OR: [{ code: { contains: query } }, { nickname: { contains: query } }] } : {},
      orderBy: [{ lastSeenAt: "desc" }, { id: "asc" }], take: 100,
      select: {
        id: true, code: true, nickname: true, enabled: true, createdAt: true, lastSeenAt: true,
        totalCompanionMs: true, usageDays: true, appVersion: true, platform: true, adminNote: true,
        grants: { select: { characterId: true } },
      },
    });
    return rows.map((user) => ({
      ...user,
      totalCompanionMs: Number(user.totalCompanionMs),
      online: user.lastSeenAt >= onlineAfter,
    }));
  }

  /** Validate the single administrator note; empty string clears it. */
  private adminNote(value: unknown) {
    if (typeof value !== "string" || value.length > 500 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)) {
      throw new BadRequestException("备注须为不超过500个字符的文本");
    }
    return value.trim().slice(0, 500);
  }

  /** Replace one user's explicit grants atomically, checking every referenced character. */
  async update(userId: string, body: Record<string, unknown>) {
    if (typeof body.enabled !== "boolean" || !Array.isArray(body.characterIds) || body.characterIds.length > 40 || body.characterIds.some((id) => typeof id !== "string" || !/^[a-z][a-z0-9_-]{0,39}$/.test(id))) throw new BadRequestException("用户状态或角色授权不正确");
    const ids = [...new Set(body.characterIds as string[])];
    const adminNote = "adminNote" in body ? this.adminNote(body.adminNote) : undefined;
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM SiteSettings WHERE id = 1 FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM DesktopUser WHERE id = ${userId} FOR UPDATE`;
      if (!await tx.desktopUser.findUnique({ where: { id: userId } })) throw new NotFoundException("用户不存在");
      const characters = await tx.contentCharacter.findMany({ where: { id: { in: ids } }, select: { id: true } });
      if (ids.some((id) => !characters.some((item) => item.id === id))) throw new BadRequestException("授权中包含不存在的角色");
      await tx.desktopUser.update({ where: { id: userId }, data: { enabled: body.enabled as boolean, ...(adminNote === undefined ? {} : { adminNote }) } });
      await tx.characterGrant.deleteMany({ where: { userId } });
      if (ids.length) await tx.characterGrant.createMany({ data: ids.map((characterId) => ({ userId, characterId })) });
      return { ok: true };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  /** Clear only the administrator note, preserving account state and grants. */
  async clearAdminNote(userId: string) {
    const result = await this.prisma.desktopUser.updateMany({ where: { id: userId }, data: { adminNote: "" } });
    if (!result.count) throw new NotFoundException("用户不存在");
    return { ok: true };
  }

  /** Permanently remove one desktop identity; grants and applications cascade. */
  async remove(userId: string) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM SiteSettings WHERE id = 1 FOR UPDATE`;
      const user = await tx.desktopUser.findUnique({ where: { id: userId }, select: { id: true } });
      if (!user) throw new NotFoundException("用户不存在");
      await tx.desktopUser.delete({ where: { id: userId } });
      return { ok: true };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }
}
