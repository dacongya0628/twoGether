import { IsString, Length } from "class-validator";

export class AcceptInvitationDto {
  @IsString()
  @Length(6, 32)
  code!: string;
}
