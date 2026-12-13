import type { IsoDate } from "./dates";

/* ------------------------------------------------------------------ */
/* Data this feature READS from other features (contact & office       */
/* profiles, appreciation/gifts, interactions). These are deliberately  */
/* narrow views; map the owning feature's rows onto them.               */
/* ------------------------------------------------------------------ */

export interface ContactView {
  id: string;
  displayName: string;
  /** Primary office (affiliations.is_primary). */
  officeId?: string | null;
  /** Every current office (affiliations with end_date null). Defaults to [officeId]. */
  officeIds?: string[];
  /** Birthday month/day (year optional, used only for "turning N" text). */
  birthday?: { month: number; day: number; year?: number | null } | null;
  coffeeOrder?: string | null;
  foodOrder?: string | null;
  /** Things worth bringing up: interests, family news, open threads. */
  conversationTopics?: string[];
  /** Dietary restrictions and allergies, shown next to food orders so treats are safe. */
  dietaryNotes?: string[];
  /** When the profile was added. A never-contacted person is first due createdOn + frequency, so importing 200 contacts doesn't flood Today. */
  createdOn?: IsoDate | null;
  /** Soft-archived contacts get no generated reminders. */
  archived?: boolean;
}

export function worksAt(c: Pick<ContactView, "officeId" | "officeIds">, officeId: string): boolean {
  return c.officeId === officeId || (c.officeIds ?? []).includes(officeId);
}

export interface OfficeView {
  id: string;
  name: string;
  address?: string | null;
  lat?: number | null;
  lng?: number | null;
  /** Shared office order, e.g. "2 dozen bagels for the front desk". */
  teamOrder?: string | null;
  createdOn?: IsoDate | null;
  archived?: boolean;
}

export type OccasionKind = "anniversary" | "work_anniversary" | "personal";

export interface OccasionView {
  id: string;
  contactId?: string | null;
  officeId?: string | null;
  kind: OccasionKind;
  label: string; // "Wedding anniversary", "Office opening", "Marathon"
  month: number;
  day: number;
  year?: number | null;
  /** One-off occasions (e.g. a surgery date) don't repeat yearly. */
  recursYearly: boolean;
}

export interface InteractionView {
  id: string;
  contactId?: string | null;
  officeId?: string | null;
  occurredOn: IsoDate;
  kind: string; // visit, call, text, email, gift...
}

/* ------------------------------------------------------------------ */
/* Data this feature OWNS                                              */
/* ------------------------------------------------------------------ */

export type ReminderKind =
  | "birthday"
  | "anniversary"
  | "occasion"
  | "office_visit"
  | "follow_up"
  | "thank_you"
  | "planned_gift"
  | "reconnect" // haven't connected recently (frequency policy overdue)
  | "check_in" // recurring scheduled check-in
  | "custom";

export type ReminderStatus = "open" | "completed" | "dismissed";

export type ReminderSource = "system" | "user" | "appreciation" | "voice" | "visit_plan";

export type Priority = "low" | "normal" | "high";

export interface Reminder {
  id: string;
  kind: ReminderKind;
  status: ReminderStatus;
  title: string;
  notes?: string | null;
  contactId?: string | null;
  officeId?: string | null;
  /** The day the thing happens / is due. */
  dueOn: IsoDate;
  /** Optional local time "HH:MM" in the user's zone. */
  dueTime?: string | null;
  /** Start surfacing this many days before dueOn (e.g. 7 for a birthday gift). */
  leadDays: number;
  priority: Priority;
  /** Stable identity so generated reminders are never duplicated. */
  dedupeKey: string;
  source: ReminderSource;
  sourceId?: string | null;
  /** Links a reminder to the rule that generated it. */
  checkInRuleId?: string | null;
  originalDueOn?: IsoDate | null;
  completedAt?: string | null;
  dismissedAt?: string | null;
  dismissReason?: string | null;
  /** User edits a regeneration must not overwrite. */
  customized: boolean;
}

/** How often to connect with someone. Most specific policy wins: contact > office > default. */
export interface FollowUpPolicy {
  id: string;
  scope: "default" | "office" | "contact";
  contactId?: string | null;
  officeId?: string | null;
  everyDays: number; // e.g. 30
  /** Pause without deleting (e.g. someone on leave). */
  paused: boolean;
}

export type Cadence =
  | { unit: "day"; every: number }
  | { unit: "week"; every: number; weekday?: number } // 1=Mon..7=Sun
  | { unit: "month"; every: number; dayOfMonth?: number };

/** A recurring scheduled check-in ("call Dana the first week of every month"). */
export interface CheckInRule {
  id: string;
  contactId?: string | null;
  officeId?: string | null;
  title: string;
  cadence: Cadence;
  startsOn: IsoDate;
  endsOn?: IsoDate | null;
  leadDays: number;
  active: boolean;
}

/* Inputs fed in by sibling features as reminder candidates */
export interface SourcedReminderInput {
  kind: "follow_up" | "thank_you" | "planned_gift" | "office_visit" | "custom";
  title: string;
  dueOn: IsoDate;
  dueTime?: string | null;
  contactId?: string | null;
  officeId?: string | null;
  notes?: string | null;
  source: Exclude<ReminderSource, "system">;
  sourceId: string;
  leadDays?: number;
  priority?: Priority;
}

/** Per-kind defaults the user can change in settings. */
export interface ReminderSettings {
  timeZone: string;
  weekStartsOn: 1 | 7;
  leadDays: Record<ReminderKind, number>;
  /** How far ahead the Upcoming view (and generation) looks. */
  horizonDays: number;
  /** Turn whole categories off (e.g. no work anniversaries). */
  disabledKinds: ReminderKind[];
}

export const DEFAULT_SETTINGS: ReminderSettings = {
  timeZone: "America/Los_Angeles",
  weekStartsOn: 1,
  leadDays: {
    birthday: 7,
    anniversary: 7,
    occasion: 3,
    office_visit: 1,
    follow_up: 0,
    thank_you: 0,
    planned_gift: 5,
    reconnect: 0,
    check_in: 0,
    custom: 0,
  },
  horizonDays: 90,
  disabledKinds: [],
};

export interface ReminderEvent {
  id: string;
  reminderId: string;
  action: "created" | "completed" | "rescheduled" | "dismissed" | "customized" | "reopened" | "auto_resolved";
  at: string;
  detail?: Record<string, unknown>;
}
