import { LazyStore } from "@tauri-apps/plugin-store";
import { IS_TEST_BUILD } from "../api/client";
import { notifySystem } from "./notify";
import { isQuietTime, normalizeQuietHours, type QuietHours } from "./quiet-hours";

export interface Notice {
  id: string;
  text: string;
  kind: "message" | "reminder";
  at: number;
  bubble: boolean;
  system: boolean;
  deferred: boolean;
}

export interface NoticeState {
  pending: Notice[];
  history: Notice[];
  messages: number;
  reminders: number;
}

const store = new LazyStore(IS_TEST_BUILD ? "notice-queue.dev.json" : "notice-queue.json");
const LIMIT = 100;
export const EVENT_NOTICE_QUEUE = "twogether://notices/changed";

/** Read bounded records without deleting yesterday's deferred messages. */
export async function loadNotices(): Promise<NoticeState> {
  const saved = await store.get<NoticeState>("notices");
  return {
    pending: Array.isArray(saved?.pending) ? saved.pending.slice(-LIMIT) : [],
    history: Array.isArray(saved?.history) ? saved.history.slice(0, LIMIT) : [],
    messages: Math.max(0, Number(saved?.messages) || 0),
    reminders: Math.max(0, Number(saved?.reminders) || 0),
  };
}

/** Own presentation in the character window so reminders cannot overwrite incoming mail. */
export class NoticeQueue {
  private state: NoticeState = { pending: [], history: [], messages: 0, reminders: 0 };
  private quiet = normalizeQuietHours();
  private nextAt = 0;
  private work = Promise.resolve();

  constructor(private readonly show: (text: string) => void, private readonly changed: () => void = () => {}) {}

  /** Restore durable pending work before accepting new notices. */
  async start(quiet: QuietHours): Promise<void> {
    this.quiet = normalizeQuietHours(quiet);
    this.state = await loadNotices();
  }

  /** Serialize changes so concurrent arrivals never overwrite another saved record. */
  private serial(task: () => Promise<void>): Promise<void> {
    const next = this.work.then(task);
    this.work = next.catch(() => {});
    return next;
  }

  /** Save before notifying the panel or displaying a notice. */
  private async save(): Promise<void> {
    await store.set("notices", this.state);
    await store.save();
    this.changed();
  }

  /** Reserve a short interval for a user-requested greeting without discarding pending mail. */
  pauseFor(milliseconds: number): void {
    this.nextAt = Date.now() + milliseconds;
  }

  /** Apply a new schedule; the next tick resumes or defers queued work. */
  configure(quiet: QuietHours): void {
    this.quiet = normalizeQuietHours(quiet);
  }

  /** Persist and bound all automatic presentation requests, including those received during quiet hours. */
  enqueue(text: string, kind: Notice["kind"], bubble = true, system = false): Promise<void> {
    return this.serial(async () => {
      const deferred = isQuietTime(this.quiet);
      const notice: Notice = { id: crypto.randomUUID(), text: text.trim().slice(0, 100), kind, at: Date.now(), bubble, system, deferred };
      if (!notice.text || (!bubble && !system)) return;
      if (deferred) {
        if (kind === "message") this.state.messages++;
        else this.state.reminders++;
      }
      this.state.pending.push(notice);
      // Keep overflow content accessible in the bounded history instead of silently replacing a bubble.
      const overflow = this.state.pending.splice(0, Math.max(0, this.state.pending.length - LIMIT));
      this.state.history = [...overflow.reverse(), ...this.state.history].slice(0, LIMIT);
      await this.save();
    });
  }

  /** Clear only reviewed history; pending reminders and mail remain intact. */
  clearHistory(): Promise<void> {
    return this.serial(async () => {
      this.state.history = [];
      await this.save();
    });
  }

  /** Drain one visible notice at a time, or one summary after a quiet period. */
  tick(): Promise<void> {
    return this.serial(async () => {
      if (isQuietTime(this.quiet)) {
        let changed = false;
        for (const notice of this.state.pending) {
          if (notice.deferred) continue;
          notice.deferred = true;
          if (notice.kind === "message") this.state.messages++;
          else this.state.reminders++;
          changed = true;
        }
        if (changed) await this.save();
        return;
      }
      if (Date.now() < this.nextAt) return;
      const deferred = this.state.pending.filter((notice) => notice.deferred);
      let notice: Pick<Notice, "text" | "bubble" | "system"> | undefined;
      if (this.state.messages || this.state.reminders) {
        notice = {
          text: `安静时段收到${this.state.messages}条留言、${this.state.reminders}条提醒，可在贴心提醒查看。`,
          bubble: deferred.some((item) => item.bubble) || this.state.messages > 0,
          system: deferred.some((item) => item.system),
        };
        this.state.history = [...deferred.reverse(), ...this.state.history].slice(0, LIMIT);
        this.state.pending = this.state.pending.filter((item) => !item.deferred);
        this.state.messages = this.state.reminders = 0;
      } else notice = this.state.pending.shift();
      if (!notice) return;
      await this.save();
      this.nextAt = Date.now() + 5500;
      if (notice.bubble) this.show(notice.text);
      if (notice.system) await notifySystem("TwoGether 提醒", notice.text).catch(() => {});
    });
  }
}
