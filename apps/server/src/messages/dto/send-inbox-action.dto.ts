import { IsIn, IsString } from "class-validator";

const ACTION_IDS = ["idle", "wave", "heart"] as const;

export class SendInboxActionDto {
  @IsString()
  @IsIn(ACTION_IDS)
  actionId!: (typeof ACTION_IDS)[number];
}
