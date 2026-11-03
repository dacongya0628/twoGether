import { LazyStore } from "@tauri-apps/plugin-store";

export interface PetWindowState {
  x: number;
  y: number;
  scale: number;
  clickThrough: boolean;
}

const DEFAULT_STATE: PetWindowState = {
  x: 80,
  y: 80,
  scale: 1,
  clickThrough: false,
};

const store = new LazyStore("pet-settings.json");

/** Load persisted pet window state. */
export async function loadPetState(): Promise<PetWindowState> {
  const saved = await store.get<PetWindowState>("pet");
  return { ...DEFAULT_STATE, ...(saved ?? {}) };
}

/** Persist pet window state. */
export async function savePetState(state: Partial<PetWindowState>): Promise<void> {
  const current = await loadPetState();
  const next = { ...current, ...state };
  await store.set("pet", next);
  await store.save();
}
