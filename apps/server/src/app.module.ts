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
  ],
})
export class AppModule {}
