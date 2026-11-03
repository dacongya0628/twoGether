import { HttpStatus, Injectable } from "@nestjs/common";
import { ERROR_CODES } from "@twogether/shared";
import { PrismaService } from "../common/prisma/prisma.service";
import { BusinessException } from "../common/errors/business.exception";
import { toPublicUser } from "../common/mappers/user.mapper";
import type { UpdateMeDto } from "./dto/update-me.dto";

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  async getMe(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new BusinessException(
        ERROR_CODES.NOT_FOUND,
        "User not found",
        HttpStatus.NOT_FOUND,
      );
    }
    return toPublicUser(user);
  }

  async updateMe(userId: string, dto: UpdateMeDto) {
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: {
        ...(dto.nickname !== undefined ? { nickname: dto.nickname } : {}),
        ...(dto.avatar !== undefined ? { avatar: dto.avatar } : {}),
      },
    });
    return toPublicUser(user);
  }
}
