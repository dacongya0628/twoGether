import { Module } from "@nestjs/common";
import { JwtModule } from "@nestjs/jwt";
import { AdminAuthController, AdminGuard } from "./admin-auth";
import { AdminController, PublicContentController } from "./admin.controller";
import { ContentService } from "./content.service";
import { ContentRepository } from "./content.repository";
import { AdminAccountService } from "./admin-account.service";
import { UsersModule } from "../users/users.module";
import { AdminDesktopUsersController } from "../users/desktop-users.controller";

@Module({
  imports: [JwtModule.register({}), UsersModule],
  controllers: [AdminAuthController, AdminController, PublicContentController, AdminDesktopUsersController],
  providers: [AdminGuard, AdminAccountService, ContentRepository, ContentService],
  exports: [ContentService],
})
export class AdminModule {}
