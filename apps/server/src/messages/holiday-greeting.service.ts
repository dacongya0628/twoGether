import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { holidaysOn, normalizeHolidayRemote } from "@twogether/shared";
import { PrismaService } from "../common/prisma/prisma.service";
import { InboxHub } from "./inbox.hub";

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

/** 按管理端配置在节日当天推送祝福留言（北京时间）；同一节日每天只推一次。 */
@Injectable()
export class HolidayGreetingService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(HolidayGreetingService.name);
  private timer?: ReturnType<typeof setInterval>;
  private running = false;

  constructor(private readonly prisma: PrismaService, private readonly hub: InboxHub) {}

  /** 启动后立即检查一次，之后每分钟检查（对齐到点触发）。 */
  onModuleInit() {
    this.timer = setInterval(() => {
      void this.check().catch((error) => this.logger.error("节日祝福推送失败", error));
    }, 60_000);
    this.timer.unref();
    void this.check().catch((error) => this.logger.error("节日祝福推送失败", error));
  }

  /** 释放定时器。 */
  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /** 检查当前北京时间是否命中节日并给启用收件码的用户推送一次祝福留言。 */
  async check(now = new Date()) {
    if (this.running) return;
    this.running = true;
    try {
      const settings = await this.prisma.siteSettings.findUnique({
        where: { id: 1 },
        select: { initialized: true, holidayGreeting: true, holidayGreetingState: true },
      });
      if (!settings?.initialized) return;
      const config = normalizeHolidayRemote(settings.holidayGreeting);
      if (!config.enabled) return;

      // 按北京时间（UTC+8）计算日期与时间，避免依赖服务器时区。
      const beijing = new Date(now.getTime() + BEIJING_OFFSET_MS);
      const hour = beijing.getUTCHours();
      const minute = beijing.getUTCMinutes();
      const clock = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
      if (clock < config.time) return;

      const year = beijing.getUTCFullYear();
      const month = beijing.getUTCMonth() + 1;
      const day = beijing.getUTCDate();
      const hits = holidaysOn(year, month, day, config.customFestivals, config.greetings);
      if (!hits.length) return;

      const dateKey = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      const saved = (settings.holidayGreetingState && typeof settings.holidayGreetingState === "object"
        ? settings.holidayGreetingState
        : {}) as { date?: unknown; keys?: unknown };
      const sentKeys = saved.date === dateKey && Array.isArray(saved.keys)
        ? saved.keys.filter((key): key is string => typeof key === "string")
        : [];

      for (const hit of hits) {
        if (sentKeys.includes(hit.id)) continue;
        const recipients = await this.prisma.inboxCode.findMany({
          where: { owner: { enabled: true } },
          select: { code: true, ownerId: true },
        });
        for (const recipient of recipients) {
          const text = hit.greetings[Math.floor(Math.random() * hit.greetings.length)]?.slice(0, 200);
          if (!text) continue;
          const event = await this.prisma.inboxEvent.create({
            data: { code: recipient.code.toUpperCase(), type: "message", text, recipientId: recipient.ownerId },
          });
          const delivered = this.hub.publish(recipient.code, { type: "message", text, id: event.id });
          await this.prisma.inboxEvent.update({
            where: { id: event.id },
            data: { delivered, status: delivered ? "dispatched" : "offline", dispatchedAt: new Date() },
          });
        }
        sentKeys.push(hit.id);
        await this.prisma.siteSettings.update({
          where: { id: 1 },
          data: { holidayGreetingState: { date: dateKey, keys: sentKeys } },
        });
      }
    } finally {
      this.running = false;
    }
  }
}
