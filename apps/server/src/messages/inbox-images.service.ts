import { BadRequestException, HttpException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { imageSize } from "image-size";
import { PrismaService } from "../common/prisma/prisma.service";
import { InboxHub } from "./inbox.hub";

export const MAX_INBOX_IMAGE_BYTES = 5 * 1024 * 1024;
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/** Store private picture bytes outside the web root and bound their retention and volume. */
@Injectable()
export class InboxImagesService implements OnModuleInit, OnModuleDestroy {
  private readonly directory = resolve(process.env.ADMIN_DATA_DIR || "../../admin-data", "inbox-images");
  private readonly logger = new Logger(InboxImagesService.name);
  private queue: Promise<unknown> = Promise.resolve();
  private timer?: ReturnType<typeof setInterval>;

  constructor(private readonly prisma: PrismaService, private readonly hub: InboxHub) {}

  /** Serialize uploads with cleanup so quotas and file removal cannot race in this process. */
  private serialized<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task);
    this.queue = result.catch(() => {});
    return result;
  }

  /** Remove expired and interrupted uploads on startup and every hour. */
  async onModuleInit() {
    await this.serialized(() => this.cleanup());
    this.timer = setInterval(() => {
      void this.serialized(() => this.cleanup()).catch((error) => this.logger.error("图片清理失败", error));
    }, 60 * 60 * 1000);
    this.timer.unref();
  }

  /** Release the cleanup timer when the server stops. */
  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /** Validate the file's bytes and dimensions rather than trusting its name or MIME. */
  validate(bytes: Buffer) {
    if (!bytes.length || bytes.length > MAX_INBOX_IMAGE_BYTES) throw new BadRequestException("图片不能超过 5 MB");
    let image: ReturnType<typeof imageSize>;
    try { image = imageSize(bytes); }
    catch { throw new BadRequestException("图片无效，请选择 PNG 或 JPEG"); }
    const png = image.type === "png" && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      && bytes.subarray(-8).equals(Buffer.from([73, 69, 78, 68, 174, 66, 96, 130]));
    const jpeg = image.type === "jpg" && bytes[0] === 255 && bytes[1] === 216 && bytes[bytes.length - 2] === 255 && bytes[bytes.length - 1] === 217;
    if (!png && !jpeg) throw new BadRequestException("仅支持 PNG、JPEG 静态图片");
    if (png) {
      for (let offset = 8; offset < bytes.length;) {
        if (offset + 12 > bytes.length) throw new BadRequestException("PNG 文件不完整");
        const length = bytes.readUInt32BE(offset);
        if (offset + length + 12 > bytes.length || bytes.toString("ascii", offset + 4, offset + 8) === "acTL") throw new BadRequestException("请选择完整的静态 PNG 图片");
        offset += length + 12;
      }
    }
    if (!image.width || !image.height || image.width > 4096 || image.height > 4096 || image.width * image.height > 16_000_000) {
      throw new BadRequestException("图片边长不能超过 4096，且不能超过 1600 万像素");
    }
    return { mime: png ? "image/png" : "image/jpeg", width: image.width, height: image.height, size: bytes.length };
  }

  /** Persist one image, notify capable recipients, and remove an undelivered upload immediately. */
  async send(code: string, recipientId: string, bytes: Buffer, text: string) {
    const image = this.validate(bytes);
    return this.serialized(async () => {
      await this.cleanup(false);
      const preference = await this.prisma.inboxCode.findUnique({
        where: { ownerId: recipientId }, select: { imagesEnabled: true, owner: { select: { enabled: true } } },
      });
      if (!preference?.imagesEnabled || !preference.owner.enabled) throw new BadRequestException("对方已关闭图片接收");
      if (!(await this.hub.status(code)).imageReady) throw new NotFoundException("对方暂时无法接收图片，请确认新版桌面端在线");
      const [recent, own, all] = await Promise.all([
        this.prisma.inboxEvent.count({ where: { recipientId, type: "image", createdAt: { gte: new Date(Date.now() - 60_000) } } }),
        this.prisma.inboxEvent.aggregate({ where: { recipientId, imageKey: { not: null } }, _sum: { imageBytes: true }, _count: true }),
        this.prisma.inboxEvent.aggregate({ where: { imageKey: { not: null } }, _sum: { imageBytes: true }, _count: true }),
      ]);
      if (recent >= 5) throw new HttpException("图片发送较频繁，请一分钟后再试", 429);
      if (own._count >= 200 || all._count >= 5000 || (own._sum.imageBytes ?? 0) + bytes.length > 100 * 1024 * 1024 || (all._sum.imageBytes ?? 0) + bytes.length > 1024 * 1024 * 1024) {
        throw new HttpException("图片存储空间已满，请稍后再试", 429);
      }
      const imageKey = `${randomUUID()}.${image.mime === "image/png" ? "png" : "jpg"}`;
      const receipt = randomBytes(32).toString("hex");
      const expiresAt = new Date(Date.now() + RETENTION_MS);
      await writeFile(this.path(imageKey), bytes, { flag: "wx", mode: 0o600 });
      let eventId: string | undefined;
      let delivered = 0;
      try {
        const event = await this.prisma.inboxEvent.create({
          data: {
            code: code.toUpperCase(), recipientId, type: "image", text, imageKey,
            receiptHash: createHash("sha256").update(receipt).digest("hex"),
            imageMime: image.mime, imageBytes: image.size, imageWidth: image.width, imageHeight: image.height, imageExpiresAt: expiresAt,
          },
        });
        eventId = event.id;
        delivered = this.hub.publish(code, { id: event.id, type: "image", text, image });
        if (!delivered) throw new NotFoundException("对方已离线，图片未发送，请重试");
        await this.prisma.inboxEvent.update({ where: { id: event.id }, data: { delivered, status: "dispatched", dispatchedAt: new Date() } });
        return { ok: true, delivered, receipt, kind: "image" };
      } catch (error) {
        if (!delivered) {
          if (eventId) await this.prisma.inboxEvent.delete({ where: { id: eventId } });
          await rm(this.path(imageKey), { force: true });
        }
        throw error;
      }
    });
  }

  /** Resolve only generated basenames within the private image directory. */
  path(key: string) {
    if (!/^[a-f0-9-]{36}\.(png|jpg)$/.test(key)) throw new NotFoundException("图片不存在");
    return resolve(this.directory, key);
  }

  /** Expire files without deleting their message or receipt records; reclaim crash leftovers too. */
  private async cleanup(scanOrphans = true) {
    await mkdir(this.directory, { recursive: true });
    const expired = await this.prisma.inboxEvent.findMany({
      where: { imageKey: { not: null }, imageExpiresAt: { lte: new Date() } }, select: { id: true, imageKey: true },
    });
    for (const event of expired) {
      await rm(this.path(event.imageKey!), { force: true });
      await this.prisma.inboxEvent.updateMany({ where: { id: event.id, imageKey: event.imageKey }, data: { imageKey: null } });
    }
    if (!scanOrphans) return;
    const rows = await this.prisma.inboxEvent.findMany({ where: { imageKey: { not: null } }, select: { imageKey: true } });
    const referenced = new Set(rows.map((row) => row.imageKey));
    for (const key of await readdir(this.directory)) {
      if (!/^[a-f0-9-]{36}\.(png|jpg)$/.test(key) || referenced.has(key)) continue;
      const file = this.path(key);
      if ((await stat(file)).mtimeMs < Date.now() - 60 * 60 * 1000) await rm(file, { force: true });
    }
  }
}
