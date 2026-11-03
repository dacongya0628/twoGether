import { LazyStore } from "@tauri-apps/plugin-store";
import type { AuthTokens } from "@twogether/shared";

const store = new LazyStore("session.json");

/** Load persisted auth tokens. */
export async function loadTokens(): Promise<AuthTokens | null> {
  return (await store.get<AuthTokens>("tokens")) ?? null;
}

/** Persist auth tokens. */
export async function saveTokens(tokens: AuthTokens | null): Promise<void> {
  if (!tokens) {
    await store.delete("tokens");
  } else {
    await store.set("tokens", tokens);
  }
  await store.save();
}
