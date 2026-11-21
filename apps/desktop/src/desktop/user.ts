import { shallowRef } from "vue";
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { LazyStore } from "@tauri-apps/plugin-store";
import { apiBaseUrl, apiRequest, IS_TEST_BUILD } from "../api/client";
import { loadPetState } from "./storage";

interface DesktopUser {
  token: string;
  code: string;
  nickname: string;
  enabled: boolean;
}

interface ActivityPresence {
  totalCompanionMs: number;
  usageDays: number;
}

export const desktopUser = shallowRef<DesktopUser | null>(null);
const store = new LazyStore(IS_TEST_BUILD ? "pet-settings.dev.json" : "pet-settings.json");
let database: Promise<IDBDatabase> | undefined;
let connecting: Promise<void> | undefined;
let presenceTimer: number | undefined;
let presenceBusy = false;

/** Store key for the durable per-environment installation credential. */
function identityKey(): string {
  return `identity.${apiBaseUrl()}`;
}

/** Accept only a previously persisted automatic identity. */
function asUser(value: unknown): DesktopUser | undefined {
  if (!value || typeof value !== "object") return undefined;
  const item = value as Partial<DesktopUser>;
  if (typeof item.token !== "string" || !/^tg_[a-f0-9]{64}$/.test(item.token)) return undefined;
  return {
    token: item.token,
    code: typeof item.code === "string" ? item.code : "",
    nickname: typeof item.nickname === "string" ? item.nickname : "",
    enabled: item.enabled !== false,
  };
}

/** Legacy IndexedDB used before identity moved into the durable app store. */
function legacyDb(): Promise<IDBDatabase> {
  return database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(IS_TEST_BUILD ? "twogether-user-dev" : "twogether-user", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("identity");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Read a leftover IndexedDB identity so upgrades keep the same authorization. */
async function readLegacyIdentity(): Promise<DesktopUser | undefined> {
  try {
    const database = await legacyDb();
    return await new Promise((resolve, reject) => {
      const request = database.transaction("identity").objectStore("identity").get(apiBaseUrl());
      request.onsuccess = () => resolve(asUser(request.result));
      request.onerror = () => reject(request.error);
    });
  } catch {
    return undefined;
  }
}

/** Persist the credential in the same store that survives normal updates. */
async function writeIdentity(user: DesktopUser): Promise<void> {
  await store.set(identityKey(), user);
  await store.save();
}

/** Create or migrate identity once so both windows do not register two users. */
async function resolveIdentity(): Promise<DesktopUser> {
  const existing = asUser(await store.get(identityKey()));
  if (existing) return existing;
  const legacy = await readLegacyIdentity();
  if (legacy) {
    await writeIdentity(legacy);
    return asUser(await store.get(identityKey())) ?? legacy;
  }
  const user: DesktopUser = {
    token: "tg_" + Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join(""),
    code: "",
    nickname: "",
    enabled: true,
  };
  await writeIdentity(user);
  return asUser(await store.get(identityKey())) ?? user;
}

/** Share one durable per-environment installation credential between both desktop windows. */
export async function loadDesktopUser(): Promise<DesktopUser> {
  const existing = asUser(await store.get(identityKey()));
  if (existing) {
    desktopUser.value = existing;
    return existing;
  }
  const user = typeof navigator !== "undefined" && navigator.locks
    ? await navigator.locks.request(`twogether-identity:${apiBaseUrl()}`, resolveIdentity)
    : await resolveIdentity();
  desktopUser.value = user;
  return user;
}

/** Commit the server's profile while keeping the secret out of UI and public URLs. */
async function saveProfile(profile: Omit<DesktopUser, "token">): Promise<void> {
  const user = await loadDesktopUser();
  const next = { ...user, ...profile };
  await writeIdentity(next);
  desktopUser.value = next;
}

/** Automatically register or reconnect without exposing a login step. */
export function connectDesktopUser(): Promise<void> {
  return connecting ??= (async () => {
    const user = await loadDesktopUser();
    const profile = await apiRequest<Omit<DesktopUser, "token">>("/desktop-user/session", {
      method: "POST", token: user.token, signal: AbortSignal.timeout(15_000),
    });
    await saveProfile(profile);
  })().finally(() => { connecting = undefined; });
}

/** Attach the private credential only to authenticated API and resource requests. */
export async function desktopHeaders(): Promise<Record<string, string>> {
  return { Authorization: `Bearer ${(await loadDesktopUser()).token}` };
}

/** Save the editable nickname for the automatically assigned user. */
export async function saveNickname(nickname: string): Promise<void> {
  await connectDesktopUser();
  const user = await loadDesktopUser();
  await saveProfile(await apiRequest<Omit<DesktopUser, "token">>("/desktop-user/nickname", {
    method: "PUT", token: user.token, body: { nickname }, signal: AbortSignal.timeout(15_000),
  }));
}

/** Map the current runtime to the admin OS label. */
function detectPlatform(): "windows" | "macos" | "unknown" {
  const ua = navigator.userAgent;
  if (/Windows/i.test(ua)) return "windows";
  if (/Macintosh|Mac OS X/i.test(ua)) return "macos";
  return "unknown";
}

/** Refresh online/version/OS; include cumulative usage only when independently opted in. */
export async function reportDesktopPresence(): Promise<void> {
  if (presenceBusy) return;
  presenceBusy = true;
  try {
    let user = await loadDesktopUser();
    if (!user.code) {
      await connectDesktopUser();
      user = await loadDesktopUser();
    }
    if (!user.enabled) return;
    const { reportUsage } = await loadPetState();
    const stats = reportUsage ? await invoke<ActivityPresence>("get_activity_stats") : undefined;
    const appVersion = await getVersion().catch(() => "");
    await apiRequest("/desktop-user/presence", {
      method: "POST",
      token: user.token,
      body: {
        ...(stats && (await loadPetState()).reportUsage ? {
          totalCompanionMs: stats.totalCompanionMs ?? 0,
          usageDays: stats.usageDays ?? 0,
        } : {}),
        appVersion,
        platform: detectPlatform(),
      },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    // Presence is best-effort; offline should not interrupt the desktop UI.
  } finally {
    presenceBusy = false;
  }
}

/** Run the presence loop in the persistent pet window; the panel never starts a second loop. */
export function startDesktopPresence(): void {
  if (presenceTimer) return;
  void reportDesktopPresence();
  presenceTimer = window.setInterval(() => { void reportDesktopPresence(); }, 60_000);
}
