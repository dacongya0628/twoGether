import { LazyStore } from "@tauri-apps/plugin-store";
import { IS_TEST_BUILD } from "../api/client";
import {
  CHARACTER_FPS,
  PLAYBACK_SPEED_DEFAULT,
  PLAYBACK_SPEED_MAX,
  PLAYBACK_SPEED_MIN,
  type CharacterId,
} from "../character/animations";
import {
  DEFAULT_REMINDERS,
  normalizeReminders,
  type ReminderSettings,
} from "./reminders";
import { DEFAULT_HOLIDAY_GREETING, normalizeHolidayGreeting, type HolidayGreetingSettings } from "./holidays";
import type { UpdateMode } from "./updater";
import { normalizeQuietHours, type QuietHours } from "./quiet-hours";

export interface PetWindowState {
  characterId: CharacterId;
  x: number;
  y: number;
  /** Outer window origin in desktop physical pixels, including negative coordinates. */
  physicalPosition?: { x: number; y: number };
  scale: number;
  /** Global playback speed percent (100 = each action's authored fps). */
  playbackSpeed: number;
  clickThrough: boolean;
  /** Keep pet window above other windows. */
  alwaysOnTop: boolean;
  /** Display name of the pet owner (shown on say page). */
  ownerName: string;
  /** Short code for the public say-page → pet bubble relay. */
  inboxCode?: string;
  /** Local care reminders. */
  reminders: ReminderSettings;
  /** 节假日自动祝福设置。 */
  holidayGreeting: HolidayGreetingSettings;
  updateMode: UpdateMode;
  quietHours: QuietHours;
  onboardingComplete: boolean;
  /** Share cumulative usage with the server independently of local statistics. */
  reportUsage: boolean;
  /** Automatically float newly received pictures only after opting in on this device. */
  autoFloatImages: boolean;
}

const DEFAULT_STATE: PetWindowState = {
  characterId: "",
  x: 80,
  y: 80,
  scale: 1,
  playbackSpeed: PLAYBACK_SPEED_DEFAULT,
  clickThrough: false,
  alwaysOnTop: true,
  ownerName: "",
  reminders: structuredClone(DEFAULT_REMINDERS),
  holidayGreeting: structuredClone(DEFAULT_HOLIDAY_GREETING),
  updateMode: "confirm",
  quietHours: normalizeQuietHours(),
  onboardingComplete: false,
  reportUsage: false,
  autoFloatImages: false,
};

const store = new LazyStore(IS_TEST_BUILD ? "pet-settings.dev.json" : "pet-settings.json");

/** Clamp playback speed percent to the legacy 4–30 slider range. */
function clampPlaybackSpeed(value: number): number {
  return Math.min(PLAYBACK_SPEED_MAX, Math.max(PLAYBACK_SPEED_MIN, Math.round(value)));
}

/** Prefer playbackSpeed; migrate legacy fps (4–30, 24 = 100%). */
function normalizePlaybackSpeed(saved: { playbackSpeed?: unknown; fps?: unknown }): number {
  const direct = Number(saved.playbackSpeed);
  if (Number.isFinite(direct)) return clampPlaybackSpeed(direct);
  const legacy = Number(saved.fps);
  if (Number.isFinite(legacy) && legacy >= 4) return clampPlaybackSpeed((legacy / CHARACTER_FPS) * 100);
  return DEFAULT_STATE.playbackSpeed;
}

/** Load persisted pet window state. */
export async function loadPetState(): Promise<PetWindowState> {
  const entries = Object.fromEntries(await store.entries());
  const saved = { ...(entries.pet as Partial<PetWindowState> & { fps?: number } ?? {}) };
  for (const key of [...Object.keys(DEFAULT_STATE), "physicalPosition", "inboxCode", "fps"] as string[]) {
    if (`pet.${key}` in entries) Object.assign(saved, { [key]: entries[`pet.${key}`] });
  }
  const merged = { ...DEFAULT_STATE, ...(saved ?? {}) };
  merged.characterId = typeof saved?.characterId === "string" && /^[a-z][a-z0-9_-]{0,39}$/.test(saved.characterId) ? saved.characterId : "";
  const position = saved.physicalPosition;
  const validCoordinate = (value: number) => Number.isInteger(value) && value >= -2147483648 && value <= 2147483647;
  if (!position || !validCoordinate(position.x) || !validCoordinate(position.y)) delete merged.physicalPosition;
  merged.playbackSpeed = normalizePlaybackSpeed(saved);
  merged.alwaysOnTop = saved?.alwaysOnTop ?? DEFAULT_STATE.alwaysOnTop;
  merged.reminders = normalizeReminders(saved?.reminders ?? merged.reminders);
  merged.holidayGreeting = normalizeHolidayGreeting(saved?.holidayGreeting ?? merged.holidayGreeting);
  merged.updateMode = saved?.updateMode === "auto" ? "auto" : "confirm";
  merged.quietHours = normalizeQuietHours(saved?.quietHours);
  merged.onboardingComplete = saved?.onboardingComplete === true;
  merged.reportUsage = saved?.reportUsage === true;
  merged.autoFloatImages = saved?.autoFloatImages === true;
  delete (merged as { fps?: number }).fps;
  return merged;
}

/** Save only changed fields so independent writes from both windows cannot overwrite each other. */
export async function savePetState(state: Partial<PetWindowState>): Promise<void> {
  const next = { ...state };
  if (state.reminders) next.reminders = normalizeReminders(state.reminders);
  if (state.holidayGreeting) next.holidayGreeting = normalizeHolidayGreeting(state.holidayGreeting);
  if (state.playbackSpeed !== undefined) next.playbackSpeed = clampPlaybackSpeed(Number(state.playbackSpeed) || PLAYBACK_SPEED_DEFAULT);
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
