/**
 * The reminder engine. Given the stored data, it works out which system
 * reminders SHOULD exist (birthdays, anniversaries, personal occasions,
 * "haven't connected lately", recurring check-ins) and reconciles that with
 * what is already stored. Run it on a daily cron and after any change to
 * contacts, occasions, interactions, policies or check-in rules.
 *
 * It never deletes, never resurrects a completed/dismissed reminder, and
 * never overwrites a reminder the user customized.
 *
 * Follow-ups, thank-yous, planned gifts and office visits come in through
 * upsertSourcedReminder (see sourced.ts) because other features own them.
 */
import { addDays, formatFriendly, nextAnnual, parseIsoDate, type IsoDate } from "./dates";
import { effectivePolicy, lastConnectedWithContact, lastConnectedWithOffice, nextCadenceOccurrence } from "./frequency";
import type {
  CheckInRule,
  ContactView,
  FollowUpPolicy,
  InteractionView,
  OccasionView,
  OfficeView,
  Reminder,
  ReminderKind,
  ReminderSettings,
} from "./types";

export interface EngineInput {
  today: IsoDate;
  settings: ReminderSettings;
  contacts: ContactView[];
  offices: OfficeView[];
  occasions: OccasionView[];
  interactions: InteractionView[];
  policies: FollowUpPolicy[];
  checkInRules: CheckInRule[];
  existing: Reminder[];
}

export type NewReminder = Omit<Reminder, "id">;

export interface EnginePlan {
  inserts: NewReminder[];
  updates: { id: string; patch: Partial<Pick<Reminder, "dueOn" | "title" | "notes" | "leadDays">> }[];
  /** Open system reminders whose source is gone or superseded. */
  autoResolve: { id: string; reason: string }[];
}

interface Candidate {
  seriesKey: string;
  dedupeKey: string;
  kind: ReminderKind;
  title: string;
  notes?: string | null;
  dueOn: IsoDate;
  contactId?: string | null;
  officeId?: string | null;
  checkInRuleId?: string | null;
  priority?: Reminder["priority"];
  leadDays?: number;
}

export function seriesKeyOf(dedupeKey: string): string {
  const at = dedupeKey.lastIndexOf("@");
  return at === -1 ? dedupeKey : dedupeKey.slice(0, at);
}

export function planReminders(input: EngineInput): EnginePlan {
  const { today, settings } = input;
  const horizonEnd = addDays(today, settings.horizonDays);
  const disabled = new Set(settings.disabledKinds);
  const contacts = input.contacts.filter((c) => !c.archived);
  const offices = input.offices.filter((o) => !o.archived);
  const contactById = new Map(contacts.map((c) => [c.id, c]));
  const officeById = new Map(offices.map((o) => [o.id, o]));

  const candidates: Candidate[] = [];
  /** Every series that still has a live source, regardless of horizon. */
  const liveSeries = new Set<string>();

  // Birthdays
  if (!disabled.has("birthday")) {
    for (const c of contacts) {
      if (!c.birthday) continue;
      const series = `birthday:contact:${c.id}`;
      liveSeries.add(series);
      const due = nextAnnual(c.birthday.month, c.birthday.day, today);
      if (due > horizonEnd) continue;
      const age = c.birthday.year ? parseIsoDate(due).getUTCFullYear() - c.birthday.year : null;
      candidates.push({
        seriesKey: series,
        dedupeKey: `${series}@${due}`,
        kind: "birthday",
        title: age && age > 0 ? `${c.displayName}'s birthday (turning ${age})` : `${c.displayName}'s birthday`,
        dueOn: due,
        contactId: c.id,
        officeId: c.officeId ?? null,
      });
    }
  }

  // Anniversaries and other personal occasions
  for (const o of input.occasions) {
    const kind: ReminderKind = o.kind === "anniversary" || o.kind === "work_anniversary" ? "anniversary" : "occasion";
    if (disabled.has(kind)) continue;
    const who = o.contactId ? contactById.get(o.contactId) : undefined;
    const where = o.officeId ? officeById.get(o.officeId) : undefined;
    if (o.contactId && !who) continue; // archived or missing
    if (o.officeId && !where && !who) continue;
    const series = `occasion:${o.id}`;
    let due: IsoDate;
    if (o.recursYearly) {
      due = nextAnnual(o.month, o.day, today);
    } else {
      if (!o.year) continue;
      due = `${o.year}-${String(o.month).padStart(2, "0")}-${String(o.day).padStart(2, "0")}`;
      if (due < today) {
        liveSeries.add(series); // keep an overdue one-off visible until handled
        continue;
      }
    }
    liveSeries.add(series);
    if (due > horizonEnd) continue;
    const name = who?.displayName ?? where?.name ?? "";
    const years = o.recursYearly && o.year ? parseIsoDate(due).getUTCFullYear() - o.year : null;
    const suffix = years && years > 0 ? ` (${years} ${years === 1 ? "year" : "years"})` : "";
    candidates.push({
      seriesKey: series,
      dedupeKey: `${series}@${due}`,
      kind,
      title: `${name}: ${o.label}${suffix}`,
      dueOn: due,
      contactId: o.contactId ?? null,
      officeId: o.officeId ?? who?.officeId ?? null,
    });
  }

  // Haven't connected recently (follow-up frequency per person/office)
  if (!disabled.has("reconnect")) {
    const reconnectTargets: { type: "contact" | "office"; id: string; name: string; officeId?: string | null; last: IsoDate | null; createdOn?: IsoDate | null }[] = [
      ...contacts.map((c) => ({ type: "contact" as const, id: c.id, name: c.displayName, officeId: c.officeId, last: lastConnectedWithContact(c.id, input.interactions), createdOn: c.createdOn })),
      ...offices.map((o) => ({ type: "office" as const, id: o.id, name: o.name, officeId: o.id, last: lastConnectedWithOffice(o.id, contacts, input.interactions), createdOn: o.createdOn })),
    ];
    for (const t of reconnectTargets) {
      // Offices only get a reconnect reminder from an explicit office policy, not the account default,
      // otherwise every office would double up with its people.
      const policy =
        t.type === "contact"
          ? effectivePolicy(input.policies, { contactId: t.id, officeId: t.officeId })
          : input.policies.find((p) => p.scope === "office" && p.officeId === t.id) ?? null;
      if (!policy || policy.paused) continue;
      const series = `reconnect:${t.type}:${t.id}`;
      liveSeries.add(series);
      const anchor = t.last ?? t.createdOn ?? null;
      const due = anchor ? addDays(anchor, policy.everyDays) : today;
      if (due > horizonEnd) continue;
      candidates.push({
        seriesKey: series,
        dedupeKey: `${series}@last=${t.last ?? "never"}`,
        kind: "reconnect",
        // Keep the title stable; "N days ago" is worked out at display time from lastConnectedOn.
        title: `Reconnect with ${t.name}`,
        notes: t.last ? `Last connected ${formatFriendly(t.last)}. Goal: every ${policy.everyDays} days.` : `No interactions logged yet. Goal: every ${policy.everyDays} days.`,
        dueOn: due,
        contactId: t.type === "contact" ? t.id : null,
        officeId: t.type === "office" ? t.id : t.officeId ?? null,
      });
    }
  }

  // Recurring check-ins: at most one open reminder per rule
  if (!disabled.has("check_in")) {
    for (const rule of input.checkInRules) {
      if (!rule.active) continue;
      if (rule.contactId && !contactById.has(rule.contactId)) continue;
      if (rule.officeId && !officeById.has(rule.officeId)) continue;
      const series = `check_in:${rule.id}`;
      liveSeries.add(series);
      const mine = input.existing.filter((r) => r.checkInRuleId === rule.id);
      if (mine.some((r) => r.status === "open")) continue;
      const lastOcc = mine.map((r) => r.originalDueOn ?? r.dueOn).sort().at(-1) ?? null;
      const due = nextCadenceOccurrence(rule, lastOcc, today);
      if (!due || due > horizonEnd) continue;
      candidates.push({
        seriesKey: series,
        dedupeKey: `${series}@${due}`,
        kind: "check_in",
        title: rule.title,
        dueOn: due,
        contactId: rule.contactId ?? null,
        officeId: rule.officeId ?? contactById.get(rule.contactId ?? "")?.officeId ?? null,
        checkInRuleId: rule.id,
        leadDays: rule.leadDays,
      });
    }
  }

  // Reconcile
  const byKey = new Map(input.existing.map((r) => [r.dedupeKey, r]));
  const plan: EnginePlan = { inserts: [], updates: [], autoResolve: [] };
  const desiredKeys = new Set(candidates.map((c) => c.dedupeKey));

  for (const c of candidates) {
    const leadDays = c.leadDays ?? settings.leadDays[c.kind];
    const found = byKey.get(c.dedupeKey);
    if (!found) {
      plan.inserts.push({
        kind: c.kind,
        status: "open",
        title: c.title,
        notes: c.notes ?? null,
        contactId: c.contactId ?? null,
        officeId: c.officeId ?? null,
        dueOn: c.dueOn,
        dueTime: null,
        leadDays,
        priority: c.priority ?? "normal",
        dedupeKey: c.dedupeKey,
        source: "system",
        sourceId: null,
        checkInRuleId: c.checkInRuleId ?? null,
        originalDueOn: null,
        completedAt: null,
        dismissedAt: null,
        dismissReason: null,
        customized: false,
      });
      continue;
    }
    if (found.status !== "open" || found.customized) continue;
    const patch: EnginePlan["updates"][number]["patch"] = {};
    if (found.title !== c.title) patch.title = c.title;
    if ((c.notes ?? null) !== (found.notes ?? null) && c.notes !== undefined) patch.notes = c.notes;
    if (found.dueOn !== c.dueOn && !found.originalDueOn) patch.dueOn = c.dueOn;
    if (Object.keys(patch).length) plan.updates.push({ id: found.id, patch });
  }

  for (const r of input.existing) {
    if (r.source !== "system" || r.status !== "open") continue;
    const series = seriesKeyOf(r.dedupeKey);
    if (!liveSeries.has(series)) {
      plan.autoResolve.push({ id: r.id, reason: "source removed, archived, paused or turned off" });
    } else if (r.kind === "reconnect" && !desiredKeys.has(r.dedupeKey) && candidates.some((c) => c.seriesKey === series)) {
      plan.autoResolve.push({ id: r.id, reason: "a newer interaction was logged" });
    } else if (r.kind === "reconnect" && !candidates.some((c) => c.seriesKey === series)) {
      // Newer interaction pushed the next due date beyond the horizon.
      plan.autoResolve.push({ id: r.id, reason: "a newer interaction was logged" });
    }
  }
  return plan;
}

/** Shared helper (also used by gift suggestions): occasions in the next `days` days, soonest first. */
export function upcomingOccasions(
  contacts: ContactView[],
  occasions: OccasionView[],
  from: IsoDate,
  days: number,
): { kind: "birthday" | OccasionView["kind"]; label: string; date: IsoDate; contactId?: string | null; officeId?: string | null; sourceId: string }[] {
  const end = addDays(from, days);
  const out: ReturnType<typeof upcomingOccasions> = [];
  for (const c of contacts) {
    if (c.archived || !c.birthday) continue;
    const d = nextAnnual(c.birthday.month, c.birthday.day, from);
    if (d <= end) out.push({ kind: "birthday", label: `${c.displayName}'s birthday`, date: d, contactId: c.id, officeId: c.officeId, sourceId: c.id });
  }
  const contactById = new Map(contacts.map((c) => [c.id, c]));
  for (const o of occasions) {
    const who = o.contactId ? contactById.get(o.contactId) : undefined;
    if (o.contactId && (!who || who.archived)) continue;
    let d: IsoDate;
    if (o.recursYearly) d = nextAnnual(o.month, o.day, from);
    else if (o.year) d = `${o.year}-${String(o.month).padStart(2, "0")}-${String(o.day).padStart(2, "0")}`;
    else continue;
    if (d < from || d > end) continue;
    out.push({ kind: o.kind, label: who ? `${who.displayName}: ${o.label}` : o.label, date: d, contactId: o.contactId, officeId: o.officeId ?? who?.officeId, sourceId: o.id });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}
