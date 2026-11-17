import { Module } from "@nestjs/common";
import { UsersController } from "./users.controller";
import { UsersService } from "./users.service";
import { DesktopUsersController } from "./desktop-users.controller";
import { DesktopUsersService } from "./desktop-users.service";
import { CharacterAccessService } from "./character-access.service";

@Module({
  controllers: [UsersController, DesktopUsersController],
  providers: [UsersService, DesktopUsersService, CharacterAccessService],
  exports: [UsersService, DesktopUsersService, CharacterAccessService],
})
export class UsersModule {}
