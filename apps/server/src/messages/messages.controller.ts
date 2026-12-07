import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  GoneException,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { createHash, randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { Request, Response } from "express";
import { InboxHub } from "./inbox.hub";
import { SendInboxActionDto } from "./dto/send-inbox-action.dto";
import { SendInboxMessageDto } from "./dto/send-inbox-message.dto";
import { PrismaService } from "../common/prisma/prisma.service";
import { DesktopUsersService } from "../users/desktop-users.service";
import { InboxImagesService, MAX_INBOX_IMAGE_BYTES } from "./inbox-images.service";

const CODE_RE = /^[A-Za-z0-9]{6}$/;
const OWNED_CODE_RE = /^V2-[A-F0-9]{32}$/;
const RECEIPT_RE = /^[a-f0-9]{64}$/;

/** Hash a single-message receipt before persistence or lookup. */
function hashReceipt(receipt: string) {
  return createHash("sha256").update(receipt).digest("hex");
}

@Controller("inbox")
export class MessagesController {
  constructor(private readonly hub: InboxHub, private readonly prisma: PrismaService, private readonly users?: DesktopUsersService, private readonly images?: InboxImagesService) {}

  /** Return the stable share code for the authenticated desktop account. */
  @Post("codes")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  async issueCode(@Req() req: Request) {
    const user = await this.requireUser(req);
    const code = `V2-${randomBytes(16).toString("hex").toUpperCase()}`;
    const row = await this.prisma.inboxCode.upsert({
      where: { ownerId: user.id }, create: { ownerId: user.id, code }, update: {}, select: { code: true },
    }).catch(async (error: unknown) => {
      // Both desktop windows can request the first code concurrently.
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") throw error;
      const existing = await this.prisma.inboxCode.findUnique({ where: { ownerId: user.id }, select: { code: true } });
      if (!existing) throw error;
      return existing;
    });
    return { data: row };
  }

  /** Atomically record the owner's first open, allowing harmless duplicates. */
  @Post("messages/:id/read")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  async markRead(@Param("id") id: string, @Req() req: Request) {
    const user = await this.requireUser(req);
    const where = { id, recipientId: user.id, type: { in: ["message", "image"] } };
    await this.prisma.inboxEvent.updateMany({ where: { ...where, readAt: null }, data: { readAt: new Date() } });
    const event = await this.prisma.inboxEvent.findFirst({ where, select: { receiptHash: true, type: true, likedAt: true } });
    if (!event) throw new NotFoundException("Message not found");
    if (event.receiptHash) this.hub.publishReceipt(event.receiptHash, event.likedAt ? "liked" : "read", event.type === "image" && !event.likedAt);
    return { data: { ok: true } };
  }

  /** Resolve only the state of the message identified by a valid receipt. */
  @Post("receipts/status")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  async receiptStatus(@Body("receipt") receipt: unknown) {
    const row = await this.resolveReceipt(receipt);
    return { data: { status: row.likedAt ? "liked" : row.readAt ? "read" : "unread" } };
  }

  /** Keep the sender informed without putting the private receipt in a URL. */
  @Post("receipts/stream")
  @HttpCode(200)
  async receiptStream(@Body("receipt") receipt: unknown, @Res() res: Response) {
    const row = await this.resolveReceipt(receipt);
    if (res.destroyed) return;
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-store, no-transform");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();
    const close = this.hub.subscribeReceipt(row.receiptHash!, res);
    try {
      // Recheck after subscribing so a simultaneous open cannot be lost.
      const current = await this.resolveReceipt(receipt);
      if (res.destroyed || res.writableEnded) return;
      if (current.likedAt || current.readAt) this.hub.publishReceipt(current.receiptHash!, current.likedAt ? "liked" : "read", current.type === "image" && !current.likedAt);
      else res.write('data: {"status":"unread"}\n\n');
    } catch {
      close();
      res.end();
    }
  }

  /** Public webpage checks whether the desktop pet is listening. */
  @Get(":code/status")
  async status(@Param("code") code: string) {
    const owner = await this.resolveOwner(code);
    const status = await this.hub.status(code);
    const preference = owner ? await this.prisma.inboxCode.findUnique({ where: { ownerId: owner }, select: { imagesEnabled: true, owner: { select: { enabled: true } } } }) : null;
    return { data: { ...status, acceptsImages: !!preference?.imagesEnabled && preference.owner.enabled && status.imageReady } };
  }

  /** Read the authenticated recipient's persisted image preference. */
  @Get("preferences/images")
  @Header("Cache-Control", "no-store")
  async imagePreference(@Req() req: Request) {
    const user = await this.requireUser(req);
    const row = await this.prisma.inboxCode.findUnique({ where: { ownerId: user.id }, select: { imagesEnabled: true } });
    return { data: { enabled: row?.imagesEnabled ?? true } };
  }

  /** Only the owner can change image reception; cached pictures remain readable. */
  @Post("preferences/images")
  @HttpCode(200)
  async setImagePreference(@Body("enabled") enabled: unknown, @Req() req: Request) {
    const user = await this.requireUser(req);
    if (typeof enabled !== "boolean") throw new BadRequestException("图片接收设置无效");
    const result = await this.prisma.inboxCode.updateMany({ where: { ownerId: user.id }, data: { imagesEnabled: enabled } });
    if (!result.count) throw new NotFoundException("请先生成留言链接");
    return { data: { enabled } };
  }

  /** Accept a single bounded raster image through a server-issued share link. */
  @Post(":code/images")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: MAX_INBOX_IMAGE_BYTES, files: 1, fields: 1, fieldSize: 400 } }))
  async sendImage(@Param("code") code: string, @Body("text") text: unknown, @UploadedFile() file?: Express.Multer.File) {
    const owner = await this.resolveOwner(code);
    if (!owner) throw new BadRequestException("旧留言链接不支持图片，请让对方分享新版链接");
    if (!file?.buffer) throw new BadRequestException("请选择图片");
    if (text !== undefined && (typeof text !== "string" || text.length > 100)) throw new BadRequestException("留言最多 100 字");
    if (!this.images) throw new BadRequestException("图片服务不可用");
    return { data: await this.images.send(code, owner, file.buffer, typeof text === "string" ? text.trim() : "") };
  }

  /** Deliver private bytes only to the enabled recipient, never through public downloads. */
  @Get("messages/:id/image")
  async image(@Param("id") id: string, @Req() req: Request, @Res() res: Response) {
    const user = await this.requireUser(req);
    const event = await this.prisma.inboxEvent.findFirst({ where: { id, recipientId: user.id, type: "image" } });
    if (!event) throw new NotFoundException("图片不存在");
    if (!event.imageKey || !event.imageExpiresAt || event.imageExpiresAt.getTime() <= Date.now()) throw new GoneException("图片已过期；已下载的图片可在本机继续查看");
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.type(event.imageMime!);
    res.sendFile(this.images!.path(event.imageKey));
  }

  /** Persist a separate, idempotent like only after the recipient explicitly chooses it. */
  @Post("messages/:id/like")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  async likeImage(@Param("id") id: string, @Req() req: Request) {
    const user = await this.requireUser(req);
    const where = { id, recipientId: user.id, type: "image" };
    await this.prisma.inboxEvent.updateMany({ where: { ...where, likedAt: null }, data: { likedAt: new Date() } });
    const event = await this.prisma.inboxEvent.findFirst({ where, select: { receiptHash: true } });
    if (!event) throw new NotFoundException("图片不存在");
    if (event.receiptHash) this.hub.publishReceipt(event.receiptHash, "liked");
    return { data: { ok: true } };
  }

  /** Desktop keeps this SSE open to receive live say-messages. */
  @Get(":code/stream")
  async stream(
    @Param("code") code: string,
    @Query("characterId") characterId: string = "male",
    @Query("actionIds") actionIds: string = "idle",
    @Req() req: Request,
    @Res() res: Response,
    @Query("images") images: string = "0",
  ) {
    const owner = await this.resolveOwner(code);
    const user = owner ? await this.requireUser(req) : await this.users?.optional(req);
    if (owner && user?.id !== owner) throw new NotFoundException("Inbox not found");
    if (typeof characterId !== "string" || !/^[a-z][a-z0-9_-]{0,39}$/.test(characterId) || typeof actionIds !== "string" || actionIds.length > 1230 || !actionIds.split(",").every((id) => /^[a-z][a-z0-9_-]{0,39}$/.test(id))) {
      throw new BadRequestException({
        code: "INVALID_CHARACTER",
        message: "Invalid character",
      });
    }
    const onClose = () => {
      this.hub.unsubscribe(code, res);
      res.off("close", onClose);
    };
    res.on("close", onClose);
    try { await this.hub.subscribe(code, res, characterId, actionIds.split(","), user, !!owner && images === "1"); }
    catch (error) { res.off("close", onClose); throw error; }
    if (res.destroyed) return;
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();
    res.write(": connected\n\n");
  }

  /** Persist a message before attempting live delivery. */
  @Post(":code/messages")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  async send(@Param("code") code: string, @Body() dto: SendInboxMessageDto) {
    const owner = await this.resolveOwner(code);
    const text = dto.text.trim();
    if (!text) {
      throw new BadRequestException({
        code: "EMPTY_MESSAGE",
        message: "Message is empty",
      });
    }

    const { delivered, receipt } = await this.dispatch(code, { type: "message", text }, owner);
    if (delivered === 0) {
      throw new NotFoundException({
        code: "INBOX_OFFLINE",
        message: "Inbox is offline",
      });
    }

    return { data: { ok: true, delivered, ...(receipt ? { receipt } : {}) } };
  }

  /** Persist an action request before attempting live delivery. */
  @Post(":code/actions")
  @HttpCode(200)
  async sendAction(@Param("code") code: string, @Body() dto: SendInboxActionDto) {
    await this.resolveOwner(code);
    const status = await this.hub.status(code);
    if (status.online && !status.actionIds.includes(dto.actionId)) {
      throw new BadRequestException({ code: "UNSUPPORTED_ACTION", message: "Character does not support this action" });
    }
    const { delivered } = await this.dispatch(code, {
      type: "action",
      actionId: dto.actionId,
    });
    if (delivered === 0) {
      throw new NotFoundException({
        code: "INBOX_OFFLINE",
        message: "Inbox is offline",
      });
    }

    return { data: { ok: true, delivered } };
  }

  /** Record both successful and offline dispatches without changing the live-only delivery contract. */
  private async dispatch(code: string, payload: { type: string; text?: string; actionId?: string }, recipientId?: string) {
    const receipt = recipientId ? randomBytes(32).toString("hex") : undefined;
    const event = await this.prisma.inboxEvent.create({
      data: { code: code.toUpperCase(), ...payload, recipientId, receiptHash: receipt ? hashReceipt(receipt) : undefined },
    });
    const delivered = this.hub.publish(code, receipt ? { ...payload, id: event.id } : payload);
    await this.prisma.inboxEvent.update({
      where: { id: event.id }, data: { delivered, status: delivered ? "dispatched" : "offline", dispatchedAt: new Date() },
    });
    return { delivered, receipt };
  }

  /** Only an enabled identity resolved by the server may act as a recipient. */
  private async requireUser(req: Request) {
    const user = await this.users?.optional(req);
    if (!user?.enabled) throw new UnauthorizedException("Desktop account unavailable");
    return user;
  }

  /** A receipt reveals only its own message state, never message text or account details. */
  private async resolveReceipt(receipt: unknown) {
    const row = typeof receipt === "string" && RECEIPT_RE.test(receipt)
      ? await this.prisma.inboxEvent.findUnique({ where: { receiptHash: hashReceipt(receipt) }, select: { readAt: true, likedAt: true, type: true, receiptHash: true } })
      : null;
    if (!row) throw new NotFoundException("Receipt not found");
    return row;
  }

  /** Distinguish legacy codes from issued codes, without falling back for unknown codes. */
  private async resolveOwner(code: string) {
    if (CODE_RE.test(code)) return undefined;
    if (OWNED_CODE_RE.test(code.toUpperCase())) {
      const owned = await this.prisma.inboxCode.findUnique({ where: { code: code.toUpperCase() }, select: { ownerId: true } });
      if (owned) return owned.ownerId;
    }
    throw new NotFoundException({ code: "INVALID_CODE", message: "Invalid inbox code" });
  }
}
