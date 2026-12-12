/**
 * Supabase implementation of the Repository port. Runs with the caller's
 * client (c.var.supabase), so row-level security scopes every query to the
 * signed-in user's own reminders in their account. The cron job passes an
 * admin client AND an explicit accountId/userId, and every query below is
 * filtered by account_id so the admin client never reads across accounts.
 *
 * Reads from: profiles, people, organizations, affiliations, important_dates,
 * interactions + interaction_participants, preferences (+ categories),
 * gestures + gesture_recipients (appreciation).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { todayIn, type IsoDate } from "../domain/dates";
import type { NewReminder } from "../domain/engine";
import type { IntegrationId, IntegrationState } from "../domain/integrations";
import { INTEGRATION_LABELS } from "../domain/integrations";
import { DEFAULT_NOTIFICATION_PREFS, type NotificationPrefs } from "../domain/notifications";
import {
  DEFAULT_SETTINGS,
  type CheckInRule,
  type ContactView,
  type FollowUpPolicy,
  type InteractionView,
  type OccasionView,
  type OfficeView,
  type Reminder,
  type ReminderEvent,
  type ReminderSettings,
} from "../domain/types";
import type { GiftView, StoredChecklistState } from "../domain/visit-planner";
import type { Repository, VisitPlanRecord } from "./repository";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function check<T>(res: { data: T | null; error: { message: string } | null }, what: string): T {
  if (res.error) throw new Error(`${what}: ${res.error.message}`);
  return res.data as T;
}

const hhmm = (t: string | null | undefined) => (t ? t.slice(0, 5) : null);

function toReminder(r: Row): Reminder {
  return {
    id: r.id,
    kind: r.kind,
    status: r.status,
    title: r.title,
    notes: r.notes,
    contactId: r.person_id,
    officeId: r.organization_id,
    dueOn: r.due_on,
    dueTime: hhmm(r.due_time),
    leadDays: r.lead_days,
    priority: r.priority,
    dedupeKey: r.dedupe_key,
    source: r.source,
    sourceId: r.source_id,
    checkInRuleId: r.check_in_rule_id,
    originalDueOn: r.original_due_on,
    completedAt: r.completed_at,
    dismissedAt: r.dismissed_at,
    dismissReason: r.dismiss_reason,
    customized: r.customized,
  };
}

function fromReminder(r: Partial<Reminder>): Row {
  const map: Record<string, string> = {
    kind: "kind", status: "status", title: "title", notes: "notes", contactId: "person_id", officeId: "organization_id",
    dueOn: "due_on", dueTime: "due_time", leadDays: "lead_days", priority: "priority", dedupeKey: "dedupe_key",
    source: "source", sourceId: "source_id", checkInRuleId: "check_in_rule_id", originalDueOn: "original_due_on",
    completedAt: "completed_at", dismissedAt: "dismissed_at", dismissReason: "dismiss_reason", customized: "customized",
  };
  const out: Row = {};
  for (const [k, v] of Object.entries(r)) if (k in map && v !== undefined) out[map[k]] = v;
  return out;
}

export class SupabaseRepository implements Repository {
  private tzCache = new Map<string, string>();

  /** userId is only needed with an admin client (cron); with a user client RLS supplies it. */
  constructor(private readonly db: SupabaseClient, private readonly userId?: string) {}

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private scoped(q: any, accountId: string): any {
    const withAcct = q.eq("account_id", accountId);
    return this.userId ? withAcct.eq("user_id", this.userId) : withAcct;
  }

  private async timeZone(accountId: string): Promise<string> {
    const key = this.userId ?? accountId;
    if (!this.tzCache.has(key)) {
      let q = this.db.from("profiles").select("time_zone");
      if (this.userId) q = q.eq("id", this.userId);
      const rows = check(await q.limit(1), "profiles") as Row[];
      this.tzCache.set(key, rows[0]?.time_zone ?? "UTC");
    }
    return this.tzCache.get(key)!;
  }

  /* ---------------- settings ---------------- */

  async getSettings(accountId: string): Promise<ReminderSettings> {
    const [tz, rows] = await Promise.all([
      this.timeZone(accountId),
      this.scoped(this.db.from("reminder_settings").select("*"), accountId).limit(1).then((r: { data: Row[] | null; error: { message: string } | null }) => check(r, "reminder_settings") as Row[]),
    ]);
    const s = rows[0];
    return {
      ...structuredClone(DEFAULT_SETTINGS),
      timeZone: tz,
      ...(s ? { weekStartsOn: s.week_starts_on, horizonDays: s.horizon_days, disabledKinds: s.disabled_kinds, leadDays: { ...DEFAULT_SETTINGS.leadDays, ...(s.lead_days ?? {}) } } : {}),
    };
  }

  async saveSettings(accountId: string, s: ReminderSettings): Promise<void> {
    check(
      await this.db.from("reminder_settings").upsert(
        { account_id: accountId, ...(this.userId ? { user_id: this.userId } : {}), week_starts_on: s.weekStartsOn, horizon_days: s.horizonDays, disabled_kinds: s.disabledKinds, lead_days: s.leadDays },
        { onConflict: "account_id,user_id" },
      ),
      "save settings",
    );
  }

  async getNotificationPrefs(accountId: string): Promise<NotificationPrefs> {
    const rows = check(await this.scoped(this.db.from("reminder_settings").select("digest_time, timed_alerts, quiet_start, quiet_end, muted_kinds"), accountId).limit(1), "prefs") as Row[];
    const s = rows[0];
    if (!s) return { ...DEFAULT_NOTIFICATION_PREFS };
    return { digestTime: hhmm(s.digest_time)!, timedAlerts: s.timed_alerts, quietStart: hhmm(s.quiet_start)!, quietEnd: hhmm(s.quiet_end)!, mutedKinds: s.muted_kinds };
  }

  /* ---------------- reminders ---------------- */

  async listReminders(accountId: string, f?: { status?: Reminder["status"] }) {
    let q = this.scoped(this.db.from("reminders").select("*"), accountId);
    if (f?.status) q = q.eq("status", f.status);
    return (check(await q.order("due_on"), "reminders") as Row[]).map(toReminder);
  }
  async getReminder(accountId: string, id: string) {
    const rows = check(await this.scoped(this.db.from("reminders").select("*"), accountId).eq("id", id).limit(1), "reminder") as Row[];
    return rows[0] ? toReminder(rows[0]) : null;
  }
  async findReminderByKey(accountId: string, k: string) {
    const rows = check(await this.scoped(this.db.from("reminders").select("*"), accountId).eq("dedupe_key", k).limit(1), "reminder") as Row[];
    return rows[0] ? toReminder(rows[0]) : null;
  }
  async insertReminder(accountId: string, r: NewReminder) {
    const row = { ...fromReminder(r), account_id: accountId, ...(this.userId ? { user_id: this.userId } : {}) };
    return toReminder(check(await this.db.from("reminders").insert(row).select("*").single(), "insert reminder") as Row);
  }
  async updateReminder(accountId: string, id: string, patch: Partial<Reminder>) {
    const row = fromReminder(patch);
    return toReminder(check(await this.scoped(this.db.from("reminders").update(row), accountId).eq("id", id).select("*").single(), "update reminder") as Row);
  }
  async addEvent(accountId: string, e: Omit<ReminderEvent, "id">) {
    check(await this.db.from("reminder_events").insert({ account_id: accountId, reminder_id: e.reminderId, action: e.action, at: e.at, detail: e.detail ?? null }), "event");
  }
  async listEvents(accountId: string, reminderId: string) {
    const rows = check(await this.scoped(this.db.from("reminder_events").select("*"), accountId).eq("reminder_id", reminderId).order("at"), "events") as Row[];
    return rows.map((r) => ({ id: r.id, reminderId: r.reminder_id, action: r.action, at: r.at, detail: r.detail ?? undefined }));
  }

  /* ---------------- policies and check-ins ---------------- */

  async listPolicies(accountId: string): Promise<FollowUpPolicy[]> {
    const rows = check(await this.scoped(this.db.from("follow_up_policies").select("*"), accountId), "policies") as Row[];
    return rows.map((r) => ({ id: r.id, scope: r.scope, contactId: r.person_id, officeId: r.organization_id, everyDays: r.every_days, paused: r.paused }));
  }
  async upsertPolicy(accountId: string, p: Omit<FollowUpPolicy, "id"> & { id?: string }) {
    const existing = (await this.listPolicies(accountId)).find(
      (x) => (p.id && x.id === p.id) || (x.scope === p.scope && (x.contactId ?? null) === (p.contactId ?? null) && (x.officeId ?? null) === (p.officeId ?? null)),
    );
    const row = { scope: p.scope, person_id: p.contactId ?? null, organization_id: p.officeId ?? null, every_days: p.everyDays, paused: p.paused };
    const res = existing
      ? await this.scoped(this.db.from("follow_up_policies").update(row), accountId).eq("id", existing.id).select("*").single()
      : await this.db.from("follow_up_policies").insert({ ...row, account_id: accountId, ...(this.userId ? { user_id: this.userId } : {}) }).select("*").single();
    const r = check(res, "policy") as Row;
    return { id: r.id, scope: r.scope, contactId: r.person_id, officeId: r.organization_id, everyDays: r.every_days, paused: r.paused };
  }
  async deletePolicy(accountId: string, id: string) {
    check(await this.scoped(this.db.from("follow_up_policies").delete(), accountId).eq("id", id), "delete policy");
  }

  private toRule(r: Row): CheckInRule {
    const cadence =
      r.cadence_unit === "week" ? { unit: "week" as const, every: r.cadence_every, weekday: r.weekday ?? undefined }
      : r.cadence_unit === "month" ? { unit: "month" as const, every: r.cadence_every, dayOfMonth: r.day_of_month ?? undefined }
      : { unit: "day" as const, every: r.cadence_every };
    return { id: r.id, contactId: r.person_id, officeId: r.organization_id, title: r.title, cadence, startsOn: r.starts_on, endsOn: r.ends_on, leadDays: r.lead_days, active: r.active };
  }
  async listCheckInRules(accountId: string) {
    return (check(await this.scoped(this.db.from("check_in_rules").select("*"), accountId), "rules") as Row[]).map((r) => this.toRule(r));
  }
  async upsertCheckInRule(accountId: string, r: Omit<CheckInRule, "id"> & { id?: string }) {
    const row = {
      person_id: r.contactId ?? null, organization_id: r.officeId ?? null, title: r.title,
      cadence_unit: r.cadence.unit, cadence_every: r.cadence.every,
      weekday: r.cadence.unit === "week" ? r.cadence.weekday ?? null : null,
      day_of_month: r.cadence.unit === "month" ? r.cadence.dayOfMonth ?? null : null,
      starts_on: r.startsOn, ends_on: r.endsOn ?? null, lead_days: r.leadDays, active: r.active,
    };
    const res = r.id
      ? await this.scoped(this.db.from("check_in_rules").update(row), accountId).eq("id", r.id).select("*").single()
      : await this.db.from("check_in_rules").insert({ ...row, account_id: accountId, ...(this.userId ? { user_id: this.userId } : {}) }).select("*").single();
    return this.toRule(check(res, "rule") as Row);
  }

  /* ---------------- visit plans ---------------- */

  private async loadPlans(accountId: string, filter: (q: any) => any): Promise<VisitPlanRecord[]> { // eslint-disable-line @typescript-eslint/no-explicit-any
    const rows = check(await filter(this.scoped(this.db.from("visit_plans").select("*, visit_plan_stops(organization_id, position)"), accountId)), "visit plans") as Row[];
    return rows.map((p) => ({
      id: p.id, title: p.title, visitOn: p.visit_on, status: p.status, excludedContactIds: p.excluded_person_ids ?? [],
      stops: ((p.visit_plan_stops ?? []) as Row[]).map((s) => ({ officeId: s.organization_id, position: s.position })).sort((a, b) => a.position - b.position),
    }));
  }
  async createVisitPlan(accountId: string, p: Omit<VisitPlanRecord, "id">) {
    const plan = check(
      await this.db.from("visit_plans").insert({ account_id: accountId, ...(this.userId ? { user_id: this.userId } : {}), title: p.title ?? null, visit_on: p.visitOn, status: p.status, excluded_person_ids: p.excludedContactIds }).select("id").single(),
      "create plan",
    ) as Row;
    if (p.stops.length) check(await this.db.from("visit_plan_stops").insert(p.stops.map((s) => ({ visit_plan_id: plan.id, organization_id: s.officeId, position: s.position }))), "stops");
    return (await this.getVisitPlan(accountId, plan.id))!;
  }
  async getVisitPlan(accountId: string, id: string) {
    return (await this.loadPlans(accountId, (q) => q.eq("id", id)))[0] ?? null;
  }
  async updateVisitPlan(accountId: string, id: string, patch: Partial<Omit<VisitPlanRecord, "id">>) {
    const row: Row = {};
    if (patch.title !== undefined) row.title = patch.title;
    if (patch.visitOn) row.visit_on = patch.visitOn;
    if (patch.status) row.status = patch.status;
    if (patch.excludedContactIds) row.excluded_person_ids = patch.excludedContactIds;
    if (Object.keys(row).length) check(await this.scoped(this.db.from("visit_plans").update(row), accountId).eq("id", id), "update plan");
    if (patch.stops) {
      check(await this.db.from("visit_plan_stops").delete().eq("visit_plan_id", id), "clear stops");
      if (patch.stops.length) check(await this.db.from("visit_plan_stops").insert(patch.stops.map((s) => ({ visit_plan_id: id, organization_id: s.officeId, position: s.position }))), "stops");
    }
    return (await this.getVisitPlan(accountId, id))!;
  }
  async listVisitPlans(accountId: string, range?: { from: IsoDate; to: IsoDate }) {
    return this.loadPlans(accountId, (q) => (range ? q.gte("visit_on", range.from).lte("visit_on", range.to) : q).order("visit_on"));
  }
  async listChecklistState(accountId: string, planId: string): Promise<StoredChecklistState[]> {
    const rows = check(await this.db.from("visit_checklist_items").select("*").eq("account_id", accountId).eq("visit_plan_id", planId), "checklist") as Row[];
    return rows.map((r) => ({ key: r.item_key, officeId: r.organization_id, section: r.section, checked: r.checked, removed: r.removed, label: r.label ?? undefined, custom: r.custom }));
  }
  async upsertChecklistState(_accountId: string, planId: string, s: StoredChecklistState) {
    check(
      await this.db.from("visit_checklist_items").upsert(
        { visit_plan_id: planId, organization_id: s.officeId, item_key: s.key, section: s.section, label: s.label ?? null, checked: s.checked, removed: s.removed, custom: s.custom },
        { onConflict: "visit_plan_id,organization_id,item_key" },
      ),
      "checklist item",
    );
  }

  async getIntegrationStates(accountId: string) {
    const rows = check(await this.scoped(this.db.from("integration_connections").select("*"), accountId), "integrations") as Row[];
    const out: Partial<Record<IntegrationId, IntegrationState>> = {};
    for (const r of rows) out[r.provider as IntegrationId] = { id: r.provider, label: INTEGRATION_LABELS[r.provider as IntegrationId], status: r.status, lastVerifiedAt: r.last_verified_at, lastError: r.last_error };
    return out;
  }

  /* ---------------- Nice List and appreciation (read) ---------------- */

  async listContacts(accountId: string): Promise<ContactView[]> {
    const [people, affs, bdays, prefs] = await Promise.all([
      this.db.from("people").select("id, display_name, archived_at, created_at").eq("account_id", accountId).then((r) => check(r, "people") as Row[]),
      this.db.from("affiliations").select("person_id, organization_id, is_primary").eq("account_id", accountId).is("end_date", null).then((r) => check(r, "affiliations") as Row[]),
      this.db.from("important_dates").select("person_id, month, day, year").eq("account_id", accountId).eq("kind", "birthday").not("person_id", "is", null).then((r) => check(r, "birthdays") as Row[]),
      this.db
        .from("preferences")
        .select("person_id, value, sentiment, preference_categories!inner(slug)")
        .eq("account_id", accountId)
        .not("person_id", "is", null)
        .not("confirmed_at", "is", null)
        .in("preference_categories.slug", ["coffee_drinks", "foods", "conversation", "dietary", "allergies"])
        .then((r) => check(r, "preferences") as Row[]),
    ]);
    const tz = await this.timeZone(accountId);
    const prefOf = (pid: string, slug: string) =>
      prefs.filter((p) => p.person_id === pid && p.preference_categories?.slug === slug && (p.sentiment === "likes" || slug === "dietary" || slug === "allergies")).map((p) => p.value as string);
    return people.map((p) => {
      const mine = affs.filter((a) => a.person_id === p.id);
      const primary = mine.find((a) => a.is_primary) ?? mine[0];
      const b = bdays.find((x) => x.person_id === p.id);
      const coffee = prefOf(p.id, "coffee_drinks");
      const food = prefOf(p.id, "foods");
      const diet = [...prefOf(p.id, "dietary"), ...prefOf(p.id, "allergies")];
      return {
        id: p.id,
        displayName: p.display_name ?? "Someone",
        officeId: primary?.organization_id ?? null,
        officeIds: mine.map((a) => a.organization_id),
        birthday: b ? { month: b.month, day: b.day, year: b.year } : null,
        coffeeOrder: coffee.join("; ") || null,
        foodOrder: food.join("; ") || null,
        conversationTopics: prefOf(p.id, "conversation"),
        dietaryNotes: diet,
        createdOn: p.created_at ? todayIn(tz, new Date(p.created_at)) : null,
        archived: !!p.archived_at,
      };
    });
  }

  async listOffices(accountId: string): Promise<OfficeView[]> {
    const [orgs, treats] = await Promise.all([
      this.db.from("organizations").select("id, name, address_line1, city, lat, lng, archived_at, created_at").eq("account_id", accountId).then((r) => check(r, "organizations") as Row[]),
      this.db
        .from("preferences")
        .select("organization_id, value, preference_categories!inner(slug)")
        .eq("account_id", accountId)
        .not("organization_id", "is", null)
        .not("confirmed_at", "is", null)
        .eq("preference_categories.slug", "office_treats")
        .then((r) => check(r, "office treats") as Row[]),
    ]);
    const tz = await this.timeZone(accountId);
    return orgs.map((o) => ({
      id: o.id,
      name: o.name,
      address: [o.address_line1, o.city].filter(Boolean).join(", ") || null,
      lat: o.lat,
      lng: o.lng,
      teamOrder: treats.filter((t) => t.organization_id === o.id).map((t) => t.value).join("; ") || null,
      createdOn: o.created_at ? todayIn(tz, new Date(o.created_at)) : null,
      archived: !!o.archived_at,
    }));
  }

  async listOccasions(accountId: string): Promise<OccasionView[]> {
    const rows = check(await this.db.from("important_dates").select("id, person_id, organization_id, kind, label, month, day, year, recurs_yearly").eq("account_id", accountId).neq("kind", "birthday"), "important dates") as Row[];
    const defaults: Record<string, string> = { anniversary: "Anniversary", work_anniversary: "Work anniversary", office_anniversary: "Office anniversary", custom: "Special day" };
    return rows.map((r) => ({
      id: r.id,
      contactId: r.person_id,
      officeId: r.organization_id,
      kind: r.kind === "custom" ? "personal" : r.kind === "office_anniversary" ? "work_anniversary" : r.kind,
      label: r.label || defaults[r.kind] || "Special day",
      month: r.month,
      day: r.day,
      year: r.year,
      recursYearly: r.recurs_yearly,
    }));
  }

  async listInteractions(accountId: string): Promise<InteractionView[]> {
    const rows = check(
      await this.db
        .from("interaction_participants")
        .select("id, person_id, organization_id, interactions!inner(id, kind, status, occurred_at)")
        .eq("account_id", accountId)
        .eq("interactions.status", "completed"),
      "interactions",
    ) as Row[];
    const tz = await this.timeZone(accountId);
    return rows.map((r) => ({
      id: r.id,
      contactId: r.person_id,
      officeId: r.organization_id,
      occurredOn: todayIn(tz, new Date(r.interactions.occurred_at)),
      kind: r.interactions.kind,
    }));
  }

  async listGifts(accountId: string): Promise<GiftView[]> {
    const res = await this.db
      .from("gesture_recipients")
      .select("person_id, organization_id, gestures!inner(id, title, status, direction, planned_for, deleted_at)")
      .eq("account_id", accountId)
      .eq("gestures.direction", "given")
      .eq("gestures.status", "planned")
      .is("gestures.deleted_at", null);
    // The appreciation tables may not be deployed yet; treat that as "no gifts".
    if (res.error) return [];
    return (res.data as Row[]).map((r) => ({
      id: r.gestures.id,
      contactId: r.person_id,
      officeId: r.organization_id,
      title: r.gestures.title,
      status: "planned" as const,
      plannedFor: r.gestures.planned_for,
    }));
  }

  async recordInteraction(accountId: string, i: Omit<InteractionView, "id">) {
    const kind = i.kind === "visit" ? "visit" : "conversation";
    const tz = await this.timeZone(accountId);
    // Use noon local-ish so the stored timestamp falls on the right calendar day.
    const occurredAt = i.occurredOn === todayIn(tz) ? new Date().toISOString() : `${i.occurredOn}T12:00:00Z`;
    const row = check(
      await this.db.from("interactions").insert({ account_id: accountId, ...(this.userId ? { created_by: this.userId } : {}), kind, status: "completed", occurred_at: occurredAt, summary: "Checked in (from Checking It Twice)" }).select("id").single(),
      "record interaction",
    ) as Row;
    check(await this.db.from("interaction_participants").insert({ account_id: accountId, interaction_id: row.id, person_id: i.contactId ?? null, organization_id: i.contactId ? null : i.officeId ?? null }), "participant");
  }
}
