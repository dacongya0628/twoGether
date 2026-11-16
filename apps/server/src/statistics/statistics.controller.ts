import { Body, Controller, Get, HttpCode, Post } from "@nestjs/common";
import { ReportInstallationDto } from "./dto/report-installation.dto";
import { ReportDownloadDto } from "./dto/report-download.dto";
import { StatisticsService } from "./statistics.service";

@Controller("statistics")
export class StatisticsController {
  constructor(private readonly statistics: StatisticsService) {}

  /** Public counts for the website and control panel. */
  @Get()
  async getCounts() {
    return { data: await this.statistics.getCounts() };
  }

  /** The website calls this before starting a valid download. */
  @Post("downloads")
  @HttpCode(200)
  async recordDownload(@Body() dto: ReportDownloadDto) {
    return { data: await this.statistics.recordDownload(dto?.platform ?? undefined) };
  }

  /** The desktop reports after its first successful connection. */
  @Post("installations")
  @HttpCode(200)
  async recordInstallation(@Body() dto: ReportInstallationDto) {
    return { data: await this.statistics.recordInstallation(dto.deviceId, dto.platform ?? undefined) };
  }
}
