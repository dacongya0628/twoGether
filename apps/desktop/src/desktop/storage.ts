import { LazyStore } from "@tauri-apps/plugin-store";

export interface PetWindowState {
  x: number;
  y: number;
  scale: number;
  /** Playback frames per second for character animations. */
  fps: number;
  clickThrough: boolean;
  /** Display name of the pet owner (shown on say page). */
  ownerName: string;
  /** Short code for the public say-page → pet bubble relay. */
  inboxCode?: string;
}

const DEFAULT_STATE: PetWindowState = {
  x: 80,
  y: 80,
  scale: 1,
  fps: 12,
  clickThrough: false,
  ownerName: "",
};

const store = new LazyStore("pet-settings.json");

/** Normalize FPS to a usable number (avoids false/NaN from bad cache). */
function normalizeFps(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 4) return DEFAULT_STATE.fps;
  return Math.min(30, Math.round(n));
}

/** Load persisted pet window state. */
export async function loadPetState(): Promise<PetWindowState> {
  const saved = await store.get<PetWindowState>("pet");
  const merged = { ...DEFAULT_STATE, ...(saved ?? {}) };
  merged.fps = normalizeFps(merged.fps);
  return merged;
}

/** Persist pet window state. */
export async function savePetState(state: Partial<PetWindowState>): Promise<void> {
  const current = await loadPetState();
  const next = { ...current, ...state };
  await store.set("pet", next);
  await store.save();
}

/** Ensure a stable inbox code exists (pet window usually creates it first). */
export async function ensureInboxCode(create: () => string): Promise<string> {
  const current = await loadPetState();
  if (current.inboxCode) return current.inboxCode;
  const code = create();
  await savePetState({ inboxCode: code });
  const saved = await loadPetState();
  return saved.inboxCode ?? code;
}
