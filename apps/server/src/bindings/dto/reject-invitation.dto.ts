import { IsString, Length } from "class-validator";

export class RejectInvitationDto {
  @IsString()
  @Length(6, 32)
  code!: string;
}
