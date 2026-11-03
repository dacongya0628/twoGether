/**
 * PNG frame map (source: 人物/1-17.png)
 * 1 stand  2 back  3 wave/happy  4 shy  5 sleep  6 heart
 * 7 idle   8 blink  9 sit
 * 10-13 walk  14-17 run
 */
const frameModules = import.meta.glob("../assets/characters/*.png", {
  eager: true,
  import: "default",
}) as Record<string, string>;

function frame(n: number): string {
  const key = `../assets/characters/${n}.png`;
  const url = frameModules[key];
  if (!url) {
    throw new Error(`Missing character frame: ${n}.png`);
  }
  return url;
}

export type ActionId =
  | "idle"
  | "wave"
  | "dance"
  | "sit"
  | "sleep"
  | "shy"
  | "heart"
  | "walk";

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
    frames: [frame(7), frame(7), frame(7), frame(8)],
    fps: 2,
    durationMs: 0,
    loop: true,
  },
  {
    actionId: "wave",
    label: "挥手",
    frames: [frame(3)],
    fps: 1,
    durationMs: 1800,
    loop: false,
  },
  {
    actionId: "dance",
    label: "跳舞",
    frames: [frame(14), frame(15), frame(16), frame(17)],
    fps: 8,
    durationMs: 3200,
    loop: true,
  },
  {
    actionId: "sit",
    label: "坐下",
    frames: [frame(9)],
    fps: 1,
    durationMs: 0,
    loop: true,
  },
  {
    actionId: "sleep",
    label: "睡觉",
    frames: [frame(5)],
    fps: 1,
    durationMs: 0,
    loop: true,
  },
  {
    actionId: "shy",
    label: "害羞",
    frames: [frame(4)],
    fps: 1,
    durationMs: 2200,
    loop: false,
  },
  {
    actionId: "heart",
    label: "比心",
    frames: [frame(6)],
    fps: 1,
    durationMs: 2200,
    loop: false,
  },
  {
    actionId: "walk",
    label: "走路",
    frames: [frame(10), frame(11), frame(12), frame(13)],
    fps: 6,
    durationMs: 0,
    loop: true,
  },
];

export function getAction(actionId: ActionId): AnimationConfig {
  return ACTIONS.find((item) => item.actionId === actionId) ?? ACTIONS[0];
}
