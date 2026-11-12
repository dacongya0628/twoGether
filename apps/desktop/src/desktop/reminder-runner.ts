import { notifySystem } from "./notify";
import type { ReminderSettings } from "./reminders";

type FireHandler = (text: string) => void;

/** Interval-based reminder scheduler running inside the pet window. */
export class ReminderRunner {
  private timers: number[] = [];
  private onBubble: FireHandler;

  constructor(onBubble: FireHandler) {
    this.onBubble = onBubble;
  }

  /** Replace schedule from latest settings. */
  restart(settings: ReminderSettings) {
    this.stop();
    if (!settings.notifyBubble && !settings.notifySystem) return;

    const jobs: Array<{ text: string; intervalMin: number; weekdays?: number[] }> = [];
    for (const preset of settings.presets) {
      if (preset.enabled && preset.intervalMin > 0) {
        jobs.push({ text: preset.text, intervalMin: preset.intervalMin });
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
      const at = Date.parse(item.at);
      if (item.enabled && item.text && at > Date.now()) {
        this.scheduleOnce(settings, item.text, at);
      }
    }
  }

  /** Wait in bounded chunks; a missed time is never replayed after a restart. */
  private scheduleOnce(settings: ReminderSettings, text: string, at: number) {
    const wait = () => {
      const remaining = at - Date.now();
      if (remaining <= 0) {
        if (Date.now() - at < 60_000) void this.fire(settings, text);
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
    if (settings.notifyBubble) this.onBubble(text);
    if (settings.notifySystem) {
      await notifySystem("TwoGether 提醒", text);
    }
  }
}
