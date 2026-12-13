/**
 * Decides WHICH notifications should go out and when. Delivery is the
 * NotificationProvider's job and is not connected yet, so today this only
 * feeds the in-app list; nothing is sent to a phone.
 */
import { addDays, type IsoDate } from "./dates";
import type { PushMessage } from "./integrations";
import type { Reminder } from "./types";

export interface NotificationPrefs {
  /** Morning digest time "HH:MM", local. */
  digestTime: string;
  /** Also notify at a reminder's own dueTime if it has one. */
  timedAlerts: boolean;
  quietStart: string; // "21:00"
  quietEnd: string; // "07:30"
  mutedKinds: Reminder["kind"][];
}

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
  digestTime: "08:00",
  timedAlerts: true,
  quietStart: "21:00",
  quietEnd: "07:30",
  mutedKinds: [],
};

export interface PlannedNotification {
  on: IsoDate;
  at: string; // HH:MM local
  tag: string;
  message: PushMessage;
  reminderIds: string[];
}

function inQuietHours(t: string, p: NotificationPrefs): boolean {
  return p.quietStart > p.quietEnd ? t >= p.quietStart || t < p.quietEnd : t >= p.quietStart && t < p.quietEnd;
}

export function planNotifications(reminders: Reminder[], today: IsoDate, prefs: NotificationPrefs = DEFAULT_NOTIFICATION_PREFS): PlannedNotification[] {
  const open = reminders.filter((r) => r.status === "open" && !prefs.mutedKinds.includes(r.kind));
  const surfacing = open.filter((r) => addDays(r.dueOn, -r.leadDays) <= today);
  const out: PlannedNotification[] = [];
  if (surfacing.length) {
    const overdue = surfacing.filter((r) => r.dueOn < today).length;
    out.push({
      on: today,
      at: inQuietHours(prefs.digestTime, prefs) ? prefs.quietEnd : prefs.digestTime,
      tag: `digest:${today}`,
      reminderIds: surfacing.map((r) => r.id),
      message: {
        title: "Checking it twice",
        body: `${surfacing.length} little thing${surfacing.length === 1 ? "" : "s"} to check twice today${overdue ? ` (${overdue} carried over)` : ""}`,
        url: "/reminders?view=today",
        tag: `digest:${today}`,
      },
    });
  }
  if (prefs.timedAlerts) {
    for (const r of open) {
      if (r.dueOn !== today || !r.dueTime || inQuietHours(r.dueTime, prefs)) continue;
      out.push({ on: today, at: r.dueTime, tag: `reminder:${r.id}`, reminderIds: [r.id], message: { title: r.title, body: "Due now", url: `/reminders/${r.id}`, tag: `reminder:${r.id}` } });
    }
  }
  return out;
}
