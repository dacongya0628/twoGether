import { Module } from "@nestjs/common";
import { InboxHub } from "./inbox.hub";
import { MessagesController } from "./messages.controller";
import { AdminModule } from "../admin/admin.module";

/** Live inbox relay (SSE); no message storage. */
@Module({
  imports: [AdminModule],
  controllers: [MessagesController],
  providers: [InboxHub],
})
export class MessagesModule {}
