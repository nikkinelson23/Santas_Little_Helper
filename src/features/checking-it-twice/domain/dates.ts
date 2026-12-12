/**
 * Date-only helpers. Reminders are about calendar days in the user's own
 * time zone, so we pass plain "YYYY-MM-DD" strings around and only touch a
 * time zone when working out what "today" is for the user.
 */
export type IsoDate = string; // YYYY-MM-DD

const DAY_MS = 86_400_000;

export function parseIsoDate(d: IsoDate): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new Error(`Invalid date: ${d}`);
  const [y, m, day] = d.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, day));
  if (dt.getUTCMonth() !== m - 1) throw new Error(`Invalid date: ${d}`);
  return dt;
}

export function toIsoDate(dt: Date): IsoDate {
  return dt.toISOString().slice(0, 10);
}

export function addDays(d: IsoDate, n: number): IsoDate {
  return toIsoDate(new Date(parseIsoDate(d).getTime() + n * DAY_MS));
}

/** Adds calendar months, clamping to the last day of the month (Jan 31 + 1 month = Feb 28/29). */
export function addMonths(d: IsoDate, n: number): IsoDate {
  const dt = parseIsoDate(d);
  const y = dt.getUTCFullYear();
  const m = dt.getUTCMonth() + n;
  const day = dt.getUTCDate();
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return toIsoDate(new Date(Date.UTC(y, m, Math.min(day, last))));
}

/** b - a in whole days. */
export function diffDays(a: IsoDate, b: IsoDate): number {
  return Math.round((parseIsoDate(b).getTime() - parseIsoDate(a).getTime()) / DAY_MS);
}

export function maxDate(a: IsoDate, b: IsoDate): IsoDate {
  return a > b ? a : b;
}

export function isLeapYear(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

/**
 * Next date on or after `from` that falls on month/day. Feb 29 occasions are
 * observed on Feb 28 in non-leap years.
 */
export function nextAnnual(month: number, day: number, from: IsoDate): IsoDate {
  const fromYear = parseIsoDate(from).getUTCFullYear();
  for (let y = fromYear; y <= fromYear + 1; y++) {
    const dd = month === 2 && day === 29 && !isLeapYear(y) ? 28 : day;
    const candidate = `${y}-${String(month).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
    if (candidate >= from) return candidate;
  }
  throw new Error("unreachable");
}

/** Today's calendar date for an IANA time zone, e.g. "America/Los_Angeles". */
export function todayIn(timeZone: string, now: Date = new Date()): IsoDate {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** ISO weekday, 1 = Monday ... 7 = Sunday. */
export function isoWeekday(d: IsoDate): number {
  const w = parseIsoDate(d).getUTCDay();
  return w === 0 ? 7 : w;
}

/** Last day of the week containing `d`. weekStartsOn: 1 = Monday, 7 = Sunday. */
export function endOfWeek(d: IsoDate, weekStartsOn: 1 | 7 = 1): IsoDate {
  const wd = isoWeekday(d);
  const lastWd = weekStartsOn === 1 ? 7 : 6;
  const delta = (lastWd - wd + 7) % 7;
  return addDays(d, delta);
}

export function endOfMonth(d: IsoDate): IsoDate {
  const dt = parseIsoDate(d);
  return toIsoDate(new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)));
}

export function formatFriendly(d: IsoDate): string {
  return parseIsoDate(d).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
}
