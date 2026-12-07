import { LazyStore } from "@tauri-apps/plugin-store";
import { IS_TEST_BUILD } from "../api/client";

export interface InboxMail {
  id: string;
  text: string;
  at: number;
  read: boolean;
  eventId?: string;
  image?: InboxImage;
  liked?: boolean;
}

export interface InboxImage {
  mime: "image/png" | "image/jpeg";
  width: number;
  height: number;
  size: number;
}

const MAX_MAILS = 200;
const store = new LazyStore(IS_TEST_BUILD ? "inbox-mail.dev.json" : "inbox-mail.json");
let database: Promise<IDBDatabase> | undefined;

/** Open shared transactional mail storage without changing the legacy settings file. */
function db(): Promise<IDBDatabase> {
  return database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(IS_TEST_BUILD ? "twogether-inbox-dev" : "twogether-inbox", 2);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains("mail")) request.result.createObjectStore("mail");
      if (!request.result.objectStoreNames.contains("images")) request.result.createObjectStore("images");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Local-day start timestamp (00:00:00). */
function startOfToday(): number {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Drop mails from before today. */
function keepTodayOnly(mails: InboxMail[]): InboxMail[] {
  const start = startOfToday();
  return mails.filter((item) => item.at >= start);
}

/** Normalize today's bounded history before applying an atomic read-modify-write. */
function normalizeMails(saved: unknown): InboxMail[] {
  const raw = Array.isArray(saved) ? saved : [];
  const normalized = raw
    .filter((item) => item && typeof item.text === "string")
    .map((item) => ({
      id: item.id || `m_${item.at}`,
      text: String(item.text).slice(0, 100),
      at: Number(item.at) || Date.now(),
      read: Boolean(item.read),
      ...(typeof item.eventId === "string" && item.eventId ? { eventId: item.eventId } : {}),
      ...(item.image && ["image/png", "image/jpeg"].includes(item.image.mime) ? { image: item.image as InboxImage, liked: Boolean(item.liked) } : {}),
    }));

  return keepTodayOnly(normalized).sort((a, b) => b.at - a.at).slice(0, MAX_MAILS);
}

/** Serialize arrivals, reads and clearing across windows; import the old list only once. */
async function updateMails(change: (mails: InboxMail[]) => InboxMail[]): Promise<InboxMail[]> {
  const legacy = await store.get<InboxMail[]>("mails");
  const database = await db();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(["mail", "images"], "readwrite");
    const mail = tx.objectStore("mail");
    const request = mail.get("mails");
    let next: InboxMail[];
    request.onsuccess = () => {
      next = change(normalizeMails(request.result ?? legacy)).slice(0, MAX_MAILS);
      const retained = new Set(next.map((item) => item.eventId));
      for (const item of request.result ?? legacy ?? []) {
        if (item?.eventId && !retained.has(item.eventId)) tx.objectStore("images").delete(item.eventId);
      }
      mail.put(next, "mails");
    };
    tx.oncomplete = () => resolve(next);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

/** Load today's mail history (newest first); older days are purged transactionally. */
export async function loadMails(): Promise<InboxMail[]> {
  return updateMails((mails) => mails);
}

/** Append an incoming mail; returns today's total count after insert. */
export async function addMail(text: string, eventId?: string, image?: InboxImage): Promise<{ mail: InboxMail; totalToday: number }> {
  const body = text.trim().slice(0, 100);
  const mail: InboxMail = {
    id: `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    text: body,
    at: Date.now(),
    read: false,
    ...(eventId ? { eventId } : {}),
    ...(image ? { image } : {}),
  };
  const list = await updateMails((mails) => [mail, ...mails]);
  return { mail, totalToday: list.length };
}

/** Mark only the selected local mail, leaving other items unchanged. */
export function markMailRead(id: string): Promise<InboxMail[]> {
  return updateMails((mails) => mails.map((item) => item.id === id ? { ...item, read: true } : item));
}

/** Count of today's mails. */
export async function countTodayMails(): Promise<number> {
  const list = await loadMails();
  return list.length;
}

/** Mark every today's mail as read. */
export async function markAllRead(): Promise<void> {
  await updateMails((mails) => mails.map((item) => ({ ...item, read: true })));
}

/** Clear all local mail history. */
export async function clearMails(): Promise<void> {
  await updateMails(() => []);
}

/** Mark a like locally only after its independent server acknowledgement succeeds. */
export function markMailLiked(id: string): Promise<InboxMail[]> {
  return updateMails((mails) => mails.map((item) => item.id === id ? { ...item, liked: true } : item));
}

/** Read an already downloaded image from the shared, private browser database. */
export async function loadMailImage(eventId: string): Promise<Blob | undefined> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const request = database.transaction("images").objectStore("images").get(eventId);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Cache bytes only while the corresponding mail still belongs to today's bounded history. */
export async function cacheMailImage(eventId: string, blob: Blob): Promise<void> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(["mail", "images"], "readwrite");
    const request = tx.objectStore("mail").get("mails");
    request.onsuccess = () => {
      if (normalizeMails(request.result).some((item) => item.eventId === eventId)) tx.objectStore("images").put(blob, eventId);
    };
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

/** Pass only a local mail identifier to the reusable floating window, never credentials or bytes. */
export async function selectFloatingMail(id: string): Promise<void> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const tx = database.transaction("mail", "readwrite");
    tx.objectStore("mail").put(id, "floating");
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

/** Resolve the selected floating image through the same retention rules as the inbox. */
export async function loadFloatingMail(): Promise<InboxMail | undefined> {
  const database = await db();
  const id = await new Promise<string>((resolve, reject) => {
    const request = database.transaction("mail").objectStore("mail").get("floating");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return (await loadMails()).find((item) => item.id === id && item.image);
}
