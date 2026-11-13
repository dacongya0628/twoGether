/** Built-in reminder kinds. */
export type ReminderPresetId = "water" | "rest" | "stretch";

export const REMINDER_WEEKDAYS = [
  { value: 1, label: "周一" },
  { value: 2, label: "周二" },
  { value: 3, label: "周三" },
  { value: 4, label: "周四" },
  { value: 5, label: "周五" },
  { value: 6, label: "周六" },
  { value: 0, label: "周日" },
];

export interface ReminderPreset {
  id: ReminderPresetId;
  label: string;
  text: string;
  enabled: boolean;
  /** Minutes between reminders. */
  intervalMin: number;
  weekdays: number[];
}

export interface CustomReminder {
  id: string;
  text: string;
  enabled: boolean;
  intervalMin: number;
  /** Local weekdays, using Date.getDay() (Sunday is 0). */
  weekdays: number[];
}

export interface ScheduledReminder {
  id: string;
  text: string;
  enabled: boolean;
  at: string;
  repeat: "once" | "weekly";
  weekdays: number[];
}

export interface ReminderSettings {
  /** Show pet speech bubble. */
  notifyBubble: boolean;
  /** Show OS / tray notification. */
  notifySystem: boolean;
  presets: ReminderPreset[];
  customs: CustomReminder[];
  scheduled: ScheduledReminder[];
}

export const DEFAULT_REMINDERS: ReminderSettings = {
  notifyBubble: true,
  notifySystem: true,
  presets: [
    {
      id: "water",
      label: "喝水",
      text: "咕嘟咕嘟～该补水啦，嘴巴干干的可不乖哦",
      enabled: false,
      intervalMin: 45,
      weekdays: REMINDER_WEEKDAYS.map((day) => day.value),
    },
    {
      id: "rest",
      label: "休息",
      text: "眼睛眨一眨，脖子扭一扭，休息一小会儿嘛～",
      enabled: false,
      intervalMin: 60,
      weekdays: REMINDER_WEEKDAYS.map((day) => day.value),
    },
    {
      id: "stretch",
      label: "起来活动",
      text: "坐太久啦！起来蹦两下，陪我活动活动好不好",
      enabled: false,
      intervalMin: 90,
      weekdays: REMINDER_WEEKDAYS.map((day) => day.value),
    },
  ],
  customs: [],
  scheduled: [],
};

/** Merge saved reminder settings with defaults. */
export function normalizeReminders(input?: Partial<ReminderSettings> | null): ReminderSettings {
  const base = DEFAULT_REMINDERS;
  if (!input) return structuredClone(base);

  const presets = base.presets.filter((preset) =>
    !input.presets || input.presets.some((item) => item.id === preset.id),
  ).map((preset) => {
    const saved = input.presets?.find((item) => item.id === preset.id);
    return {
      ...preset,
      label: saved?.label?.trim().slice(0, 20) || preset.label,
      text: saved?.text?.trim().slice(0, 40) || preset.text,
      enabled: saved?.enabled ?? preset.enabled,
      intervalMin: clampInterval(saved?.intervalMin ?? preset.intervalMin),
      weekdays: normalizeWeekdays(saved?.weekdays),
    };
  });

  const customs = (input.customs ?? [])
    .filter((item) => item && typeof item.text === "string")
    .map((item) => ({
      id: item.id || createReminderId(),
      text: item.text.trim().slice(0, 40),
      enabled: Boolean(item.enabled),
      intervalMin: clampInterval(item.intervalMin),
      weekdays: normalizeWeekdays(item.weekdays),
    }));

  const scheduled = (input.scheduled ?? [])
    .filter((item) => item && typeof item.text === "string" && Number.isFinite(Date.parse(item.at)))
    .map((item) => ({
      id: item.id || createReminderId(),
      text: item.text.trim().slice(0, 40),
      enabled: Boolean(item.enabled),
      at: item.at,
      repeat: item.repeat === "weekly" ? "weekly" as const : "once" as const,
      weekdays: normalizeWeekdays(item.weekdays),
    }));

  return {
    notifyBubble: input.notifyBubble ?? base.notifyBubble,
    notifySystem: input.notifySystem ?? base.notifySystem,
    presets,
    customs,
    scheduled,
  };
}

/** Preserve each reminder's own weekdays; old settings default to every day. */
function normalizeWeekdays(value: unknown): number[] {
  return REMINDER_WEEKDAYS.map((day) => day.value).filter((day) =>
    !Array.isArray(value) || value.includes(day),
  );
}

/** Find the next selected local weekday at the saved clock time, respecting its start date. */
export function nextScheduledAt(item: ScheduledReminder, now = Date.now()): number | null {
  const start = Date.parse(item.at);
  if (!item.enabled || !Number.isFinite(start)) return null;
  if (item.repeat !== "weekly") return start > now ? start : null;
  if (!item.weekdays.length) return null;
  const clock = new Date(start);
  const lowerBound = Math.max(start, now + 1);
  const first = new Date(lowerBound);
  for (let offset = 0; offset <= 7; offset += 1) {
    const candidate = new Date(first);
    candidate.setDate(first.getDate() + offset);
    candidate.setHours(clock.getHours(), clock.getMinutes(), 0, 0);
    if (candidate.getTime() >= lowerBound && item.weekdays.includes(candidate.getDay())) {
      return candidate.getTime();
    }
  }
  return null;
}

/** Clamp reminder interval to a usable range. */
export function clampInterval(value: unknown): number {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return 30;
  return Math.min(240, Math.max(1, n));
}

/** Create a short custom reminder id. */
export function createReminderId(): string {
  return `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}
