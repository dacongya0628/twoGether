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

/** Art authored at 12fps. Frame pixel size is read from images at runtime. */
export const CHARACTER_FPS = 12;

/** Prefer exact 0.5 when possible; otherwise fit by max height. */
export const PREFERRED_SCALE = 0.5;
export const MAX_DISPLAY_HEIGHT = 400;

export type ActionId = "idle" | "wave" | "heart";
export type CharacterId = "male" | "female";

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
];

/** Use male idle frames until the selected character's artwork is available. */
export function getAction(actionId: ActionId, characterId: CharacterId = "male"): AnimationConfig {
  const action = ACTIONS.find((item) => item.actionId === actionId) ?? ACTIONS[0];
  return characterId === "female" && FEMALE_IDLE_FRAMES.length
    ? { ...action, frames: FEMALE_IDLE_FRAMES }
    : action;
}

/** Pick a display scale from source size (no hardcoded width/height). */
export function resolveDisplaySize(sourceW: number, sourceH: number): {
  scale: number;
  width: number;
  height: number;
} {
  const halfW = sourceW * PREFERRED_SCALE;
  const halfH = sourceH * PREFERRED_SCALE;
  if (Number.isInteger(halfW) && Number.isInteger(halfH) && halfH <= MAX_DISPLAY_HEIGHT) {
    return { scale: PREFERRED_SCALE, width: halfW, height: halfH };
  }

  const scale = Math.min(1, MAX_DISPLAY_HEIGHT / sourceH);
  return {
    scale,
    width: Math.max(1, Math.round(sourceW * scale)),
    height: Math.max(1, Math.round(sourceH * scale)),
  };
}
