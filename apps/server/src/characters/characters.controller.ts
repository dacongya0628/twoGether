import { Body, Controller, Get, Patch, Post, UseGuards } from "@nestjs/common";
import { CharactersService } from "./characters.service";
import { JwtAuthGuard } from "../common/auth/jwt-auth.guard";
import { CurrentUser, type AuthUser } from "../common/decorators/current-user.decorator";
import { CreateCharacterDto } from "./dto/create-character.dto";
import { UpdateCharacterDto } from "./dto/update-character.dto";

@Controller("characters")
@UseGuards(JwtAuthGuard)
export class CharactersController {
  constructor(private readonly charactersService: CharactersService) {}

  @Post()
  async create(@CurrentUser() user: AuthUser, @Body() dto: CreateCharacterDto) {
    return { data: await this.charactersService.create(user.userId, dto) };
  }

  @Get("me")
  async me(@CurrentUser() user: AuthUser) {
    return { data: await this.charactersService.getMe(user.userId) };
  }

  @Patch("me")
  async updateMe(@CurrentUser() user: AuthUser, @Body() dto: UpdateCharacterDto) {
    return { data: await this.charactersService.updateMe(user.userId, dto) };
  }

  @Get("partner")
  async partner(@CurrentUser() user: AuthUser) {
    return { data: await this.charactersService.getPartner(user.userId) };
  }
}
