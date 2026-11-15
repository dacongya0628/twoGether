import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  HttpException,
  HttpStatus,
  Post,
  Req,
  ServiceUnavailableException,
} from "@nestjs/common";
import { IsIn, IsString, MaxLength } from "class-validator";
import type { Request } from "express";
import nodemailer from "nodemailer";
import { PrismaService } from "../common/prisma/prisma.service";

class SendFeedbackDto {
  @IsString()
  @MaxLength(1000)
  text!: string;

  @IsIn(["web", "desktop"])
  source!: "web" | "desktop";
}

@Controller("feedback")
export class FeedbackController {
  private readonly sentAt = new Map<string, number>();
  private lastGlobalAt = 0;

  constructor(private readonly prisma: PrismaService) {}

  /** Persist feedback independently of the SMTP notification outcome. */
  @Post()
  @HttpCode(200)
  async send(@Body() dto: SendFeedbackDto, @Req() req: Request) {
    const text = dto.text.trim();
    if (!text) throw new BadRequestException("反馈内容不能为空");

    const user = process.env.SMTP_USER;
    const pass = process.env.SMTP_AUTH_CODE;

    const remote = req.socket.remoteAddress ?? "";
    const fromProxy = remote === "127.0.0.1" || remote === "::1"
      || remote === "::ffff:127.0.0.1" || /^::ffff:172\./.test(remote)
      || /^172\./.test(remote);
    const ip = fromProxy && typeof req.headers["x-real-ip"] === "string"
      ? req.headers["x-real-ip"] : remote;
    const now = Date.now();
    for (const [key, at] of this.sentAt) {
      if (now - at >= 60_000) this.sentAt.delete(key);
    }
    if (now - (this.sentAt.get(ip) ?? 0) < 60_000 || now - this.lastGlobalAt < 5_000) {
      throw new HttpException("请稍后再发送反馈", HttpStatus.TOO_MANY_REQUESTS);
    }
    this.sentAt.set(ip, now);
    this.lastGlobalAt = now;

    const feedback = await this.prisma.feedback.create({ data: { text, source: dto.source } });
    try {
      if (!user || !pass) throw new Error("SMTP is not configured");
      await nodemailer.createTransport({
        host: "smtp.qq.com",
        port: 465,
        secure: true,
        auth: { user, pass },
      }).sendMail({
        from: user,
        to: "605756936@qq.com",
        subject: `TwoGether 反馈（${dto.source === "web" ? "网页" : "控制面板"}）`,
        text,
      });
      await this.prisma.feedback.update({ where: { id: feedback.id }, data: { mailStatus: "sent", mailedAt: new Date() } });
      return { data: { ok: true } };
    } catch {
      await this.prisma.feedback.update({ where: { id: feedback.id }, data: { mailStatus: "failed" } });
      this.sentAt.delete(ip);
      if (this.lastGlobalAt === now) this.lastGlobalAt = 0;
      throw new ServiceUnavailableException("反馈发送失败，请稍后重试");
    }
  }
}
