import { Module } from "@nestjs/common";
import { InboxHub } from "./inbox.hub";
import { MessagesController } from "./messages.controller";

/** Live inbox relay (SSE); no message storage. */
@Module({
  controllers: [MessagesController],
  providers: [InboxHub],
})
export class MessagesModule {}