import { IsUUID } from "class-validator";
import { ReportDownloadDto } from "./report-download.dto";

export class ReportInstallationDto extends ReportDownloadDto {
  @IsUUID()
  deviceId!: string;
}
