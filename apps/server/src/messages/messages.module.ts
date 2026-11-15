import { Module } from "@nestjs/common";
import { InboxHub } from "./inbox.hub";
import { MessagesController } from "./messages.controller";
import { AdminModule } from "../admin/admin.module";

/** Live inbox delivery with database-backed message and action records. */
@Module({
  imports: [AdminModule],
  controllers: [MessagesController],
  providers: [InboxHub],
})
export class MessagesModule {}
