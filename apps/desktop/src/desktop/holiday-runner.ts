import { apiRequest } from "../api/client";
import { savePetState } from "./storage";
import {
  holidaysOn,
  normalizeHolidayRemote,
  splitHolidayGreetings,
  type CustomHoliday,
  type HolidayGreetingRemote,
  type HolidayGreetingSettings,
} from "./holidays";

type Enqueue = (text: string) => void | Promise<void>;

/** 拉取管理端下发的节日祝福配置；失败返回 null，保留已有配置。 */
export async function fetchHolidayRemote(): Promise<HolidayGreetingRemote | null> {
  const data = await apiRequest<unknown>("/content/holiday-greeting", { signal: AbortSignal.timeout(15_000) });
  if (!data || typeof data !== "object") return null;
  return normalizeHolidayRemote(data);
}

/** 每分钟检查一次本机日期与设定时间，命中的节日当天只祝福一次。 */
export class HolidayGreetingRunner {
  private timer?: number;
  private remote: HolidayGreetingRemote | null = null;
  private settings: HolidayGreetingSettings | null = null;
  private checking = false;

  constructor(private readonly enqueue: Enqueue) {}

  /** 应用最新本机设置并立即检查一次。 */
  start(settings: HolidayGreetingSettings, remote?: HolidayGreetingRemote | null) {
    this.settings = settings;
    if (remote !== undefined) this.remote = remote;
    this.stop();
    this.timer = window.setInterval(() => { void this.check().catch(() => {}); }, 60_000);
    void this.check().catch(() => {});
  }

  /** 更新管理端下发的远程配置（下一次检查生效）。 */
  setRemote(remote: HolidayGreetingRemote | null) {
    this.remote = remote;
  }

  stop() {
    if (this.timer !== undefined) window.clearInterval(this.timer);
    this.timer = undefined;
  }

  /** 按本机时间检查今天命中的节日；本机文案优先于远程配置，其次内置文案。 */
  async check(now = new Date()) {
    if (this.checking) return;
    const settings = this.settings;
    if (!settings?.enabled) return;
    const clock = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    if (clock < settings.time) return;

    const dateKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const overrides: Record<string, string[]> = {};
    for (const [id, text] of Object.entries(settings.greetings)) {
      const lines = splitHolidayGreetings(text);
      if (lines.length) overrides[id] = lines;
    }
    for (const [id, lines] of Object.entries(this.remote?.greetings ?? {})) {
      if (!overrides[id]?.length && lines.length) overrides[id] = lines;
    }
    const custom: CustomHoliday[] = [
      ...(this.remote?.customFestivals ?? []),
      ...settings.customFestivals.map((item) => ({
        id: item.id,
        name: item.name,
        date: item.date,
        greetings: splitHolidayGreetings(item.greeting),
      })),
    ];
    const hits = holidaysOn(now.getFullYear(), now.getMonth() + 1, now.getDate(), custom, overrides);
    if (!hits.length) return;

    this.checking = true;
    try {
      for (const hit of hits) {
        const key = `${dateKey}:${hit.id}`;
        if (settings.greetedKeys.includes(key)) continue;
        const text = hit.greetings[Math.floor(Math.random() * hit.greetings.length)];
        if (!text) continue;
        await this.enqueue(text);
        const next = { ...settings, greetedKeys: [...settings.greetedKeys, key].slice(-30) };
        this.settings = next;
        await savePetState({ holidayGreeting: next });
      }
    } finally {
      this.checking = false;
    }
  }
}
