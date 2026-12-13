import { describe, expect, it } from "vitest";
import {
  addMonths, buildViews, cadenceOccurrences, completeReminder, customizeReminder, DEFAULT_SETTINGS, dismissReminder, effectivePolicy,
  endOfWeek, nextAnnual, nextCadenceOccurrence, planReminders, planSourcedUpsert, rescheduleReminder, ReminderActionError, snoozeDate, todayIn,
  planNotifications, DEFAULT_NOTIFICATION_PREFS, type EngineInput, type Reminder,
} from "../index";

const base = (over: Partial<EngineInput> = {}): EngineInput => ({
  today: "2026-12-14",
  settings: structuredClone(DEFAULT_SETTINGS),
  contacts: [],
  offices: [],
  occasions: [],
  interactions: [],
  policies: [],
  checkInRules: [],
  existing: [],
  ...over,
});

/** Applies a plan to an in-memory list, like the service does. */
function apply(input: EngineInput): Reminder[] {
  const plan = planReminders(input);
  let n = input.existing.length;
  const out = input.existing.map((r) => {
    const u = plan.updates.find((x) => x.id === r.id);
    const a = plan.autoResolve.find((x) => x.id === r.id);
    return { ...r, ...(u?.patch ?? {}), ...(a ? { status: "completed" as const, completedAt: "auto" } : {}) };
  });
  return [...out, ...plan.inserts.map((r) => ({ ...r, id: `r${++n}` }))];
}

const reminder = (over: Partial<Reminder> = {}): Reminder => ({
  id: "r1", kind: "follow_up", status: "open", title: "Do the thing", dueOn: "2026-12-14", leadDays: 0, priority: "normal",
  dedupeKey: "user:follow_up:1", source: "user", customized: false, ...over,
});

describe("dates", () => {
  it("observes Feb 29 birthdays on Feb 28 in non-leap years", () => {
    expect(nextAnnual(2, 29, "2027-01-01")).toBe("2027-02-28");
    expect(nextAnnual(2, 29, "2028-01-01")).toBe("2028-02-29");
    expect(nextAnnual(12, 14, "2026-12-14")).toBe("2026-12-14");
    expect(nextAnnual(12, 13, "2026-12-14")).toBe("2027-12-13");
  });
  it("clamps month math", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
  });
  it("finds week end for Monday and Sunday starts", () => {
    expect(endOfWeek("2026-12-14", 1)).toBe("2026-12-20");
    expect(endOfWeek("2026-12-14", 7)).toBe("2026-12-19");
  });
  it("uses the user's time zone for today", () => {
    const now = new Date("2026-12-15T05:00:00Z");
    expect(todayIn("America/Los_Angeles", now)).toBe("2026-12-14");
    expect(todayIn("Asia/Tokyo", now)).toBe("2026-12-15");
  });
});

describe("follow-up frequencies", () => {
  const policies = [
    { id: "d", scope: "default" as const, everyDays: 60, paused: false },
    { id: "o", scope: "office" as const, officeId: "o1", everyDays: 21, paused: false },
    { id: "c", scope: "contact" as const, contactId: "c1", everyDays: 7, paused: false },
  ];
  it("prefers contact over office over default", () => {
    expect(effectivePolicy(policies, { contactId: "c1", officeId: "o1" })?.id).toBe("c");
    expect(effectivePolicy(policies, { contactId: "c2", officeId: "o1" })?.id).toBe("o");
    expect(effectivePolicy(policies, { contactId: "c2" })?.id).toBe("d");
  });
  it("monthly cadence on the 31st clamps without drifting", () => {
    const occ = cadenceOccurrences({ cadence: { unit: "month", every: 1, dayOfMonth: 31 }, startsOn: "2027-01-01" }, "2027-01-01", "2027-04-30");
    expect(occ).toEqual(["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30"]);
  });
  it("weekly cadence lands on the requested weekday", () => {
    const occ = cadenceOccurrences({ cadence: { unit: "week", every: 2, weekday: 5 }, startsOn: "2026-12-14" }, "2026-12-14", "2027-01-15");
    expect(occ).toEqual(["2026-12-18", "2027-01-01", "2027-01-15"]);
  });
  it("next occurrence skips missed ones", () => {
    expect(nextCadenceOccurrence({ cadence: { unit: "day", every: 7 }, startsOn: "2026-11-01" }, "2026-11-01", "2026-12-14")).toBe("2026-12-20");
  });
});

describe("engine", () => {
  const priya = { id: "c1", displayName: "Priya", officeId: "o1", birthday: { month: 12, day: 18, year: 1988 } };

  it("creates birthday, anniversary and occasion reminders inside the horizon only", () => {
    const plan = planReminders(base({
      contacts: [priya, { id: "c2", displayName: "Far", birthday: { month: 6, day: 1 } }],
      occasions: [
        { id: "a1", contactId: "c1", kind: "anniversary", label: "Wedding anniversary", month: 1, day: 5, year: 2020, recursYearly: true },
        { id: "x1", contactId: "c1", kind: "personal", label: "Surgery", month: 12, day: 20, year: 2026, recursYearly: false },
      ],
    }));
    const titles = plan.inserts.map((r) => `${r.kind}:${r.title}:${r.dueOn}`);
    expect(titles).toContain("birthday:Priya's birthday (turning 38):2026-12-18");
    expect(titles).toContain("anniversary:Priya: Wedding anniversary (7 years):2027-01-05");
    expect(titles).toContain("occasion:Priya: Surgery:2026-12-20");
    expect(titles.some((t) => t.includes("Far"))).toBe(false);
    expect(plan.inserts.find((r) => r.kind === "birthday")!.leadDays).toBe(7);
  });

  it("is idempotent and never resurrects or overwrites", () => {
    const first = apply(base({ contacts: [priya] }));
    expect(planReminders(base({ contacts: [priya], existing: first })).inserts).toHaveLength(0);
    const done = first.map((r) => ({ ...r, status: "completed" as const, completedAt: "x" }));
    expect(planReminders(base({ contacts: [priya], existing: done })).inserts).toHaveLength(0);
    const custom = first.map((r) => ({ ...r, title: "Card + candle for Priya", customized: true }));
    const renamed = { ...priya, displayName: "Priya R." };
    expect(planReminders(base({ contacts: [renamed], existing: custom })).updates).toHaveLength(0);
    expect(planReminders(base({ contacts: [renamed], existing: first })).updates[0].patch.title).toBe("Priya R.'s birthday (turning 38)");
  });

  it("auto-resolves when the contact is archived or the kind is turned off", () => {
    const first = apply(base({ contacts: [priya] }));
    expect(planReminders(base({ contacts: [{ ...priya, archived: true }], existing: first })).autoResolve).toHaveLength(1);
    const s = structuredClone(DEFAULT_SETTINGS);
    s.disabledKinds = ["birthday"];
    expect(planReminders(base({ contacts: [priya], existing: first, settings: s })).autoResolve).toHaveLength(1);
  });

  it("reconnect follows the policy and is superseded by a new interaction", () => {
    const policies = [{ id: "c", scope: "contact" as const, contactId: "c1", everyDays: 30, paused: false }];
    const interactions = [{ id: "i1", contactId: "c1", occurredOn: "2026-11-01", kind: "visit" }];
    const first = apply(base({ contacts: [priya], policies, interactions }));
    const rc = first.find((r) => r.kind === "reconnect")!;
    expect(rc.dueOn).toBe("2026-12-01");
    const later = [...interactions, { id: "i2", contactId: "c1", occurredOn: "2026-12-14", kind: "call" }];
    const plan = planReminders(base({ contacts: [priya], policies, interactions: later, existing: first }));
    expect(plan.autoResolve.map((a) => a.id)).toContain(rc.id);
    expect(plan.inserts.find((r) => r.kind === "reconnect")!.dueOn).toBe("2027-01-13");
  });

  it("paused policy means no reconnect; never-contacted uses createdOn", () => {
    expect(planReminders(base({ contacts: [priya], policies: [{ id: "c", scope: "contact", contactId: "c1", everyDays: 30, paused: true }, { id: "d", scope: "default", everyDays: 10, paused: false }] })).inserts.filter((r) => r.kind === "reconnect")).toHaveLength(0);
    const p = planReminders(base({ contacts: [{ ...priya, createdOn: "2026-12-10" }], policies: [{ id: "d", scope: "default", everyDays: 30, paused: false }] }));
    expect(p.inserts.find((r) => r.kind === "reconnect")!.dueOn).toBe("2027-01-09");
  });

  it("office reconnect only from an explicit office policy, counting anyone who works there", () => {
    const office = { id: "o1", name: "Brightwater" };
    const policies = [{ id: "d", scope: "default" as const, everyDays: 60, paused: false }];
    expect(planReminders(base({ contacts: [priya], offices: [office], policies })).inserts.filter((r) => r.kind === "reconnect" && r.contactId == null)).toHaveLength(0);
    const p = planReminders(base({
      contacts: [priya], offices: [office],
      policies: [{ id: "o", scope: "office", officeId: "o1", everyDays: 14, paused: false }],
      interactions: [{ id: "i", contactId: "c1", occurredOn: "2026-12-10", kind: "visit" }],
    }));
    expect(p.inserts.find((r) => r.kind === "reconnect" && r.contactId == null)!.dueOn).toBe("2026-12-24");
  });

  it("check-ins keep one open reminder and roll forward after completion", () => {
    const rule = { id: "k1", contactId: "c1", title: "Coffee with Priya", cadence: { unit: "week" as const, every: 1 }, startsOn: "2026-12-01", leadDays: 0, active: true };
    const first = apply(base({ contacts: [priya], checkInRules: [rule] }));
    const ci = first.filter((r) => r.kind === "check_in");
    expect(ci.map((r) => r.dueOn)).toEqual(["2026-12-15"]);
    expect(planReminders(base({ contacts: [priya], checkInRules: [rule], existing: first })).inserts).toHaveLength(0);
    const done = first.map((r) => (r.kind === "check_in" ? { ...r, status: "completed" as const, completedAt: "x" } : r));
    expect(planReminders(base({ contacts: [priya], checkInRules: [rule], existing: done })).inserts.find((r) => r.kind === "check_in")!.dueOn).toBe("2026-12-22");
  });
});

describe("views", () => {
  const rs = [
    reminder({ id: "overdue", dueOn: "2026-12-10" }),
    reminder({ id: "today", dueOn: "2026-12-14" }),
    reminder({ id: "lead", dueOn: "2026-12-18", leadDays: 7, kind: "birthday" }),
    reminder({ id: "week", dueOn: "2026-12-20" }),
    reminder({ id: "month", dueOn: "2026-12-31" }),
    reminder({ id: "upcoming", dueOn: "2027-02-01" }),
    reminder({ id: "beyond", dueOn: "2027-06-01" }),
    reminder({ id: "dismissed", dueOn: "2026-12-14", status: "dismissed" }),
  ];
  it("puts each open reminder in exactly one view", () => {
    const v = buildViews(rs, "2026-12-14", DEFAULT_SETTINGS);
    expect(v.today.map((i) => i.reminder.id)).toEqual(["overdue", "today", "lead"]);
    expect(v.week.map((i) => i.reminder.id)).toEqual(["week"]);
    expect(v.month.map((i) => i.reminder.id)).toEqual(["month"]);
    expect(v.upcoming.map((i) => i.reminder.id)).toEqual(["upcoming"]);
    expect(v.today[2].leadTimeActive).toBe(true);
  });
  it("handles a week that crosses into next month", () => {
    const v = buildViews([reminder({ id: "jan2", dueOn: "2027-01-02" })], "2026-12-29", DEFAULT_SETTINGS);
    expect(v.week.map((i) => i.reminder.id)).toEqual(["jan2"]);
    expect(v.range.month.from > v.range.week.to).toBe(true);
  });
});

describe("actions", () => {
  const ctx = { now: "2026-12-14T17:00:00Z", today: "2026-12-14" };
  it("completing a reconnect asks to log an interaction", () => {
    const res = completeReminder(reminder({ kind: "reconnect", contactId: "c1" }), ctx);
    expect(res.reminder.status).toBe("completed");
    expect(res.logInteraction).toMatchObject({ contactId: "c1", occurredOn: "2026-12-14" });
    expect(completeReminder(reminder({ kind: "birthday", contactId: "c1" }), ctx).logInteraction).toBeUndefined();
  });
  it("reschedule keeps the original date and rejects the past", () => {
    const r = rescheduleReminder(reminder(), { ...ctx, dueOn: "2026-12-20", dueTime: "09:30" }).reminder;
    expect(r).toMatchObject({ dueOn: "2026-12-20", originalDueOn: "2026-12-14", dueTime: "09:30" });
    const again = rescheduleReminder(r, { ...ctx, dueOn: "2026-12-22" }).reminder;
    expect(again.originalDueOn).toBe("2026-12-14");
    expect(() => rescheduleReminder(reminder(), { ...ctx, dueOn: "2026-12-01" })).toThrow(ReminderActionError);
  });
  it("snooze presets", () => {
    expect(snoozeDate("tomorrow", "2026-12-14")).toBe("2026-12-15");
    expect(snoozeDate("next_week", "2026-12-16")).toBe("2026-12-21");
    expect(snoozeDate("this_weekend", "2026-12-14")).toBe("2026-12-19");
  });
  it("dismiss and customize", () => {
    expect(dismissReminder(reminder(), { now: ctx.now, reason: "not relevant" }).reminder).toMatchObject({ status: "dismissed", dismissReason: "not relevant" });
    expect(() => completeReminder(reminder({ status: "dismissed" }), ctx)).toThrow();
    const c = customizeReminder(reminder(), { title: " Call Priya ", leadDays: 3, priority: "high" }, { now: ctx.now }).reminder;
    expect(c).toMatchObject({ title: "Call Priya", leadDays: 3, priority: "high", customized: true });
    expect(() => customizeReminder(reminder(), { title: " " }, { now: ctx.now })).toThrow();
    expect(() => customizeReminder(reminder(), { dueTime: "25:00" }, { now: ctx.now })).toThrow();
  });
});

describe("sourced reminders", () => {
  const input = { kind: "thank_you" as const, title: "Thank Sam", dueOn: "2026-12-15", contactId: "c2", source: "appreciation" as const, sourceId: "g1" };
  it("inserts, updates, and never reopens", () => {
    const ins = planSourcedUpsert(input, undefined, DEFAULT_SETTINGS);
    expect(ins.op).toBe("insert");
    const existing = { ...(ins as { reminder: Omit<Reminder, "id"> }).reminder, id: "r9" };
    expect(planSourcedUpsert({ ...input, dueOn: "2026-12-16" }, existing, DEFAULT_SETTINGS)).toMatchObject({ op: "update", patch: { dueOn: "2026-12-16" } });
    expect(planSourcedUpsert(input, { ...existing, status: "completed" }, DEFAULT_SETTINGS).op).toBe("noop");
    const custom = planSourcedUpsert({ ...input, title: "new" }, { ...existing, customized: true }, DEFAULT_SETTINGS);
    expect(custom.op === "update" && custom.patch.title).toBeFalsy();
  });
});

describe("notifications", () => {
  it("moves the digest out of quiet hours and skips muted kinds", () => {
    const prefs = { ...DEFAULT_NOTIFICATION_PREFS, digestTime: "06:00", mutedKinds: ["reconnect" as const] };
    const n = planNotifications([reminder(), reminder({ id: "r2", kind: "reconnect" })], "2026-12-14", prefs);
    expect(n[0]).toMatchObject({ at: "07:30", reminderIds: ["r1"] });
  });
});
