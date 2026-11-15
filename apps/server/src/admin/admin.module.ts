import { Module } from "@nestjs/common";
import { JwtModule } from "@nestjs/jwt";
import { AdminAuthController, AdminGuard } from "./admin-auth";
import { AdminController, PublicContentController } from "./admin.controller";
import { ContentService } from "./content.service";
import { ContentRepository } from "./content.repository";
import { AdminAccountService } from "./admin-account.service";

@Module({
  imports: [JwtModule.register({})],
  controllers: [AdminAuthController, AdminController, PublicContentController],
  providers: [AdminGuard, AdminAccountService, ContentRepository, ContentService],
  exports: [ContentService],
})
export class AdminModule {}
