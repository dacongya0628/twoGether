import { HttpStatus, Injectable } from "@nestjs/common";
import { BindingStatus, Prisma } from "@prisma/client";
import { ERROR_CODES } from "@twogether/shared";
import { PrismaService } from "../common/prisma/prisma.service";
import { BusinessException } from "../common/errors/business.exception";
import { toPublicCharacter } from "../common/mappers/character.mapper";
import type { CreateCharacterDto } from "./dto/create-character.dto";
import type { UpdateCharacterDto } from "./dto/update-character.dto";

@Injectable()
export class CharactersService {
  constructor(private readonly prisma: PrismaService) {}

  async create(userId: string, dto: CreateCharacterDto) {
    const existing = await this.prisma.character.findUnique({
      where: { userId },
    });
    if (existing) {
      throw new BusinessException(
        ERROR_CODES.CHARACTER_EXISTS,
        "Character already exists",
        HttpStatus.CONFLICT,
      );
    }

    const appearanceJson = {
      ...dto.appearance,
    } as Prisma.InputJsonValue;

    const character = await this.prisma.character.create({
      data: {
        userId,
        gender: dto.appearance.gender,
        appearanceJson,
        positionX: dto.positionX ?? 0.5,
        positionY: dto.positionY ?? 0.8,
        scale: dto.scale ?? 1,
      },
    });
    return toPublicCharacter(character);
  }

  async getMe(userId: string) {
    const character = await this.prisma.character.findUnique({
      where: { userId },
    });
    if (!character) {
      throw new BusinessException(
        ERROR_CODES.CHARACTER_NOT_FOUND,
        "Character not found",
        HttpStatus.NOT_FOUND,
      );
    }
    return toPublicCharacter(character);
  }

  async updateMe(userId: string, dto: UpdateCharacterDto) {
    const existing = await this.prisma.character.findUnique({
      where: { userId },
    });
    if (!existing) {
      throw new BusinessException(
        ERROR_CODES.CHARACTER_NOT_FOUND,
        "Character not found",
        HttpStatus.NOT_FOUND,
      );
    }

    const character = await this.prisma.character.update({
      where: { userId },
      data: {
        ...(dto.appearance
          ? {
              gender: dto.appearance.gender,
              appearanceJson: { ...dto.appearance } as Prisma.InputJsonValue,
            }
          : {}),
        ...(dto.positionX !== undefined ? { positionX: dto.positionX } : {}),
        ...(dto.positionY !== undefined ? { positionY: dto.positionY } : {}),
        ...(dto.scale !== undefined ? { scale: dto.scale } : {}),
      },
    });
    return toPublicCharacter(character);
  }

  async getPartner(userId: string) {
    const binding = await this.findActiveBinding(userId);
    if (!binding) {
      throw new BusinessException(
        ERROR_CODES.NOT_BOUND,
        "No active partner binding",
        HttpStatus.FORBIDDEN,
      );
    }

    const partnerUserId =
      binding.userAId === userId ? binding.userBId : binding.userAId;
    const character = await this.prisma.character.findUnique({
      where: { userId: partnerUserId },
    });
    if (!character) {
      throw new BusinessException(
        ERROR_CODES.CHARACTER_NOT_FOUND,
        "Partner character not found",
        HttpStatus.NOT_FOUND,
      );
    }
    return toPublicCharacter(character);
  }

  private findActiveBinding(userId: string) {
    return this.prisma.coupleBinding.findFirst({
      where: {
        status: BindingStatus.active,
        OR: [{ userAId: userId }, { userBId: userId }],
      },
    });
  }
}
