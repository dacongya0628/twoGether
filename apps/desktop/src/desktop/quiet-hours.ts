export interface QuietHours {
  enabled: boolean;
  start: string;
  end: string;
}

export const DEFAULT_QUIET_HOURS: QuietHours = { enabled: false, start: "22:00", end: "08:00" };
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Keep old settings usable and reject incomplete clock values. */
export function normalizeQuietHours(value?: Partial<QuietHours> | null): QuietHours {
  return {
    enabled: value?.enabled === true,
    start: typeof value?.start === "string" && CLOCK.test(value.start) ? value.start : DEFAULT_QUIET_HOURS.start,
    end: typeof value?.end === "string" && CLOCK.test(value.end) ? value.end : DEFAULT_QUIET_HOURS.end,
  };
}

/** Evaluate local clock ranges, including overnight and explicitly all-day schedules. */
export function isQuietTime(settings: QuietHours, now = new Date()): boolean {
  if (!settings.enabled) return false;
  const clock = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  if (settings.start === settings.end) return true;
  return settings.start < settings.end
    ? clock >= settings.start && clock < settings.end
    : clock >= settings.start || clock < settings.end;
}
