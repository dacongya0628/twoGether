import { shallowRef } from "vue";

/** Default action frame rate when authoring / importing. */
export const CHARACTER_FPS = 24;
/** Desktop global playback speed percent; 100 keeps each action's own fps. */
export const PLAYBACK_SPEED_DEFAULT = 100;
export const PLAYBACK_SPEED_MIN = Math.round((4 / CHARACTER_FPS) * 100);
export const PLAYBACK_SPEED_MAX = Math.round((30 / CHARACTER_FPS) * 100);

/** Match the original male character's display height. */
export const DISPLAY_HEIGHT = 274;

export type ActionId = string;
export type CharacterId = string;

export const contentRevision = shallowRef("");
const remoteCharacters = shallowRef<{ id: string; name: string; preview?: string; shareQuotes?: string[]; defaultActionId?: ActionId; actions: AnimationConfig[] }[] | null>(null);
const commonShareQuotes = shallowRef<string[]>([]);

/** Replace choices after the selected default action has been verified and cached. */
export function applyCharacterCatalog(revision: string, characters: { id: string; name: string; preview?: string; shareQuotes?: string[]; defaultActionId?: ActionId; actions: AnimationConfig[] }[], shareQuotes: string[] = []) {
  remoteCharacters.value = characters;
  commonShareQuotes.value = shareQuotes;
  contentRevision.value = revision;
}

/** Build choices only from the published catalog or its last complete offline cache. */
export function getCharacters() {
  return remoteCharacters.value?.map((item) => ({ id: item.id, label: item.name, shareQuotes: item.shareQuotes?.length ? item.shareQuotes : commonShareQuotes.value, preview: getAction(getDefaultAction(item.id), item.id).frames[0] ?? item.preview })) ?? [];
}

export interface AnimationConfig {
  actionId: ActionId;
  label: string;
  frames: string[];
  fps: number;
  durationMs: number;
  loop: boolean;
}

/** Expose published actions, including an empty list after all characters are removed. */
export function getActions(characterId: CharacterId): AnimationConfig[] {
  const character = remoteCharacters.value?.find((item) => item.id === characterId);
  return character?.actions ?? [];
}

/** Use each published character's default, retaining idle for older catalogs. */
export function getDefaultAction(characterId: CharacterId): ActionId {
  const character = remoteCharacters.value?.find((item) => item.id === characterId);
  return character?.defaultActionId ?? "idle";
}

/** Fall back to the selected character's default when an unsupported action arrives. */
export function getAction(actionId: ActionId, characterId: CharacterId = ""): AnimationConfig {
  const actions = getActions(characterId);
  return actions.find((item) => item.actionId === actionId) ?? actions.find((item) => item.actionId === getDefaultAction(characterId)) ?? actions[0] ?? {
    actionId: "idle", label: "待机", frames: [], fps: CHARACTER_FPS, durationMs: 0, loop: true,
  };
}

/** Fit the complete canvas so aligned actions retain their authored positions. */
export function resolveDisplaySize(images: (HTMLImageElement | HTMLCanvasElement)[]): {
  scale: number;
  width: number;
  height: number;
  source: { x: number; y: number; width: number; height: number };
} {
  let aspect = 0;
  for (const img of images) {
    const w = "naturalWidth" in img ? img.naturalWidth : img.width;
    const h = "naturalHeight" in img ? img.naturalHeight : img.height;
    if (w > 0 && h > 0) aspect = Math.max(aspect, w / h);
  }
  const source = { x: -(aspect || 1) / 2, y: 0, width: aspect || 1, height: 1 };
  const scale = Math.min(DISPLAY_HEIGHT / source.height, 280 / source.width);
  return {
    scale,
    width: Math.max(1, Math.min(280, Math.ceil(source.width * scale))),
    height: DISPLAY_HEIGHT,
    source,
  };
}
