import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Post,
  UseGuards,
} from "@nestjs/common";
import { BindingsService } from "./bindings.service";
import { JwtAuthGuard } from "../common/auth/jwt-auth.guard";
import { CurrentUser, type AuthUser } from "../common/decorators/current-user.decorator";
import { AcceptInvitationDto } from "./dto/accept-invitation.dto";
import { RejectInvitationDto } from "./dto/reject-invitation.dto";

@Controller("bindings")
@UseGuards(JwtAuthGuard)
export class BindingsController {
  constructor(private readonly bindingsService: BindingsService) {}

  @Post("invitations")
  async createInvitation(@CurrentUser() user: AuthUser) {
    return {
      data: await this.bindingsService.createInvitation(user.userId),
    };
  }

  @Post("accept")
  @HttpCode(200)
  async accept(@CurrentUser() user: AuthUser, @Body() dto: AcceptInvitationDto) {
    return { data: await this.bindingsService.accept(user.userId, dto.code) };
  }

  @Post("reject")
  @HttpCode(200)
  async reject(@CurrentUser() user: AuthUser, @Body() dto: RejectInvitationDto) {
    return { data: await this.bindingsService.reject(user.userId, dto.code) };
  }

  @Get("current")
  async current(@CurrentUser() user: AuthUser) {
    return { data: await this.bindingsService.current(user.userId) };
  }

  @Delete("current")
  async unbind(@CurrentUser() user: AuthUser) {
    return { data: await this.bindingsService.unbind(user.userId) };
  }
}
