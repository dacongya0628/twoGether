import { IsUUID } from "class-validator";

export class ReportInstallationDto {
  @IsUUID()
  deviceId!: string;
}
