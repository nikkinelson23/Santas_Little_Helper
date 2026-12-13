/**
 * Checking It Twice service: the one place the API (and cron, and sibling
 * features) call. Wires the pure domain functions to the repository.
 */
import { addDays, todayIn, type IsoDate } from "./domain/dates";
import { planReminders } from "./domain/engine";
import {
  completeReminder,
  customizeReminder,
  dismissReminder,
  reopenReminder,
  rescheduleReminder,
  snoozeDate,
  ReminderActionError,
  type ActionResult,
  type ReminderCustomization,
  type SnoozePreset,
} from "./domain/actions";
import { planSourcedUpsert, sourcedDedupeKey } from "./domain/sourced";
import { buildViews } from "./domain/views";
import { buildVisitChecklist, suggestStopOrderByDistance, type ChecklistSection } from "./domain/visit-planner";
import { buildBriefingFacts, generateDailyBriefing, type BriefingLlm } from "./domain/briefing";
import { defaultIntegrationStates } from "./domain/integrations";
import { planNotifications } from "./domain/notifications";
import type { CheckInRule, FollowUpPolicy, Reminder, SourcedReminderInput } from "./domain/types";
import type { Repository } from "./repo/repository";

export class NotFoundError extends Error {}

export interface Clock {
  now(): Date;
}

export class CheckingItTwice {
  constructor(
    private readonly repo: Repository,
    private readonly llm: BriefingLlm | null,
    private readonly clock: Clock = { now: () => new Date() },
  ) {}

  private async today(accountId: string): Promise<IsoDate> {
    const s = await this.repo.getSettings(accountId);
    return todayIn(s.timeZone, this.clock.now());
  }
  private nowIso() {
    return this.clock.now().toISOString();
  }

  /** Run the engine and store the result. Safe to call any time (idempotent). */
  async refresh(accountId: string) {
    const [settings, contacts, offices, occasions, interactions, policies, checkInRules, existing] = await Promise.all([
      this.repo.getSettings(accountId),
      this.repo.listContacts(accountId),
      this.repo.listOffices(accountId),
      this.repo.listOccasions(accountId),
      this.repo.listInteractions(accountId),
      this.repo.listPolicies(accountId),
      this.repo.listCheckInRules(accountId),
      this.repo.listReminders(accountId),
    ]);
    const today = todayIn(settings.timeZone, this.clock.now());
    const plan = planReminders({ today, settings, contacts, offices, occasions, interactions, policies, checkInRules, existing });
    const at = this.nowIso();
    for (const r of plan.inserts) {
      const saved = await this.repo.insertReminder(accountId, r);
      await this.repo.addEvent(accountId, { reminderId: saved.id, action: "created", at });
    }
    for (const u of plan.updates) await this.repo.updateReminder(accountId, u.id, u.patch);
    for (const a of plan.autoResolve) {
      await this.repo.updateReminder(accountId, a.id, { status: "completed", completedAt: at });
      await this.repo.addEvent(accountId, { reminderId: a.id, action: "auto_resolved", at, detail: { reason: a.reason } });
    }
    return { inserted: plan.inserts.length, updated: plan.updates.length, autoResolved: plan.autoResolve.length };
  }

  async views(accountId: string) {
    const [settings, reminders] = await Promise.all([this.repo.getSettings(accountId), this.repo.listReminders(accountId, { status: "open" })]);
    const today = todayIn(settings.timeZone, this.clock.now());
    return { date: today, ...buildViews(reminders, today, settings) };
  }

  /* ---------------- creating ---------------- */

  /** A follow-up or custom reminder the user types in. */
  async createReminder(accountId: string, input: Omit<SourcedReminderInput, "source" | "sourceId"> & { kind: "follow_up" | "custom" | "thank_you" }) {
    const id = crypto.randomUUID();
    return this.upsertSourcedReminder(accountId, { ...input, source: "user", sourceId: id });
  }

  /** Entry point for appreciation, voice notes and visit plans. Idempotent. */
  async upsertSourcedReminder(accountId: string, input: SourcedReminderInput): Promise<Reminder> {
    const settings = await this.repo.getSettings(accountId);
    const existing = await this.repo.findReminderByKey(accountId, sourcedDedupeKey(input));
    const plan = planSourcedUpsert(input, existing ?? undefined, settings);
    if (plan.op === "insert") {
      const saved = await this.repo.insertReminder(accountId, plan.reminder);
      await this.repo.addEvent(accountId, { reminderId: saved.id, action: "created", at: this.nowIso(), detail: { source: input.source } });
      return saved;
    }
    if (plan.op === "update") return this.repo.updateReminder(accountId, plan.id, plan.patch);
    return (await this.repo.getReminder(accountId, plan.id))!;
  }

  /** The source says it's done (gift given, thank-you sent). */
  async resolveSourcedReminder(accountId: string, key: Pick<SourcedReminderInput, "source" | "kind" | "sourceId">) {
    const r = await this.repo.findReminderByKey(accountId, sourcedDedupeKey(key));
    if (!r || r.status !== "open") return r;
    const at = this.nowIso();
    await this.repo.addEvent(accountId, { reminderId: r.id, action: "auto_resolved", at, detail: { source: key.source } });
    return this.repo.updateReminder(accountId, r.id, { status: "completed", completedAt: at });
  }

  /* ---------------- actions ---------------- */

  private async apply(accountId: string, id: string, fn: (r: Reminder, today: IsoDate) => ActionResult) {
    const r = await this.repo.getReminder(accountId, id);
    if (!r) throw new NotFoundError("Reminder not found");
    const today = await this.today(accountId);
    const result = fn(r, today);
    const saved = await this.repo.updateReminder(accountId, id, result.reminder);
    await this.repo.addEvent(accountId, { ...result.event, reminderId: id });
    if (result.logInteraction) await this.repo.recordInteraction(accountId, result.logInteraction);
    if (result.regenerate) await this.refresh(accountId);
    return saved;
  }

  complete(accountId: string, id: string, opts: { note?: string; logInteraction?: boolean } = {}) {
    return this.apply(accountId, id, (r, today) => completeReminder(r, { now: this.nowIso(), today, ...opts }));
  }
  reschedule(accountId: string, id: string, opts: { dueOn?: IsoDate; snooze?: SnoozePreset; dueTime?: string | null; reason?: string }) {
    return this.apply(accountId, id, (r, today) => {
      const dueOn = opts.dueOn ?? (opts.snooze ? snoozeDate(opts.snooze, today) : undefined);
      if (!dueOn) throw new ReminderActionError("Give a date or a snooze option");
      return rescheduleReminder(r, { now: this.nowIso(), today, dueOn, dueTime: opts.dueTime, reason: opts.reason });
    });
  }
  dismiss(accountId: string, id: string, opts: { reason?: string } = {}) {
    return this.apply(accountId, id, (r) => dismissReminder(r, { now: this.nowIso(), ...opts }));
  }
  reopen(accountId: string, id: string) {
    return this.apply(accountId, id, (r) => reopenReminder(r, { now: this.nowIso() }));
  }
  customize(accountId: string, id: string, patch: ReminderCustomization) {
    return this.apply(accountId, id, (r) => customizeReminder(r, patch, { now: this.nowIso() }));
  }
  history(accountId: string, id: string) {
    return this.repo.listEvents(accountId, id);
  }

  /* ---------------- frequencies and check-ins ---------------- */

  listPolicies(accountId: string) {
    return this.repo.listPolicies(accountId);
  }
  async setPolicy(accountId: string, p: Omit<FollowUpPolicy, "id"> & { id?: string }) {
    if (!Number.isInteger(p.everyDays) || p.everyDays < 1 || p.everyDays > 730) throw new ReminderActionError("Frequency must be 1 to 730 days");
    if (p.scope === "contact" && !p.contactId) throw new ReminderActionError("contactId required");
    if (p.scope === "office" && !p.officeId) throw new ReminderActionError("officeId required");
    const saved = await this.repo.upsertPolicy(accountId, p);
    await this.refresh(accountId);
    return saved;
  }
  async deletePolicy(accountId: string, id: string) {
    await this.repo.deletePolicy(accountId, id);
    await this.refresh(accountId);
  }
  listCheckInRules(accountId: string) {
    return this.repo.listCheckInRules(accountId);
  }
  async setCheckInRule(accountId: string, r: Omit<CheckInRule, "id"> & { id?: string }) {
    if (!r.contactId && !r.officeId) throw new ReminderActionError("A check-in needs a person or an office");
    if (r.cadence.every < 1) throw new ReminderActionError("Cadence must be at least 1");
    const saved = await this.repo.upsertCheckInRule(accountId, r);
    await this.refresh(accountId);
    return saved;
  }

  /* ---------------- visit planning ---------------- */

  async createVisitPlan(accountId: string, input: { visitOn: IsoDate; officeIds: string[]; title?: string }) {
    if (!input.officeIds.length) throw new ReminderActionError("Pick at least one office");
    const offices = await this.repo.listOffices(accountId);
    const known = new Map(offices.map((o) => [o.id, o]));
    for (const id of input.officeIds) if (!known.has(id)) throw new NotFoundError(`Unknown office ${id}`);
    const unique = [...new Set(input.officeIds)];
    const plan = await this.repo.createVisitPlan(accountId, {
      title: input.title ?? null,
      visitOn: input.visitOn,
      stops: unique.map((officeId, i) => ({ officeId, position: i + 1 })),
      excludedContactIds: [],
      status: "planned",
    });
    for (const s of plan.stops) {
      await this.upsertSourcedReminder(accountId, {
        kind: "office_visit",
        title: `Visit ${known.get(s.officeId)!.name}`,
        dueOn: plan.visitOn,
        officeId: s.officeId,
        source: "visit_plan",
        sourceId: `${plan.id}:${s.officeId}`,
      });
    }
    return plan;
  }

  async getVisitChecklist(accountId: string, planId: string) {
    const plan = await this.repo.getVisitPlan(accountId, planId);
    if (!plan) throw new NotFoundError("Visit plan not found");
    const [contacts, offices, occasions, interactions, reminders, gifts, checklistState] = await Promise.all([
      this.repo.listContacts(accountId),
      this.repo.listOffices(accountId),
      this.repo.listOccasions(accountId),
      this.repo.listInteractions(accountId),
      this.repo.listReminders(accountId, { status: "open" }),
      this.repo.listGifts(accountId),
      this.repo.listChecklistState(accountId, planId),
    ]);
    // Don't list the visit itself as an outstanding follow-up.
    const notThisPlan = reminders.filter((r) => !(r.source === "visit_plan" && r.sourceId?.startsWith(`${planId}:`)));
    return { plan, checklist: buildVisitChecklist(plan, { contacts, offices, occasions, interactions, reminders: notThisPlan, gifts, checklistState }) };
  }

  async setChecklistItem(accountId: string, planId: string, item: { officeId: string; key: string; section: ChecklistSection; checked?: boolean; removed?: boolean }) {
    const state = await this.repo.listChecklistState(accountId, planId);
    const prev = state.find((s) => s.key === item.key && s.officeId === item.officeId);
    await this.repo.upsertChecklistState(accountId, planId, {
      key: item.key,
      officeId: item.officeId,
      section: item.section,
      checked: item.checked ?? prev?.checked ?? false,
      removed: item.removed ?? prev?.removed ?? false,
      label: prev?.label,
      custom: prev?.custom ?? false,
    });
  }

  async addChecklistItem(accountId: string, planId: string, item: { officeId: string; section: ChecklistSection; label: string }) {
    if (!item.label.trim()) throw new ReminderActionError("Label can't be empty");
    const key = `custom:${crypto.randomUUID()}`;
    await this.repo.upsertChecklistState(accountId, planId, { key, officeId: item.officeId, section: item.section, label: item.label.trim(), checked: false, removed: false, custom: true });
    return key;
  }

  async updateVisitPlan(accountId: string, planId: string, patch: { officeIds?: string[]; visitOn?: IsoDate; excludedContactIds?: string[]; status?: "planned" | "done" | "cancelled" }) {
    const plan = await this.repo.getVisitPlan(accountId, planId);
    if (!plan) throw new NotFoundError("Visit plan not found");
    const updated = await this.repo.updateVisitPlan(accountId, planId, {
      ...(patch.officeIds ? { stops: [...new Set(patch.officeIds)].map((officeId, i) => ({ officeId, position: i + 1 })) } : {}),
      ...(patch.visitOn ? { visitOn: patch.visitOn } : {}),
      ...(patch.excludedContactIds ? { excludedContactIds: patch.excludedContactIds } : {}),
      ...(patch.status ? { status: patch.status } : {}),
    });
    // Keep the office_visit reminders in step with the plan.
    const offices = new Map((await this.repo.listOffices(accountId)).map((o) => [o.id, o]));
    const keep = new Set(updated.stops.map((s) => s.officeId));
    for (const s of plan.stops) {
      if (!keep.has(s.officeId) || updated.status === "cancelled") {
        const r = await this.repo.findReminderByKey(accountId, sourcedDedupeKey({ source: "visit_plan", kind: "office_visit", sourceId: `${planId}:${s.officeId}` }));
        if (r?.status === "open") await this.dismiss(accountId, r.id, { reason: updated.status === "cancelled" ? "visit cancelled" : "office removed from plan" });
      }
    }
    if (updated.status === "planned") {
      for (const s of updated.stops) {
        await this.upsertSourcedReminder(accountId, { kind: "office_visit", title: `Visit ${offices.get(s.officeId)?.name ?? "office"}`, dueOn: updated.visitOn, officeId: s.officeId, source: "visit_plan", sourceId: `${planId}:${s.officeId}` });
      }
    }
    return updated;
  }

  /** Straight-line ordering only; real routes need the route planning integration. */
  async suggestStopOrder(accountId: string, planId: string, start?: { lat: number; lng: number }) {
    const plan = await this.repo.getVisitPlan(accountId, planId);
    if (!plan) throw new NotFoundError("Visit plan not found");
    const offices = (await this.repo.listOffices(accountId)).filter((o) => plan.stops.some((s) => s.officeId === o.id));
    return suggestStopOrderByDistance(offices, start);
  }

  /* ---------------- briefing, notifications, integrations ---------------- */

  async dailyBriefing(accountId: string) {
    const v = await this.views(accountId);
    const [contacts, offices, plans] = await Promise.all([
      this.repo.listContacts(accountId),
      this.repo.listOffices(accountId),
      this.repo.listVisitPlans(accountId, { from: v.date, to: v.date }),
    ]);
    const planToday = plans.find((p) => p.status === "planned");
    const visitToday = planToday ? (await this.getVisitChecklist(accountId, planToday.id)).checklist : null;
    const facts = buildBriefingFacts({ today: v.date, views: v, contacts, offices, visitToday });
    return generateDailyBriefing(v.date, facts, this.llm);
  }

  async plannedNotifications(accountId: string) {
    const [reminders, prefs, states] = await Promise.all([
      this.repo.listReminders(accountId, { status: "open" }),
      this.repo.getNotificationPrefs(accountId),
      this.repo.getIntegrationStates(accountId),
    ]);
    const today = await this.today(accountId);
    const push = defaultIntegrationStates(states).find((s) => s.id === "web_push")!;
    return {
      delivery: push.status === "verified" ? "web_push" : "in_app_only",
      notifications: planNotifications(reminders, today, prefs),
    };
  }

  async integrations(accountId: string) {
    return defaultIntegrationStates(await this.repo.getIntegrationStates(accountId));
  }

  /** Visit plans in a date range, for the calendar. */
  async listVisitPlans(accountId: string, from: IsoDate, days = 31) {
    return this.repo.listVisitPlans(accountId, { from, to: addDays(from, days) });
  }
}
