import type { CharacterAppearance, PublicCharacter } from "@twogether/shared";
import { apiRequest } from "./client";

export function createCharacter(token: string, appearance: CharacterAppearance) {
  return apiRequest<PublicCharacter>("/characters", {
    method: "POST",
    token,
    body: { appearance },
  });
}

export function getMyCharacter(token: string) {
  return apiRequest<PublicCharacter>("/characters/me", { token });
}

export function getPartnerCharacter(token: string) {
  return apiRequest<PublicCharacter>("/characters/partner", { token });
}
