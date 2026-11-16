import { Module } from "@nestjs/common";
import { UsersController } from "./users.controller";
import { UsersService } from "./users.service";
import { DesktopUsersController } from "./desktop-users.controller";
import { DesktopUsersService } from "./desktop-users.service";

@Module({
  controllers: [UsersController, DesktopUsersController],
  providers: [UsersService, DesktopUsersService],
  exports: [UsersService, DesktopUsersService],
})
export class UsersModule {}
