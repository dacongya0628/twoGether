import { IsIn, IsOptional } from "class-validator";

export class ReportDownloadDto {
  @IsOptional()
  @IsIn(["windows", "macos", "unknown"])
  platform?: "windows" | "macos" | "unknown";
}
