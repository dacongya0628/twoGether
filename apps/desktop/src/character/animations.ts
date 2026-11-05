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

const WAVE_FRAMES = toSortedFrames(
  import.meta.glob("../assets/characters/male/wave/*.png", {
    eager: true,
    import: "default",
  }) as Record<string, string>,
);

/** Art authored at 12fps; all frames share 476x800. */
export const CHARACTER_FPS = 12;
export const SOURCE_WIDTH = 476;
export const SOURCE_HEIGHT = 800;

/**
 * Exact 0.5 scale avoids sub-pixel resize jitter.
 * Display size = 238 x 400.
 */
export const DISPLAY_SCALE = 0.5;
export const STAGE_WIDTH = SOURCE_WIDTH * DISPLAY_SCALE;
export const STAGE_HEIGHT = SOURCE_HEIGHT * DISPLAY_SCALE;

export type ActionId = "idle" | "wave";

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
    label: "打招呼",
    frames: WAVE_FRAMES,
    fps: CHARACTER_FPS,
    durationMs: Math.ceil((WAVE_FRAMES.length / CHARACTER_FPS) * 1000),
    loop: false,
  },
];

export function getAction(actionId: ActionId): AnimationConfig {
  return ACTIONS.find((item) => item.actionId === actionId) ?? ACTIONS[0];
}
