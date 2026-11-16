import { Injectable } from "@nestjs/common";
import { PrismaService } from "../common/prisma/prisma.service";

@Injectable()
export class StatisticsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Return counts since tracking was enabled. */
  async getCounts() {
    const [counter, installations] = await Promise.all([
      this.prisma.downloadCounter.findUnique({ where: { id: 1 } }),
      this.prisma.installation.groupBy({ by: ["platform"], _count: { _all: true } }),
    ]);
    const downloads = counter?.count ?? 0;
    const installs = installations.reduce((sum, item) => sum + item._count._all, 0);
    const windows = { downloads: counter?.windowsCount ?? 0, installs: installations.find((item) => item.platform === "windows")?._count._all ?? 0 };
    const macos = { downloads: counter?.macosCount ?? 0, installs: installations.find((item) => item.platform === "macos")?._count._all ?? 0 };
    return { downloads, installs, platforms: { windows, macos, unknown: { downloads: downloads - windows.downloads - macos.downloads, installs: installs - windows.installs - macos.installs } } };
  }

  /** Count one download initiated from the website. */
  async recordDownload(platform: "windows" | "macos" | "unknown" = "unknown") {
    const field = platform === "windows" ? "windowsCount" : platform === "macos" ? "macosCount" : null;
    await this.prisma.downloadCounter.upsert({
      where: { id: 1 },
      create: { id: 1, count: 1, ...(field ? { [field]: 1 } : {}) },
      update: { count: { increment: 1 }, ...(field ? { [field]: { increment: 1 } } : {}) },
    });
    return this.getCounts();
  }

  /** A stable local ID makes first-start reports idempotent. */
  async recordInstallation(deviceId: string, platform: "windows" | "macos" | "unknown" = "unknown") {
    await this.prisma.installation.createMany({
      data: [{ deviceId, platform }],
      skipDuplicates: true,
    });
    // Upgrade an old unclassified report without counting the same installation twice.
    if (platform !== "unknown") await this.prisma.installation.updateMany({ where: { deviceId, platform: "unknown" }, data: { platform } });
    return { ok: true };
  }
}
