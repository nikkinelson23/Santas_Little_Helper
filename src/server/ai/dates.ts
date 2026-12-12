/** Calendar-date helpers. All dates are plain YYYY-MM-DD in the user's time zone. */

export function todayIn(timeZone: string, now: Date = new Date()): string {
  // en-CA formats as YYYY-MM-DD
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

function toUtc(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}
function fromUtc(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function isIsoDate(s: string | null | undefined): s is string {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  return fromUtc(toUtc(s)) === s;
}

export function addDays(iso: string, days: number): string {
  const d = toUtc(iso);
  d.setUTCDate(d.getUTCDate() + days);
  return fromUtc(d);
}

export function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((toUtc(toIso).getTime() - toUtc(fromIso).getTime()) / 86_400_000);
}

/** 0 = Monday ... 6 = Sunday */
export function weekdayIndex(iso: string): number {
  return (toUtc(iso).getUTCDay() + 6) % 7;
}

/** Next date (on or after `from`) a recurring month/day falls on. Feb 29 falls on Feb 28 in other years. */
export function nextOccurrence(month: number, day: number, from: string): string {
  const year = Number(from.slice(0, 4));
  for (const y of [year, year + 1]) {
    const isLeap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    const d = month === 2 && day === 29 && !isLeap ? 28 : day;
    const iso = `${y}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    if (iso >= from) return iso;
  }
  throw new Error("unreachable");
}

export type RelativeRange = "today" | "this_week" | "next_week" | "next_7_days" | "next_30_days" | "this_month" | "next_month";

/** Inclusive [start, end] for a named range. Weeks run Monday to Sunday. */
export function resolveRange(range: RelativeRange, today: string): { start: string; end: string } {
  const monday = addDays(today, -weekdayIndex(today));
  const [y, m] = today.split("-").map(Number);
  const monthStart = (yy: number, mm: number) => `${yy}-${String(mm).padStart(2, "0")}-01`;
  switch (range) {
    case "today":
      return { start: today, end: today };
    case "this_week":
      return { start: today, end: addDays(monday, 6) };
    case "next_week":
      return { start: addDays(monday, 7), end: addDays(monday, 13) };
    case "next_7_days":
      return { start: today, end: addDays(today, 7) };
    case "next_30_days":
      return { start: today, end: addDays(today, 30) };
    case "this_month": {
      const next = m === 12 ? monthStart(y + 1, 1) : monthStart(y, m + 1);
      return { start: today, end: addDays(next, -1) };
    }
    case "next_month": {
      const start = m === 12 ? monthStart(y + 1, 1) : monthStart(y, m + 1);
      const [sy, sm] = start.split("-").map(Number);
      const after = sm === 12 ? monthStart(sy + 1, 1) : monthStart(sy, sm + 1);
      return { start, end: addDays(after, -1) };
    }
  }
}

const NUMBER_WORDS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, couple: 2, few: 3 };

/**
 * Deterministically resolves simple offsets like "in two weeks", "in 3 days",
 * "next month", "tomorrow" relative to `base`. Returns null for anything vaguer,
 * so the caller can mark the date as approximate.
 */
export function resolveOffsetPhrase(phrase: string, base: string): string | null {
  const p = phrase.toLowerCase().trim();
  if (/\btomorrow\b/.test(p)) return addDays(base, 1);
  if (/\btoday\b/.test(p)) return base;
  const m = p.match(/\b(?:in|within|after)\s+(?:a\s+)?(\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten|couple|few)(?:\s+of)?\s+(day|week|month)s?\b/);
  if (m) {
    const n = /^\d+$/.test(m[1]) ? Number(m[1]) : NUMBER_WORDS[m[1]];
    if (m[2] === "day") return addDays(base, n);
    if (m[2] === "week") return addDays(base, 7 * n);
    const d = toUtc(base);
    d.setUTCMonth(d.getUTCMonth() + n);
    return fromUtc(d);
  }
  if (/\bnext month\b/.test(p)) return resolveOffsetPhrase("in 1 month", base);
  return null;
}

/** Phrases that name a span or a guess rather than one day. */
export function isVagueDatePhrase(phrase: string | null | undefined): boolean {
  if (!phrase) return false;
  return /\b(weekend|soon|sometime|around|early|late|mid|end of|beginning of|next week|this week|later|maybe|probably|or so)\b/i.test(phrase);
}

export function formatMonthDay(month: number, day: number): string {
  return new Date(Date.UTC(2000, month - 1, day)).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
}

const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

/**
 * Broader resolver for spoken dates, used by the free (no-AI) organizer.
 * Handles offsets ("in two weeks"), weekdays ("Friday", "next Friday"),
 * weekends and "next week". Returns null when it can't tell.
 */
export function resolveDatePhrase(phrase: string, base: string): string | null {
  const exact = resolveOffsetPhrase(phrase, base);
  if (exact) return exact;
  const p = phrase.toLowerCase();
  const monday = addDays(base, -weekdayIndex(base));
  if (/\bnext weekend\b/.test(p)) return addDays(monday, 12);
  if (/\bthis weekend\b/.test(p)) return weekdayIndex(base) >= 5 ? base : addDays(monday, 5);
  if (/\bnext week\b/.test(p)) return addDays(monday, 7);
  const wd = WEEKDAYS.findIndex((d) => new RegExp(`\\b${d}\\b`).test(p));
  if (wd >= 0) {
    if (/\bnext\s+\w+day\b/.test(p)) return addDays(monday, 7 + wd);
    const diff = (wd - weekdayIndex(base) + 7) % 7 || 7;
    return addDays(base, diff);
  }
  return null;
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONTH_RE = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";

/** Finds "January 15", "Jan 15th", "15th of January" or "1/15" in text. */
export function findMonthDay(text: string): { month: number; day: number; year?: number } | null {
  const t = text.toLowerCase();
  const toMonth = (m: string) => MONTHS.findIndex((x) => x.startsWith(m.slice(0, 3))) + 1;
  let m = t.match(new RegExp(`\\b${MONTH_RE}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\b`));
  if (m) return { month: toMonth(m[1]), day: Number(m[2]), year: m[3] ? Number(m[3]) : undefined };
  m = t.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+of\\s+${MONTH_RE}\\b`));
  if (m) return { month: toMonth(m[2]), day: Number(m[1]) };
  m = t.match(/\b(\d{1,2})\/(\d{1,2})\b/);
  if (m && Number(m[1]) <= 12) return { month: Number(m[1]), day: Number(m[2]) };
  return null;
}
