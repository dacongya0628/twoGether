import { LazyStore } from "@tauri-apps/plugin-store";
import { IS_TEST_BUILD } from "../api/client";

export interface InboxMail {
  id: string;
  text: string;
  at: number;
  read: boolean;
}

const MAX_MAILS = 200;
const store = new LazyStore(IS_TEST_BUILD ? "inbox-mail.dev.json" : "inbox-mail.json");
let database: Promise<IDBDatabase> | undefined;

/** Open shared transactional mail storage without changing the legacy settings file. */
function db(): Promise<IDBDatabase> {
  return database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(IS_TEST_BUILD ? "twogether-inbox-dev" : "twogether-inbox", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("mail");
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
    }));

  return keepTodayOnly(normalized).sort((a, b) => b.at - a.at).slice(0, MAX_MAILS);
}

/** Serialize arrivals, reads and clearing across windows; import the old list only once. */
async function updateMails(change: (mails: InboxMail[]) => InboxMail[]): Promise<InboxMail[]> {
  const legacy = await store.get<InboxMail[]>("mails");
  const database = await db();
  return new Promise((resolve, reject) => {
    const tx = database.transaction("mail", "readwrite");
    const mail = tx.objectStore("mail");
    const request = mail.get("mails");
    let next: InboxMail[];
    request.onsuccess = () => {
      next = change(normalizeMails(request.result ?? legacy)).slice(0, MAX_MAILS);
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
export async function addMail(text: string): Promise<{ mail: InboxMail; totalToday: number }> {
  const body = text.trim().slice(0, 100);
  const mail: InboxMail = {
    id: `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    text: body,
    at: Date.now(),
    read: false,
  };
  const list = await updateMails((mails) => [mail, ...mails]);
  return { mail, totalToday: list.length };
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
