import { Module } from "@nestjs/common";
import { JwtModule } from "@nestjs/jwt";
import { AdminAuthController, AdminGuard } from "./admin-auth";
import { AdminController, PublicContentController } from "./admin.controller";
import { ContentService } from "./content.service";

@Module({
  imports: [JwtModule.register({})],
  controllers: [AdminAuthController, AdminController, PublicContentController],
  providers: [AdminGuard, ContentService],
  exports: [ContentService],
})
export class AdminModule {}
