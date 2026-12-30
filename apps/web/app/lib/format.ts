import { beijingTime } from "@aihot/contracts/time";
import { useSyncExternalStore } from "react";
import { addDays, beijingDate, beijingWeekday, monthDay as engineMonthDay, monthDayEn, weekdayEn } from "@aihot/contracts/time";
import { translator, zh, type Locale } from "./i18n.ts";
import { useHydrated } from "./hydration.ts";

/**
 * "9月28日" / "Nov 28" of a calendar date (YYYY-MM-DD). A day of another year than `now` (Beijing) carries its year, so
 * an archived item is not read as this year's: "2019年2月19日", "Feb 19, 2019". The engine's monthDay does this only when given today.
 */
export function monthDay(date: string, now: number = Date.now(), locale: Locale = "en"): string {
  return locale === "en" ? monthDayEn(date, beijingDate(now)) : engineMonthDay(date, beijingDate(now));
}

/** A chronological list cut into days using the same clock as its times. */
export function byDay<T>(list: readonly T[], at: (entry: T) => string, date: (at: string) => string): Array<{ day: string; entries: T[] }> {
  const days: Array<{ day: string; entries: T[] }> = [];
  for (const entry of list) {
    const day = date(at(entry));
    const last = days.at(-1);
    if (last?.day === day) last.entries.push(entry);
    else days.push({ day, entries: [entry] });
  }
  return days;
}

/** "周六" / "Sat" of a calendar date (YYYY-MM-DD). */
export function weekdayShort(date: string, locale: Locale = "en"): string {
  return locale === "en" ? weekdayEn(date).slice(0, 3) : beijingWeekday(date).replace(zh("星期"), zh("周"));
}

/** "星期六" / "Saturday" of a calendar date (YYYY-MM-DD). */
export function weekdayLong(date: string, locale: Locale = "en"): string {
  return locale === "en" ? weekdayEn(date) : beijingWeekday(date);
}

/** "3 天前" / "3d ago" while that is under a month, else null: beside a full time, the date it would fall back to says nothing new. */
export function timeAgo(iso: string, now = Date.now(), locale: Locale = "en"): string | null {
  const t = translator(locale);
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return t("刚刚", "just now");
  const m = Math.round(s / 60);
  if (m < 60) return t(`${m} 分钟前`, `${m}m ago`);
  const h = Math.round(m / 60);
  if (h < 24) return t(`${h} 小时前`, `${h}h ago`);
  const d = Math.round(h / 24);
  return d < 30 ? t(`${d} 天前`, `${d}d ago`) : null;
}

type Instant = string | number | Date;

function displayClock(local: boolean) {
  function iso(at: Instant): string {
    const date = new Date(at);
    const offset = local ? date.getTimezoneOffset() * 60_000 : 0;
    return new Date(date.getTime() - offset).toISOString();
  }
  const date = (at: Instant) => iso(at).slice(0, 10);
  const time = (at: Instant) => iso(at).slice(11, 16);
  function dateLabel(at: Instant, locale: Locale = "en") {
    const format = locale === "en" ? monthDayEn : engineMonthDay;
    return format(date(at), date(Date.now()));
  }
  function monthDayTime(at: Instant, locale: Locale = "en") {
    return dateLabel(at, locale) + (locale === "en" ? ", " : " ") + time(at);
  }
  return {
    date,
    time,
    dateLabel,
    monthDayTime,
    fullDateTime: (at: Instant) => iso(at).slice(0, 16).replace("T", " "),
    relativeTime(at: string, now = Date.now(), locale: Locale = "en") {
      return timeAgo(at, now, locale) ?? date(at);
    },

  };
}

const utcClock = displayClock(false);
const localClock = displayClock(true);

/** Local calendar date YYYY-MM-DD in the reader's browser timezone (for client-side posters). */
export const localDate = localClock.date;

/** Local date + time with UTC offset in the reader's browser timezone (for client-side posters). */
export function localDateTimeStamp(at: Instant): string {
  const date = new Date(at);
  const offsetMin = -date.getTimezoneOffset();
  const sign = offsetMin >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMin);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  const tz = m ? `UTC${sign}${h}:${String(m).padStart(2, "0")}` : `UTC${sign}${h}`;
  return `${localClock.date(date)}  ${localClock.time(date)} ${tz}`;
}

/** Render a stable UTC value during SSR, then use the browser's system clock, including daylight saving. */
export function useLocalClock() {
  return useHydrated() ? localClock : utcClock;
}

function watchMidnight(refresh: () => void) {
  let timer: ReturnType<typeof setTimeout>;
  function schedule() {
    clearTimeout(timer);
    refresh();
    const now = new Date();
    const next = new Date(now);
    next.setHours(24, 0, 0, 0);
    timer = setTimeout(schedule, next.getTime() - now.getTime());
  }
  schedule();
  document.addEventListener("visibilitychange", schedule);
  return () => {
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", schedule);
  };
}

export function useReaderToday() {
  return useSyncExternalStore(watchMidnight, () => localClock.date(Date.now()), () => null);
}

export function readerDayLabel(day: string, today: string | null, locale: Locale) {
  const t = translator(locale);
  if (day === today) return t("今天", "Today");
  if (today && day === addDays(today, -1)) return t("昨天", "Yesterday");
  return t(engineMonthDay(day, today ?? undefined), monthDayEn(day, today ?? undefined));
}

/** A count as the page's language writes it: 1240 in Chinese, 1,240 in English. */
export function formatCount(n: number, locale: Locale = "en"): string {
  return locale === "en" ? n.toLocaleString("en-US") : String(n);
}

export function monthDayTime(iso: string, locale: Locale = "en"): string {
  const date = monthDay(beijingDate(iso), undefined, locale);
  return locale === "en" ? `${date}, ${beijingTime(iso)}` : `${date} ${beijingTime(iso)}`;
}
