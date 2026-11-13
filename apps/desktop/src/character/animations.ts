import { shallowRef } from "vue";

/** Sort and unwrap eager glob imports into frame URLs. */
function toSortedFrames(modules: Record<string, string>): string[] {
  return Object.keys(modules)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .map((key) => modules[key]);
}

const IDLE_FRAMES = toSortedFrames(
  import.meta.glob("../assets/characters/male/idle/*.png", {
    eager: true,
    import: "default",
  }) as Record<string, string>,
);

const FEMALE_IDLE_FRAMES = toSortedFrames(
  import.meta.glob("../assets/characters/female/idle/*.png", {
    eager: true,
    import: "default",
  }) as Record<string, string>,
);

const FEMALE_WAVE_FRAMES = toSortedFrames(
  import.meta.glob("../assets/characters/female/wave/*.png", {
    eager: true,
    import: "default",
  }) as Record<string, string>,
);

const WAVE_FRAMES = toSortedFrames(
  import.meta.glob("../assets/characters/male/wave/*.png", {
    eager: true,
    import: "default",
  }) as Record<string, string>,
);

const HEART_FRAMES = toSortedFrames(
  import.meta.glob("../assets/characters/male/heart/*.png", {
    eager: true,
    import: "default",
  }) as Record<string, string>,
);

/** Default playback rate; saved user settings take precedence. */
export const CHARACTER_FPS = 24;

/** Match the original male character's display height. */
export const DISPLAY_HEIGHT = 274;

export type ActionId = string;
export type CharacterId = string;

export const contentRevision = shallowRef("builtin");
const remoteCharacters = shallowRef<{ id: string; name: string; actions: AnimationConfig[] }[] | null>(null);

/** Replace the active catalog only after every resource has been verified and cached. */
export function applyCharacterCatalog(revision: string, characters: { id: string; name: string; actions: AnimationConfig[] }[]) {
  remoteCharacters.value = characters;
  contentRevision.value = revision;
}

/** Build character choices from published resources, falling back to bundled artwork offline. */
export function getCharacters() {
  return remoteCharacters.value?.map((item) => ({ id: item.id, label: item.name, preview: item.actions.find((action) => action.actionId === "idle")!.frames[0] })) ?? [
    { id: "male", label: "男生", preview: IDLE_FRAMES[0] },
    { id: "female", label: "女生", preview: FEMALE_IDLE_FRAMES[0] || IDLE_FRAMES[0] },
  ];
}

export interface AnimationConfig {
  actionId: ActionId;
  label: string;
  frames: string[];
  fps: number;
  durationMs: number;
  loop: boolean;
}

export const ACTIONS: AnimationConfig[] = [
  {
    actionId: "idle",
    label: "待机",
    frames: IDLE_FRAMES,
    fps: CHARACTER_FPS,
    durationMs: 0,
    loop: true,
  },
  {
    actionId: "wave",
    label: "挥手",
    frames: WAVE_FRAMES,
    fps: CHARACTER_FPS,
    durationMs: 0,
    loop: false,
  },
  {
    actionId: "heart",
    label: "比心",
    frames: HEART_FRAMES,
    fps: CHARACTER_FPS,
    durationMs: 0,
    loop: false,
  },
];

/** Only expose actions with artwork for the selected character. */
export function getActions(characterId: CharacterId): AnimationConfig[] {
  if (remoteCharacters.value?.length) {
    const character = remoteCharacters.value.find((item) => item.id === characterId) ?? remoteCharacters.value[0];
    return character.actions;
  }
  if (characterId === "female") {
    const actions = [{ ...ACTIONS[0], frames: FEMALE_IDLE_FRAMES.length ? FEMALE_IDLE_FRAMES : IDLE_FRAMES }];
    if (FEMALE_WAVE_FRAMES.length) actions.push({ ...ACTIONS[1], frames: FEMALE_WAVE_FRAMES });
    return actions;
  }
  return ACTIONS.filter((item) => item.frames.length > 0);
}

/** Fall back to the selected character's idle when an unsupported action arrives. */
export function getAction(actionId: ActionId, characterId: CharacterId = "male"): AnimationConfig {
  const actions = getActions(characterId);
  return actions.find((item) => item.actionId === actionId) ?? actions.find((item) => item.actionId === "idle") ?? actions[0];
}

/** Measure all actions once in coordinates relative to image height, independent of PNG resolution. */
export function resolveDisplaySize(images: HTMLImageElement[]): {
  scale: number;
  width: number;
  height: number;
  source: { x: number; y: number; width: number; height: number };
} {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const img of images) {
    const w = img.naturalWidth, h = img.naturalHeight;
    canvas.width = w;
    canvas.height = h;
    ctx.drawImage(img, 0, 0);
    const pixels = ctx.getImageData(0, 0, w, h).data;
    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let i = 3; i < pixels.length; i += 4) {
      if (pixels[i] === 0) continue;
      const pixel = (i - 3) / 4;
      const x = pixel % w, y = Math.floor(pixel / w);
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
    if (maxX < 0) continue;
    left = Math.min(left, (minX - w / 2) / h);
    top = Math.min(top, minY / h);
    right = Math.max(right, (maxX + 1 - w / 2) / h);
    bottom = Math.max(bottom, (maxY + 1) / h);
  }
  const source = right > left && bottom > top
    ? { x: left, y: top, width: right - left, height: bottom - top }
    : { x: -0.5, y: 0, width: 1, height: 1 };
  const scale = Math.min(DISPLAY_HEIGHT / source.height, 280 / source.width);
  return {
    scale,
    width: Math.max(1, Math.min(280, Math.ceil(source.width * scale))),
    height: DISPLAY_HEIGHT,
    source,
  };
}
