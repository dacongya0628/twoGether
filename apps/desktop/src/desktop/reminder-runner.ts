import { notifySystem } from "./notify";
import { nextScheduledAt, type ReminderSettings, type ScheduledReminder } from "./reminders";

type FireHandler = (text: string, settings: ReminderSettings) => void | Promise<void>;

/** Interval-based reminder scheduler running inside the pet window. */
export class ReminderRunner {
  private timers: number[] = [];
  private onBubble: FireHandler;

  constructor(onBubble: FireHandler, private readonly queued = false) {
    this.onBubble = onBubble;
  }

  /** Replace schedule from latest settings. */
  restart(settings: ReminderSettings) {
    this.stop();
    if (!settings.notifyBubble && !settings.notifySystem) return;

    const jobs: Array<{ text: string; intervalMin: number; weekdays?: number[] }> = [];
    for (const preset of settings.presets) {
      if (preset.enabled && preset.intervalMin > 0) {
        jobs.push({ text: preset.text, intervalMin: preset.intervalMin, weekdays: preset.weekdays });
      }
    }
    for (const custom of settings.customs) {
      if (custom.enabled && custom.text && custom.intervalMin > 0) {
        jobs.push({ text: custom.text, intervalMin: custom.intervalMin, weekdays: custom.weekdays });
      }
    }

    for (const job of jobs) {
      const ms = job.intervalMin * 60 * 1000;
      const timer = window.setInterval(() => {
        if (job.weekdays && !job.weekdays.includes(new Date().getDay())) return;
        void this.fire(settings, job.text);
      }, ms);
      this.timers.push(timer);
    }

    for (const item of settings.scheduled) {
      if (item.enabled && item.text) {
        this.scheduleReminder(settings, item);
      }
    }
  }

  /** Schedule each weekly occurrence using local dates so daylight-saving changes keep its clock time. */
  private scheduleReminder(settings: ReminderSettings, item: ScheduledReminder) {
    let at = nextScheduledAt(item);
    if (at === null) return;
    const wait = () => {
      if (at === null) return;
      const remaining = at - Date.now();
      if (remaining <= 0) {
        if (Date.now() - at < 60_000) void this.fire(settings, item.text);
        at = item.repeat === "weekly" ? nextScheduledAt(item) : null;
        if (at !== null) wait();
        return;
      }
      this.timers.push(window.setTimeout(wait, Math.min(remaining, 2_147_483_647)));
    };
    wait();
  }

  stop() {
    for (const timer of this.timers) window.clearInterval(timer);
    this.timers = [];
  }

  private async fire(settings: ReminderSettings, text: string) {
    if (this.queued) {
      await this.onBubble(text, settings);
      return;
    }
    if (settings.notifyBubble) this.onBubble(text, settings);
    if (settings.notifySystem) {
      await notifySystem("TwoGether 提醒", text);
    }
  }
}
