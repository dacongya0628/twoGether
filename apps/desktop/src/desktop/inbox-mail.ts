import { LazyStore } from "@tauri-apps/plugin-store";

export interface InboxMail {
  id: string;
  text: string;
  at: number;
  read: boolean;
}

const MAX_MAILS = 200;
const store = new LazyStore("inbox-mail.json");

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

/** Load today's mail history (newest first); older days are purged. */
export async function loadMails(): Promise<InboxMail[]> {
  const saved = await store.get<InboxMail[]>("mails");
  const raw = Array.isArray(saved) ? saved : [];
  const normalized = raw
    .filter((item) => item && typeof item.text === "string")
    .map((item) => ({
      id: item.id || `m_${item.at}`,
      text: String(item.text).slice(0, 100),
      at: Number(item.at) || Date.now(),
      read: Boolean(item.read),
    }));

  const today = keepTodayOnly(normalized).sort((a, b) => b.at - a.at);
  if (today.length !== normalized.length) {
    await saveMails(today);
  }
  return today;
}

/** Persist mail list. */
async function saveMails(mails: InboxMail[]): Promise<void> {
  await store.set("mails", mails.slice(0, MAX_MAILS));
  await store.save();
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
  const list = await loadMails();
  list.unshift(mail);
  await saveMails(list);
  return { mail, totalToday: list.length };
}

/** Count of today's mails. */
export async function countTodayMails(): Promise<number> {
  const list = await loadMails();
  return list.length;
}

/** Newest mail today (any). */
export async function getLatestMail(): Promise<InboxMail | null> {
  const list = await loadMails();
  return list[0] ?? null;
}

/** Mark every today's mail as read. */
export async function markAllRead(): Promise<void> {
  const list = await loadMails();
  if (!list.some((item) => !item.read)) return;
  await saveMails(list.map((item) => ({ ...item, read: true })));
}

/** Clear all local mail history. */
export async function clearMails(): Promise<void> {
  await saveMails([]);
}
