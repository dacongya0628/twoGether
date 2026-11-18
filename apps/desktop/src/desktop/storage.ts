import { LazyStore } from "@tauri-apps/plugin-store";
import { IS_TEST_BUILD } from "../api/client";
import { CHARACTER_FPS, type CharacterId } from "../character/animations";
import {
  DEFAULT_REMINDERS,
  normalizeReminders,
  type ReminderSettings,
} from "./reminders";
import type { UpdateMode } from "./updater";
import { normalizeQuietHours, type QuietHours } from "./quiet-hours";

export interface PetWindowState {
  characterId: CharacterId;
  x: number;
  y: number;
  scale: number;
  /** Playback frames per second for character animations. */
  fps: number;
  clickThrough: boolean;
  /** Keep pet window above other windows. */
  alwaysOnTop: boolean;
  /** Display name of the pet owner (shown on say page). */
  ownerName: string;
  /** Short code for the public say-page → pet bubble relay. */
  inboxCode?: string;
  /** Local care reminders. */
  reminders: ReminderSettings;
  updateMode: UpdateMode;
  quietHours: QuietHours;
  onboardingComplete: boolean;
  /** Share cumulative usage with the server independently of local statistics. */
  reportUsage: boolean;
}

const DEFAULT_STATE: PetWindowState = {
  characterId: "",
  x: 80,
  y: 80,
  scale: 1,
  fps: CHARACTER_FPS,
  clickThrough: false,
  alwaysOnTop: true,
  ownerName: "",
  reminders: structuredClone(DEFAULT_REMINDERS),
  updateMode: "confirm",
  quietHours: normalizeQuietHours(),
  onboardingComplete: false,
  reportUsage: false,
};

const store = new LazyStore(IS_TEST_BUILD ? "pet-settings.dev.json" : "pet-settings.json");

/** Normalize FPS to a usable number (avoids false/NaN from bad cache). */
function normalizeFps(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 4) return DEFAULT_STATE.fps;
  return Math.min(30, Math.round(n));
}

/** Load persisted pet window state. */
export async function loadPetState(): Promise<PetWindowState> {
  const entries = Object.fromEntries(await store.entries());
  const saved = { ...(entries.pet as Partial<PetWindowState> ?? {}) };
  for (const key of [...Object.keys(DEFAULT_STATE), "inboxCode"] as (keyof PetWindowState)[]) {
    if (`pet.${key}` in entries) Object.assign(saved, { [key]: entries[`pet.${key}`] });
  }
  const merged = { ...DEFAULT_STATE, ...(saved ?? {}) };
  merged.characterId = typeof saved?.characterId === "string" && /^[a-z][a-z0-9_-]{0,39}$/.test(saved.characterId) ? saved.characterId : "";
  merged.fps = normalizeFps(merged.fps);
  merged.alwaysOnTop = saved?.alwaysOnTop ?? DEFAULT_STATE.alwaysOnTop;
  merged.reminders = normalizeReminders(saved?.reminders ?? merged.reminders);
  merged.updateMode = saved?.updateMode === "auto" ? "auto" : "confirm";
  merged.quietHours = normalizeQuietHours(saved?.quietHours);
  merged.onboardingComplete = saved?.onboardingComplete === true;
  merged.reportUsage = saved?.reportUsage === true;
  return merged;
}

/** Save only changed fields so independent writes from both windows cannot overwrite each other. */
export async function savePetState(state: Partial<PetWindowState>): Promise<void> {
  const next = { ...state };
  if (state.reminders) next.reminders = normalizeReminders(state.reminders);
  for (const [key, value] of Object.entries(next)) await store.set(`pet.${key}`, value);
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

/** Keep a random install ID across launches without using hardware identifiers. */
export async function ensureInstallId(): Promise<string> {
  const current = await store.get<string>("installation-id");
  if (current) return current;
  const id = crypto.randomUUID();
  await store.set("installation-id", id);
  await store.save();
  return id;
}
