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

const CODE_RE = /^[A-Za-z0-9]{6}$/;

@Controller("inbox")
export class MessagesController {
  constructor(private readonly hub: InboxHub) {}

  /** Public webpage checks whether the desktop pet is listening. */
  @Get(":code/status")
  status(@Param("code") code: string) {
    this.assertCode(code);
    return { data: this.hub.status(code) };
  }

  /** Desktop keeps this SSE open to receive live say-messages. */
  @Get(":code/stream")
  stream(
    @Param("code") code: string,
    @Query("characterId") characterId: string = "male",
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.assertCode(code);
    if (characterId !== "male" && characterId !== "female") {
      throw new BadRequestException({
        code: "INVALID_CHARACTER",
        message: "Invalid character",
      });
    }
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();
    res.write(": connected\n\n");

    this.hub.subscribe(code, res, characterId);
    const onClose = () => {
      this.hub.unsubscribe(code, res);
      req.off("close", onClose);
    };
    req.on("close", onClose);
  }

  /** Public webpage posts here; not persisted. */
  @Post(":code/messages")
  @HttpCode(200)
  send(@Param("code") code: string, @Body() dto: SendInboxMessageDto) {
    this.assertCode(code);
    const text = dto.text.trim();
    if (!text) {
      throw new BadRequestException({
        code: "EMPTY_MESSAGE",
        message: "Message is empty",
      });
    }

    const delivered = this.hub.publish(code, { type: "message", text });
    if (delivered === 0) {
      throw new NotFoundException({
        code: "INBOX_OFFLINE",
        message: "Inbox is offline",
      });
    }

    return { data: { ok: true, delivered } };
  }

  /** Public webpage triggers a pet action here; not persisted. */
  @Post(":code/actions")
  @HttpCode(200)
  sendAction(@Param("code") code: string, @Body() dto: SendInboxActionDto) {
    this.assertCode(code);
    const delivered = this.hub.publish(code, {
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

  private assertCode(code: string) {
    if (!CODE_RE.test(code)) {
      throw new NotFoundException({
        code: "INVALID_CODE",
        message: "Invalid inbox code",
      });
    }
  }
}
