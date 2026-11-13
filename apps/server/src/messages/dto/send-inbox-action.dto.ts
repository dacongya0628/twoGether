import { IsString, Matches } from "class-validator";

export class SendInboxActionDto {
  @IsString()
  @Matches(/^[a-z][a-z0-9_-]{0,39}$/)
  actionId!: string;
}
