/**
 * Today / This Week / This Month / Upcoming.
 *
 * The four views don't overlap, so counts add up and nothing shows twice:
 *  - Today: overdue, due today, or inside its lead time (e.g. a birthday in 5
 *    days with a 7-day lead shows here so you can buy the card in time).
 *  - This Week: due tomorrow through the end of this calendar week.
 *  - This Month: after this week through the end of this calendar month.
 *  - Upcoming: after this month, up to the horizon.
 * Items in Today because of lead time keep their real due date in `dueOn`.
 */
import { addDays, diffDays, endOfMonth, endOfWeek, type IsoDate } from "./dates";
import type { Reminder, ReminderSettings } from "./types";

export type ViewName = "today" | "week" | "month" | "upcoming";

export interface ViewItem {
  reminder: Reminder;
  /** Negative = overdue by N days, 0 = today, positive = in N days. */
  daysUntilDue: number;
  overdue: boolean;
  /** In Today only because its lead time started. */
  leadTimeActive: boolean;
}

export interface ReminderViews {
  today: ViewItem[];
  week: ViewItem[];
  month: ViewItem[];
  upcoming: ViewItem[];
  range: Record<ViewName, { from: IsoDate; to: IsoDate }>;
}

const PRIORITY_RANK = { high: 0, normal: 1, low: 2 } as const;

export function buildViews(reminders: Reminder[], today: IsoDate, settings: Pick<ReminderSettings, "weekStartsOn" | "horizonDays">): ReminderViews {
  const weekEnd = endOfWeek(today, settings.weekStartsOn);
  const monthEndRaw = endOfMonth(today);
  const monthEnd = monthEndRaw < weekEnd ? weekEnd : monthEndRaw;
  const horizon = addDays(today, settings.horizonDays);

  const views: ReminderViews = {
    today: [],
    week: [],
    month: [],
    upcoming: [],
    range: {
      today: { from: today, to: today },
      week: { from: addDays(today, 1), to: weekEnd },
      month: { from: addDays(weekEnd, 1), to: monthEnd },
      upcoming: { from: addDays(monthEnd, 1), to: horizon },
    },
  };

  for (const r of reminders) {
    if (r.status !== "open") continue;
    const d = diffDays(today, r.dueOn);
    const surfaceOn = addDays(r.dueOn, -Math.max(0, r.leadDays));
    const item: ViewItem = { reminder: r, daysUntilDue: d, overdue: d < 0, leadTimeActive: d > 0 && surfaceOn <= today };
    if (d <= 0 || item.leadTimeActive) views.today.push(item);
    else if (r.dueOn <= weekEnd) views.week.push(item);
    else if (r.dueOn <= monthEnd) views.month.push(item);
    else if (r.dueOn <= horizon) views.upcoming.push(item);
  }

  const sort = (a: ViewItem, b: ViewItem) =>
    a.reminder.dueOn.localeCompare(b.reminder.dueOn) ||
    PRIORITY_RANK[a.reminder.priority] - PRIORITY_RANK[b.reminder.priority] ||
    (a.reminder.dueTime ?? "99").localeCompare(b.reminder.dueTime ?? "99") ||
    a.reminder.title.localeCompare(b.reminder.title);
  // Today: overdue first, then due today, then lead-time heads-ups.
  views.today.sort((a, b) => Number(b.overdue) - Number(a.overdue) || Number(a.leadTimeActive) - Number(b.leadTimeActive) || sort(a, b));
  views.week.sort(sort);
  views.month.sort(sort);
  views.upcoming.sort(sort);
  return views;
}
