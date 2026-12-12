/**
 * What the user can do to a reminder: complete, reschedule (incl. snooze
 * presets), dismiss, reopen, customize. Each returns the new reminder plus an
 * audit event; persistence is the caller's job. Pure, so easy to test.
 */
import { addDays, endOfWeek, isoWeekday, type IsoDate } from "./dates";
import type { Priority, Reminder, ReminderEvent, ReminderKind } from "./types";

export class ReminderActionError extends Error {}

type EventDraft = Omit<ReminderEvent, "id" | "reminderId">;

export interface ActionResult {
  reminder: Reminder;
  event: EventDraft;
  /** Ask the caller to log an interaction (keeps "last connected" honest). */
  logInteraction?: { contactId?: string | null; officeId?: string | null; kind: string; occurredOn: IsoDate };
  /** Ask the caller to re-run the engine (next check-in, etc.). */
  regenerate?: boolean;
}

const CONNECT_KINDS: ReminderKind[] = ["reconnect", "check_in", "office_visit"];

function requireOpen(r: Reminder, verb: string) {
  if (r.status !== "open") throw new ReminderActionError(`Can't ${verb} a reminder that is ${r.status}`);
}

export function completeReminder(r: Reminder, opts: { now: string; today: IsoDate; note?: string; logInteraction?: boolean }): ActionResult {
  requireOpen(r, "complete");
  const reminder: Reminder = { ...r, status: "completed", completedAt: opts.now };
  // Completing "reconnect with X" or a check-in means you connected, unless the user says otherwise.
  const shouldLog = opts.logInteraction ?? CONNECT_KINDS.includes(r.kind);
  return {
    reminder,
    event: { action: "completed", at: opts.now, detail: opts.note ? { note: opts.note } : undefined },
    logInteraction:
      shouldLog && (r.contactId || r.officeId)
        ? { contactId: r.contactId, officeId: r.officeId, kind: r.kind === "office_visit" ? "visit" : "check_in", occurredOn: opts.today }
        : undefined,
    regenerate: true,
  };
}

export type SnoozePreset = "later_today" | "tomorrow" | "this_weekend" | "next_week" | "in_a_month";

export function snoozeDate(preset: SnoozePreset, today: IsoDate): IsoDate {
  switch (preset) {
    case "later_today":
      return today;
    case "tomorrow":
      return addDays(today, 1);
    case "this_weekend": {
      const wd = isoWeekday(today);
      return wd >= 6 ? addDays(today, 1) : addDays(today, 6 - wd);
    }
    case "next_week":
      return addDays(endOfWeek(today, 1), 1); // next Monday
    case "in_a_month":
      return addDays(today, 30);
  }
}

export function rescheduleReminder(r: Reminder, opts: { now: string; today: IsoDate; dueOn: IsoDate; dueTime?: string | null; reason?: string }): ActionResult {
  requireOpen(r, "reschedule");
  if (opts.dueOn < opts.today) throw new ReminderActionError("Pick today or a later date");
  if (opts.dueTime != null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(opts.dueTime)) throw new ReminderActionError("Time must be HH:MM");
  const reminder: Reminder = {
    ...r,
    dueOn: opts.dueOn,
    dueTime: opts.dueTime === undefined ? r.dueTime : opts.dueTime,
    originalDueOn: r.originalDueOn ?? r.dueOn,
    // A rescheduled reminder surfaces on its new date, not N days earlier.
    leadDays: 0,
  };
  return { reminder, event: { action: "rescheduled", at: opts.now, detail: { from: r.dueOn, to: opts.dueOn, reason: opts.reason } } };
}

export function dismissReminder(r: Reminder, opts: { now: string; reason?: string }): ActionResult {
  requireOpen(r, "dismiss");
  return {
    reminder: { ...r, status: "dismissed", dismissedAt: opts.now, dismissReason: opts.reason ?? null },
    event: { action: "dismissed", at: opts.now, detail: opts.reason ? { reason: opts.reason } : undefined },
    regenerate: r.kind === "check_in",
  };
}

export function reopenReminder(r: Reminder, opts: { now: string }): ActionResult {
  if (r.status === "open") throw new ReminderActionError("Already open");
  return {
    reminder: { ...r, status: "open", completedAt: null, dismissedAt: null, dismissReason: null },
    event: { action: "reopened", at: opts.now },
  };
}

export interface ReminderCustomization {
  title?: string;
  notes?: string | null;
  leadDays?: number;
  priority?: Priority;
  dueTime?: string | null;
}

export function customizeReminder(r: Reminder, patch: ReminderCustomization, opts: { now: string }): ActionResult {
  if (patch.title !== undefined && !patch.title.trim()) throw new ReminderActionError("Title can't be empty");
  if (patch.leadDays !== undefined && (patch.leadDays < 0 || patch.leadDays > 60 || !Number.isInteger(patch.leadDays)))
    throw new ReminderActionError("Lead time must be 0 to 60 days");
  if (patch.dueTime != null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(patch.dueTime)) throw new ReminderActionError("Time must be HH:MM");
  const reminder: Reminder = {
    ...r,
    ...(patch.title !== undefined ? { title: patch.title.trim() } : {}),
    ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
    ...(patch.leadDays !== undefined ? { leadDays: patch.leadDays } : {}),
    ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
    ...(patch.dueTime !== undefined ? { dueTime: patch.dueTime } : {}),
    customized: true,
  };
  return { reminder, event: { action: "customized", at: opts.now, detail: { ...patch } } };
}
