import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { PrismaModule } from "./common/prisma/prisma.module";
import { HealthModule } from "./common/health/health.module";
import { AuthModule } from "./auth/auth.module";
import { UsersModule } from "./users/users.module";
import { CharactersModule } from "./characters/characters.module";
import { BindingsModule } from "./bindings/bindings.module";
import { MessagesModule } from "./messages/messages.module";
import { InteractionsModule } from "./interactions/interactions.module";
import { UploadsModule } from "./uploads/uploads.module";
import { WebsocketModule } from "./websocket/websocket.module";
import { StatisticsModule } from "./statistics/statistics.module";
import { FeedbackController } from "./feedback/feedback.controller";
import { AdminModule } from "./admin/admin.module";

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: [".env", "../../.env"],
    }),
    PrismaModule,
    HealthModule,
    AuthModule,
    UsersModule,
    CharactersModule,
    BindingsModule,
    MessagesModule,
    InteractionsModule,
    UploadsModule,
    WebsocketModule,
    StatisticsModule,
    AdminModule,
  ],
  controllers: [FeedbackController],
})
export class AppModule {}
