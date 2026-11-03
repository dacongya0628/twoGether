import type { Character } from "@prisma/client";
import type { CharacterAppearance, PublicCharacter } from "@twogether/shared";

export function toPublicCharacter(character: Character): PublicCharacter {
  return {
    id: character.id,
    userId: character.userId,
    gender: character.gender,
    appearance: character.appearanceJson as unknown as CharacterAppearance,
    positionX: character.positionX,
    positionY: character.positionY,
    scale: character.scale,
    createdAt: character.createdAt.toISOString(),
    updatedAt: character.updatedAt.toISOString(),
  };
}
