import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { InboxHub } from "./inbox.hub";
import { SendInboxActionDto } from "./dto/send-inbox-action.dto";
import { SendInboxMessageDto } from "./dto/send-inbox-message.dto";
import { PrismaService } from "../common/prisma/prisma.service";
import { DesktopUsersService } from "../users/desktop-users.service";

const CODE_RE = /^[A-Za-z0-9]{6}$/;

@Controller("inbox")
export class MessagesController {
  constructor(private readonly hub: InboxHub, private readonly prisma: PrismaService, private readonly users?: DesktopUsersService) {}

  /** Public webpage checks whether the desktop pet is listening. */
  @Get(":code/status")
  async status(@Param("code") code: string) {
    this.assertCode(code);
    return { data: await this.hub.status(code) };
  }

  /** Desktop keeps this SSE open to receive live say-messages. */
  @Get(":code/stream")
  async stream(
    @Param("code") code: string,
    @Query("characterId") characterId: string = "male",
    @Query("actionIds") actionIds: string = "idle",
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.assertCode(code);
    if (typeof characterId !== "string" || !/^[a-z][a-z0-9_-]{0,39}$/.test(characterId) || typeof actionIds !== "string" || actionIds.length > 1230 || !actionIds.split(",").every((id) => /^[a-z][a-z0-9_-]{0,39}$/.test(id))) {
      throw new BadRequestException({
        code: "INVALID_CHARACTER",
        message: "Invalid character",
      });
    }
    const onClose = () => {
      this.hub.unsubscribe(code, res);
      req.off("close", onClose);
    };
    req.on("close", onClose);
    try { await this.hub.subscribe(code, res, characterId, actionIds.split(","), await this.users?.optional(req)); }
    catch (error) { req.off("close", onClose); throw error; }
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
  async send(@Param("code") code: string, @Body() dto: SendInboxMessageDto) {
    this.assertCode(code);
    const text = dto.text.trim();
    if (!text) {
      throw new BadRequestException({
        code: "EMPTY_MESSAGE",
        message: "Message is empty",
      });
    }

    const delivered = await this.dispatch(code, { type: "message", text });
    if (delivered === 0) {
      throw new NotFoundException({
        code: "INBOX_OFFLINE",
        message: "Inbox is offline",
      });
    }

    return { data: { ok: true, delivered } };
  }

  /** Persist an action request before attempting live delivery. */
  @Post(":code/actions")
  @HttpCode(200)
  async sendAction(@Param("code") code: string, @Body() dto: SendInboxActionDto) {
    this.assertCode(code);
    const status = await this.hub.status(code);
    if (status.online && !status.actionIds.includes(dto.actionId)) {
      throw new BadRequestException({ code: "UNSUPPORTED_ACTION", message: "Character does not support this action" });
    }
    const delivered = await this.dispatch(code, {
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
  private async dispatch(code: string, payload: { type: string; text?: string; actionId?: string }): Promise<number> {
    const event = await this.prisma.inboxEvent.create({ data: { code: code.toUpperCase(), ...payload } });
    const delivered = this.hub.publish(code, payload);
    await this.prisma.inboxEvent.update({
      where: { id: event.id }, data: { delivered, status: delivered ? "dispatched" : "offline", dispatchedAt: new Date() },
    });
    return delivered;
  }

  /** Reject malformed public inbox codes before database or stream access. */
  private assertCode(code: string) {
    if (!CODE_RE.test(code)) {
      throw new NotFoundException({
        code: "INVALID_CODE",
        message: "Invalid inbox code",
      });
    }
  }
}
