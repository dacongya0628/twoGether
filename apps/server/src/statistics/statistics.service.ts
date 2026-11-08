import { Injectable } from "@nestjs/common";
import { PrismaService } from "../common/prisma/prisma.service";

@Injectable()
export class StatisticsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Return counts since tracking was enabled. */
  async getCounts() {
    const [counter, installs] = await Promise.all([
      this.prisma.downloadCounter.findUnique({ where: { id: 1 } }),
      this.prisma.installation.count(),
    ]);
    return { downloads: counter?.count ?? 0, installs };
  }

  /** Count one download initiated from the website. */
  async recordDownload() {
    await this.prisma.downloadCounter.upsert({
      where: { id: 1 },
      create: { id: 1, count: 1 },
      update: { count: { increment: 1 } },
    });
    return this.getCounts();
  }

  /** A stable local ID makes first-start reports idempotent. */
  async recordInstallation(deviceId: string) {
    await this.prisma.installation.createMany({
      data: [{ deviceId }],
      skipDuplicates: true,
    });
    return { ok: true };
  }
}
