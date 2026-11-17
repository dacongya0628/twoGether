import { shallowRef } from "vue";
import { apiRequest, IS_TEST_BUILD } from "../api/client";
import { connectDesktopUser, loadDesktopUser } from "./user";

export interface ApplicationResult {
  id: string;
  characterId: string;
  characterName: string;
  status: "approved" | "rejected";
  reviewNote: string;
  reviewedAt: string;
  read?: boolean;
  acknowledged?: boolean;
}

export const applicationResults = shallowRef<ApplicationResult[]>([]);
let database: Promise<IDBDatabase> | undefined;

/** Keep unread copy and failed acknowledgements shared between the panel and pet. */
function db(): Promise<IDBDatabase> {
  return database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(IS_TEST_BUILD ? "twogether-results-dev" : "twogether-results", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("results");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Atomically merge deliveries and reads so simultaneous windows cannot restore a read notice. */
async function update(change: (items: ApplicationResult[]) => ApplicationResult[]): Promise<ApplicationResult[]> {
  const user = await loadDesktopUser(), database = await db();
  return new Promise((resolve, reject) => {
    const tx = database.transaction("results", "readwrite"), store = tx.objectStore("results"), request = store.get(user.token);
    let next: ApplicationResult[];
    request.onsuccess = () => { next = change(request.result ?? []); store.put(next, user.token); };
    tx.oncomplete = () => { applicationResults.value = next.filter(item => !item.read); resolve(next); };
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

/** Restore unread decisions without contacting the server. */
export async function restoreApplicationResults(): Promise<void> { await update(items => items); }

/** Receive private decisions and retry acknowledged records before removing local receipts. */
export async function syncApplicationResults(): Promise<ApplicationResult[]> {
  await connectDesktopUser();
  const user = await loadDesktopUser();
  const incoming = await apiRequest<ApplicationResult[]>("/desktop-user/application-results", { token: user.token, signal: AbortSignal.timeout(15_000) });
  const added: ApplicationResult[] = [];
  const items = await update(saved => {
    const next = [...saved];
    for (const item of incoming) {
      if (!item || !["approved", "rejected"].includes(item.status) || typeof item.reviewedAt !== "string" || !item.reviewedAt) continue;
      if (next.some(previous => previous.id === item.id && previous.reviewedAt === item.reviewedAt)) continue;
      added.push(item); next.push(item);
    }
    return [...next.filter(item => !item.read || !item.acknowledged), ...next.filter(item => item.read && item.acknowledged).slice(-200)];
  });
  for (const item of items.filter(item => item.read && !item.acknowledged)) {
    await apiRequest(`/desktop-user/application-results/${encodeURIComponent(item.id)}/read`, { method: "PUT", token: user.token, body: { reviewedAt: item.reviewedAt }, signal: AbortSignal.timeout(15_000) });
    await update(saved => saved.map(previous => previous.id === item.id && previous.reviewedAt === item.reviewedAt ? { ...previous, acknowledged: true } : previous));
  }
  return added;
}

/** Hide the reviewed card locally even when the acknowledgement must wait for networking. */
export async function readApplicationResult(item: ApplicationResult): Promise<void> {
  await update(items => items.map(previous => previous.id === item.id && previous.reviewedAt === item.reviewedAt ? { ...previous, read: true } : previous));
  await syncApplicationResults().catch(() => {});
}
