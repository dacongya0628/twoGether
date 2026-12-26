/**
 * 桌面端节假日祝福：农历换算、内置节日表、本机设置规范化与远程配置类型。
 * 农历与节日算法与 `packages/shared/src/holidays.ts` 同源（桌面端不依赖 shared）。
 */

/** 内置节日（公历固定日期或农历日期；农历 day=0 表示腊月最后一天，即除夕）。 */
export interface BuiltinHoliday {
  id: string;
  name: string;
  kind: "solar" | "lunar";
  month: number;
  day: number;
  greetings: string[];
}

/** 自定义节日（公历 MM-DD，每年重复）。 */
export interface CustomHoliday {
  id: string;
  name: string;
  /** 公历 MM-DD。 */
  date: string;
  greetings: string[];
}

/** 当天命中的节日及其可用祝福语。 */
export interface HolidayHit {
  id: string;
  name: string;
  greetings: string[];
}

/** 管理端下发的节日祝福配置。 */
export interface HolidayGreetingRemote {
  enabled: boolean;
  time: string;
  greetings: Record<string, string[]>;
  customFestivals: CustomHoliday[];
}

/** 本机自定义节日设置。 */
export interface LocalHoliday {
  id: string;
  name: string;
  /** 公历 MM-DD。 */
  date: string;
  /** 祝福语，每行一条；留空使用通用祝福。 */
  greeting: string;
}

/** 本机节日祝福设置（保存在 pet-settings 中）。 */
export interface HolidayGreetingSettings {
  enabled: boolean;
  /** 本机时间 HH:mm。 */
  time: string;
  /** 内置节日 id -> 本机自定义祝福语（每行一条，留空跟随管理端 / 内置）。 */
  greetings: Record<string, string>;
  customFestivals: LocalHoliday[];
  /** 已祝福过的 `YYYY-MM-DD:节日id`，用于当天只祝福一次。 */
  greetedKeys: string[];
}

export const DEFAULT_HOLIDAY_TIME = "09:00";
export const MAX_HOLIDAY_GREETING_LINES = 10;
export const MAX_HOLIDAY_GREETING_LENGTH = 60;
export const MAX_CUSTOM_HOLIDAYS = 20;
export const HOLIDAY_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export const HOLIDAY_DATE_RE = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
export const HOLIDAY_ID_RE = /^[a-z0-9_-]{1,40}$/;

export const DEFAULT_HOLIDAY_GREETING: HolidayGreetingSettings = {
  enabled: true,
  time: DEFAULT_HOLIDAY_TIME,
  greetings: {},
  customFestivals: [],
  greetedKeys: [],
};

export const BUILTIN_HOLIDAYS: BuiltinHoliday[] = [
  { id: "new_year", name: "元旦", kind: "solar", month: 1, day: 1, greetings: ["新年快乐！新的一年也要一起加油哦～", "元旦快乐，新年的第一份祝福送给你！"] },
  { id: "valentine", name: "情人节", kind: "solar", month: 2, day: 14, greetings: ["情人节快乐，今天也要甜甜蜜蜜的～", "情人节快乐！有你在的每一天都很甜。"] },
  { id: "womens_day", name: "妇女节", kind: "solar", month: 3, day: 8, greetings: ["女神节快乐！今天也要好好宠爱自己哦～"] },
  { id: "april_fools", name: "愚人节", kind: "solar", month: 4, day: 1, greetings: ["愚人节快乐！不过喜欢你是真的哦～"] },
  { id: "labor_day", name: "劳动节", kind: "solar", month: 5, day: 1, greetings: ["劳动节快乐！辛苦啦，今天好好休息一下吧～"] },
  { id: "love_day", name: "520", kind: "solar", month: 5, day: 20, greetings: ["520快乐！我爱你，比昨天多一点～", "520，想对你说：遇见你真好。"] },
  { id: "childrens_day", name: "儿童节", kind: "solar", month: 6, day: 1, greetings: ["儿童节快乐！愿你永远保持童心，天天开心～"] },
  { id: "teachers_day", name: "教师节", kind: "solar", month: 9, day: 10, greetings: ["教师节快乐！感谢你的耐心与付出～"] },
  { id: "national_day", name: "国庆节", kind: "solar", month: 10, day: 1, greetings: ["国庆节快乐！假期好好放松，也要记得想我哦～"] },
  { id: "christmas_eve", name: "平安夜", kind: "solar", month: 12, day: 24, greetings: ["平安夜快乐！今晚记得吃个苹果，平平安安～"] },
  { id: "christmas", name: "圣诞节", kind: "solar", month: 12, day: 25, greetings: ["圣诞快乐！愿你的愿望都能实现～"] },
  { id: "spring_festival", name: "春节", kind: "lunar", month: 1, day: 1, greetings: ["春节快乐！新年大吉，万事顺意～", "新春快乐！新的一年也要开开心心、健健康康的。"] },
  { id: "lantern_festival", name: "元宵节", kind: "lunar", month: 1, day: 15, greetings: ["元宵节快乐！记得吃汤圆，团团圆圆～"] },
  { id: "dragon_boat", name: "端午节", kind: "lunar", month: 5, day: 5, greetings: ["端午节快乐！记得吃粽子，愿你安康～"] },
  { id: "qixi", name: "七夕", kind: "lunar", month: 7, day: 7, greetings: ["七夕快乐！今天也要甜甜的～", "七夕快乐，愿我们一直在一起。"] },
  { id: "mid_autumn", name: "中秋节", kind: "lunar", month: 8, day: 15, greetings: ["中秋节快乐！月圆人团圆，记得吃月饼～"] },
  { id: "double_ninth", name: "重阳节", kind: "lunar", month: 9, day: 9, greetings: ["重阳节快乐！记得给家人打个电话，也要照顾好自己～"] },
  { id: "laba", name: "腊八节", kind: "lunar", month: 12, day: 8, greetings: ["腊八节快乐！喝碗腊八粥，暖暖和和的～"] },
  { id: "new_year_eve", name: "除夕", kind: "lunar", month: 12, day: 0, greetings: ["除夕快乐！辞旧迎新，新年也要一起走下去～", "除夕夜快乐！今晚记得守岁，新年见～"] },
];

/** 农历 1900–2100 年大小月与闰月信息表。 */
const LUNAR_INFO = [
  0x04bd8, 0x04ae0, 0x0a570, 0x054d5, 0x0d260, 0x0d950, 0x16554, 0x056a0, 0x09ad0, 0x055d2,
  0x04ae0, 0x0a5b6, 0x0a4d0, 0x0d250, 0x1d255, 0x0b540, 0x0d6a0, 0x0ada2, 0x095b0, 0x14977,
  0x04970, 0x0a4b0, 0x0b4b5, 0x06a50, 0x06d40, 0x1ab54, 0x02b60, 0x09570, 0x052f2, 0x04970,
  0x06566, 0x0d4a0, 0x0ea50, 0x06e95, 0x05ad0, 0x02b60, 0x186e3, 0x092e0, 0x1c8d7, 0x0c950,
  0x0d4a0, 0x1d8a6, 0x0b550, 0x056a0, 0x1a5b4, 0x025d0, 0x092d0, 0x0d2b2, 0x0a950, 0x0b557,
  0x06ca0, 0x0b550, 0x15355, 0x04da0, 0x0a5b0, 0x14573, 0x052b0, 0x0a9a8, 0x0e950, 0x06aa0,
  0x0aea6, 0x0ab50, 0x04b60, 0x0aae4, 0x0a570, 0x05260, 0x0f263, 0x0d950, 0x05b57, 0x056a0,
  0x096d0, 0x04dd5, 0x04ad0, 0x0a4d0, 0x0d4d4, 0x0d250, 0x0d558, 0x0b540, 0x0b6a0, 0x195a6,
  0x095b0, 0x049b0, 0x0a974, 0x0a4b0, 0x0b27a, 0x06a50, 0x06d40, 0x0af46, 0x0ab60, 0x09570,
  0x04af5, 0x04970, 0x064b0, 0x074a3, 0x0ea50, 0x06b58, 0x05ac0, 0x0ab60, 0x096d5, 0x092e0,
  0x0c960, 0x0d954, 0x0d4a0, 0x0da50, 0x07552, 0x056a0, 0x0abb7, 0x025d0, 0x092d0, 0x0cab5,
  0x0a950, 0x0b4a0, 0x0baa4, 0x0ad50, 0x055d9, 0x04ba0, 0x0a5b0, 0x15176, 0x052b0, 0x0a930,
  0x07954, 0x06aa0, 0x0ad50, 0x05b52, 0x04b60, 0x0a6e6, 0x0a4e0, 0x0d260, 0x0ea65, 0x0d530,
  0x05aa0, 0x076a3, 0x096d0, 0x04afb, 0x04ad0, 0x0a4d0, 0x1d0b6, 0x0d250, 0x0d520, 0x0dd45,
  0x0b5a0, 0x056d0, 0x055b2, 0x049b0, 0x0a577, 0x0a4b0, 0x0aa50, 0x1b255, 0x06d20, 0x0ada0,
  0x14b63, 0x09370, 0x049f8, 0x04970, 0x064b0, 0x168a6, 0x0ea50, 0x06b20, 0x1a6c4, 0x0aae0,
  0x092e0, 0x0d2e3, 0x0c960, 0x0d557, 0x0d4a0, 0x0da50, 0x05d55, 0x056a0, 0x0a6d0, 0x055d4,
  0x052d0, 0x0a9b8, 0x0a950, 0x0b4a0, 0x0b6a6, 0x0ad50, 0x055a0, 0x0aba4, 0x0a5b0, 0x052b0,
  0x0b273, 0x06930, 0x07337, 0x06aa0, 0x0ad50, 0x14b55, 0x04b60, 0x0a570, 0x054e4, 0x0d160,
  0x0e968, 0x0d520, 0x0daa0, 0x16aa6, 0x056d0, 0x04ae0, 0x0a9d4, 0x0a2d0, 0x0d150, 0x0f252,
  0x0d520,
];

/** 某农历年的闰月月份（0 表示无闰月）。 */
function leapMonth(year: number): number {
  return LUNAR_INFO[year - 1900] & 0xf;
}

/** 某农历年闰月的天数。 */
function leapDays(year: number): number {
  return leapMonth(year) ? (LUNAR_INFO[year - 1900] & 0x10000 ? 30 : 29) : 0;
}

/** 某农历年某月（非闰月）的天数。 */
function monthDays(year: number, month: number): number {
  return LUNAR_INFO[year - 1900] & (0x10000 >> month) ? 30 : 29;
}

/** 某农历年的总天数。 */
function yearDays(year: number): number {
  let sum = 348;
  for (let i = 0x8000; i > 0x8; i >>= 1) sum += LUNAR_INFO[year - 1900] & i ? 1 : 0;
  return sum + leapDays(year);
}

/** 公历转农历（按 UTC 日期计算，不受本机时区影响）；超出 1900–2100 返回 null。 */
export function solarToLunar(year: number, month: number, day: number): { year: number; month: number; day: number; leap: boolean } | null {
  if (year < 1900 || year > 2100) return null;
  let offset = Math.round((Date.UTC(year, month - 1, day) - Date.UTC(1900, 0, 31)) / 86400000);
  if (offset < 0) return null;
  let i: number;
  let temp = 0;
  for (i = 1900; i < 2101 && offset > 0; i += 1) {
    temp = yearDays(i);
    offset -= temp;
  }
  if (offset < 0) {
    offset += temp;
    i -= 1;
  }
  const lunarYear = i;
  const leap = leapMonth(lunarYear);
  let isLeap = false;
  let m: number;
  for (m = 1; m < 13 && offset > 0; m += 1) {
    if (leap > 0 && m === leap + 1 && !isLeap) {
      m -= 1;
      isLeap = true;
      temp = leapDays(lunarYear);
    } else temp = monthDays(lunarYear, m);
    if (isLeap && m === leap + 1) isLeap = false;
    offset -= temp;
  }
  if (offset === 0 && leap > 0 && m === leap + 1) {
    if (isLeap) isLeap = false;
    else {
      isLeap = true;
      m -= 1;
    }
  }
  if (offset < 0) {
    offset += temp;
    m -= 1;
  }
  return { year: lunarYear, month: m, day: offset + 1, leap: isLeap };
}

/** 把多行文本拆成祝福语列表（过滤空行并限制条数与长度）。 */
export function splitHolidayGreetings(value: unknown): string[] {
  const lines = Array.isArray(value) ? value : typeof value === "string" ? value.split(/\r?\n/) : [];
  return lines
    .filter((line): line is string => typeof line === "string")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, MAX_HOLIDAY_GREETING_LINES)
    .map((line) => line.slice(0, MAX_HOLIDAY_GREETING_LENGTH));
}

/** 规范化管理端下发的节日祝福配置（非法项丢弃，读取容错）。 */
export function normalizeHolidayRemote(input: unknown): HolidayGreetingRemote {
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const greetings: Record<string, string[]> = {};
  if (raw.greetings && typeof raw.greetings === "object" && !Array.isArray(raw.greetings)) {
    for (const [id, value] of Object.entries(raw.greetings as Record<string, unknown>)) {
      if (!HOLIDAY_ID_RE.test(id)) continue;
      const lines = splitHolidayGreetings(value);
      if (lines.length) greetings[id] = lines;
    }
  }
  const customFestivals: CustomHoliday[] = [];
  if (Array.isArray(raw.customFestivals)) {
    for (const item of raw.customFestivals) {
      if (!item || typeof item !== "object") continue;
      const { id, name, date, greetings: lines } = item as Record<string, unknown>;
      if (typeof id !== "string" || !HOLIDAY_ID_RE.test(id)) continue;
      if (typeof name !== "string" || !name.trim()) continue;
      if (typeof date !== "string" || !HOLIDAY_DATE_RE.test(date)) continue;
      customFestivals.push({ id, name: name.trim().slice(0, 20), date, greetings: splitHolidayGreetings(lines) });
      if (customFestivals.length >= MAX_CUSTOM_HOLIDAYS) break;
    }
  }
  return {
    enabled: raw.enabled === true,
    time: typeof raw.time === "string" && HOLIDAY_TIME_RE.test(raw.time) ? raw.time : DEFAULT_HOLIDAY_TIME,
    greetings,
    customFestivals,
  };
}

/** 返回指定公历日期命中的节日（内置公历 / 农历、自定义节日），覆盖文案优先于内置文案。 */
export function holidaysOn(
  year: number,
  month: number,
  day: number,
  custom: CustomHoliday[] = [],
  overrides: Record<string, string[]> = {},
): HolidayHit[] {
  const hits: HolidayHit[] = [];
  const lunar = solarToLunar(year, month, day);
  const date = `${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  for (const holiday of BUILTIN_HOLIDAYS) {
    let matched = false;
    if (holiday.kind === "solar") matched = holiday.month === month && holiday.day === day;
    else if (lunar && !lunar.leap) {
      if (holiday.day === 0) matched = holiday.month === 12 && lunar.month === 12 && lunar.day === monthDays(lunar.year, 12);
      else matched = holiday.month === lunar.month && holiday.day === lunar.day;
    }
    if (!matched) continue;
    const override = splitHolidayGreetings(overrides[holiday.id]);
    hits.push({ id: holiday.id, name: holiday.name, greetings: override.length ? override : holiday.greetings });
  }
  for (const item of custom) {
    if (item.date !== date) continue;
    const lines = splitHolidayGreetings(item.greetings);
    hits.push({ id: item.id, name: item.name, greetings: lines.length ? lines : [`今天是${item.name}，要开开心心的哦～`] });
  }
  return hits;
}

/** 生成一个本机自定义节日 id。 */
export function createLocalHolidayId(): string {
  return `local_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

/** 规范化本机节日祝福设置（兼容旧设置缺少字段）。 */
export function normalizeHolidayGreeting(input?: Partial<HolidayGreetingSettings> | null): HolidayGreetingSettings {
  const greetings: Record<string, string> = {};
  for (const holiday of BUILTIN_HOLIDAYS) {
    const saved = input?.greetings?.[holiday.id];
    greetings[holiday.id] = typeof saved === "string" ? saved.slice(0, 600) : "";
  }
  for (const [id, value] of Object.entries(input?.greetings ?? {})) {
    if (id in greetings || !HOLIDAY_ID_RE.test(id) || typeof value !== "string") continue;
    greetings[id] = value.slice(0, 600);
  }
  const customFestivals = (Array.isArray(input?.customFestivals) ? input.customFestivals : [])
    .filter((item) => item && typeof item.name === "string" && item.name.trim() && typeof item.date === "string" && HOLIDAY_DATE_RE.test(item.date))
    .slice(0, MAX_CUSTOM_HOLIDAYS)
    .map((item) => ({
      id: typeof item.id === "string" && HOLIDAY_ID_RE.test(item.id) ? item.id : createLocalHolidayId(),
      name: item.name.trim().slice(0, 20),
      date: item.date,
      greeting: typeof item.greeting === "string" ? item.greeting.slice(0, 600) : "",
    }));
  const greetedKeys = (Array.isArray(input?.greetedKeys) ? input.greetedKeys : [])
    .filter((key): key is string => typeof key === "string" && key.length <= 60)
    .slice(-30);
  return {
    enabled: input?.enabled !== false,
    time: typeof input?.time === "string" && HOLIDAY_TIME_RE.test(input.time) ? input.time : DEFAULT_HOLIDAY_TIME,
    greetings,
    customFestivals,
    greetedKeys,
  };
}
