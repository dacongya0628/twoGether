export type CharacterGender = "male" | "female";

export interface CharacterAppearance {
  gender: CharacterGender;
  hairstyleId: string;
  hairColorId: string;
  outfitId: string;
  resourceVersion: string;
}

export interface PublicCharacter {
  id: string;
  userId: string;
  gender: string;
  appearance: CharacterAppearance;
  positionX: number;
  positionY: number;
  scale: number;
  createdAt: string;
  updatedAt: string;
}
