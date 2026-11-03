import { Body, Controller, Get, Patch, UseGuards } from "@nestjs/common";
import { UsersService } from "./users.service";
import { JwtAuthGuard } from "../common/auth/jwt-auth.guard";
import { CurrentUser, type AuthUser } from "../common/decorators/current-user.decorator";
import { UpdateMeDto } from "./dto/update-me.dto";

@Controller("users")
@UseGuards(JwtAuthGuard)
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get("me")
  async me(@CurrentUser() user: AuthUser) {
    return { data: await this.usersService.getMe(user.userId) };
  }

  @Patch("me")
  async updateMe(@CurrentUser() user: AuthUser, @Body() dto: UpdateMeDto) {
    return { data: await this.usersService.updateMe(user.userId, dto) };
  }
}
