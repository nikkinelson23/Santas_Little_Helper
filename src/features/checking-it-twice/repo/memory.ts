import { randomUUID } from "node:crypto";
import type { NewReminder } from "../domain/engine";
import type { IntegrationId, IntegrationState } from "../domain/integrations";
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

interface AccountData {
  settings: ReminderSettings;
  prefs: NotificationPrefs;
  reminders: Reminder[];
  events: ReminderEvent[];
  policies: FollowUpPolicy[];
  rules: CheckInRule[];
  plans: VisitPlanRecord[];
  checklist: Map<string, StoredChecklistState[]>;
  integrations: Partial<Record<IntegrationId, IntegrationState>>;
  contacts: ContactView[];
  offices: OfficeView[];
  occasions: OccasionView[];
  interactions: InteractionView[];
  gifts: GiftView[];
}

export class MemoryRepository implements Repository {
  private data = new Map<string, AccountData>();

  account(accountId: string): AccountData {
    let d = this.data.get(accountId);
    if (!d) {
      d = {
        settings: structuredClone(DEFAULT_SETTINGS),
        prefs: { ...DEFAULT_NOTIFICATION_PREFS },
        reminders: [],
        events: [],
        policies: [],
        rules: [],
        plans: [],
        checklist: new Map(),
        integrations: {},
        contacts: [],
        offices: [],
        occasions: [],
        interactions: [],
        gifts: [],
      };
      this.data.set(accountId, d);
    }
    return d;
  }

  async getSettings(a: string) { return structuredClone(this.account(a).settings); }
  async saveSettings(a: string, s: ReminderSettings) { this.account(a).settings = structuredClone(s); }
  async getNotificationPrefs(a: string) { return { ...this.account(a).prefs }; }

  async listReminders(a: string, f?: { status?: Reminder["status"] }) {
    return this.account(a).reminders.filter((r) => !f?.status || r.status === f.status).map((r) => ({ ...r }));
  }
  async getReminder(a: string, id: string) { const r = this.account(a).reminders.find((x) => x.id === id); return r ? { ...r } : null; }
  async findReminderByKey(a: string, k: string) { const r = this.account(a).reminders.find((x) => x.dedupeKey === k); return r ? { ...r } : null; }
  async insertReminder(a: string, r: NewReminder) {
    const d = this.account(a);
    if (d.reminders.some((x) => x.dedupeKey === r.dedupeKey)) throw new Error(`duplicate dedupe_key ${r.dedupeKey}`); // mirrors the unique index
    const row = { ...r, id: randomUUID() };
    d.reminders.push(row);
    return { ...row };
  }
  async updateReminder(a: string, id: string, patch: Partial<Reminder>) {
    const d = this.account(a);
    const i = d.reminders.findIndex((x) => x.id === id);
    if (i === -1) throw new Error("not found");
    d.reminders[i] = { ...d.reminders[i], ...patch, id };
    return { ...d.reminders[i] };
  }
  async addEvent(a: string, e: Omit<ReminderEvent, "id">) { this.account(a).events.push({ ...e, id: randomUUID() }); }
  async listEvents(a: string, rid: string) { return this.account(a).events.filter((e) => e.reminderId === rid); }

  async listPolicies(a: string) { return [...this.account(a).policies]; }
  async upsertPolicy(a: string, p: Omit<FollowUpPolicy, "id"> & { id?: string }) {
    const d = this.account(a);
    const existing = d.policies.find((x) => (p.id && x.id === p.id) || (x.scope === p.scope && (x.contactId ?? null) === (p.contactId ?? null) && (x.officeId ?? null) === (p.officeId ?? null)));
    if (existing) { Object.assign(existing, p, { id: existing.id }); return { ...existing }; }
    const row = { ...p, id: p.id ?? randomUUID() };
    d.policies.push(row);
    return { ...row };
  }
  async deletePolicy(a: string, id: string) { const d = this.account(a); d.policies = d.policies.filter((p) => p.id !== id); }

  async listCheckInRules(a: string) { return [...this.account(a).rules]; }
  async upsertCheckInRule(a: string, r: Omit<CheckInRule, "id"> & { id?: string }) {
    const d = this.account(a);
    const existing = r.id ? d.rules.find((x) => x.id === r.id) : undefined;
    if (existing) { Object.assign(existing, r); return { ...existing }; }
    const row = { ...r, id: r.id ?? randomUUID() };
    d.rules.push(row);
    return { ...row };
  }

  async createVisitPlan(a: string, p: Omit<VisitPlanRecord, "id">) { const row = { ...p, id: randomUUID() }; this.account(a).plans.push(row); return structuredClone(row); }
  async getVisitPlan(a: string, id: string) { const p = this.account(a).plans.find((x) => x.id === id); return p ? structuredClone(p) : null; }
  async updateVisitPlan(a: string, id: string, patch: Partial<Omit<VisitPlanRecord, "id">>) {
    const p = this.account(a).plans.find((x) => x.id === id);
    if (!p) throw new Error("not found");
    Object.assign(p, patch);
    return structuredClone(p);
  }
  async listVisitPlans(a: string, range?: { from: string; to: string }) {
    return this.account(a).plans.filter((p) => !range || (p.visitOn >= range.from && p.visitOn <= range.to)).map((p) => structuredClone(p));
  }
  async listChecklistState(a: string, planId: string) { return [...(this.account(a).checklist.get(planId) ?? [])]; }
  async upsertChecklistState(a: string, planId: string, s: StoredChecklistState) {
    const m = this.account(a).checklist;
    const list = m.get(planId) ?? [];
    const i = list.findIndex((x) => x.key === s.key && x.officeId === s.officeId);
    if (i === -1) list.push(s); else list[i] = s;
    m.set(planId, list);
  }

  async getIntegrationStates(a: string) { return { ...this.account(a).integrations }; }

  async listContacts(a: string) { return [...this.account(a).contacts]; }
  async listOffices(a: string) { return [...this.account(a).offices]; }
  async listOccasions(a: string) { return [...this.account(a).occasions]; }
  async listInteractions(a: string) { return [...this.account(a).interactions]; }
  async listGifts(a: string) { return [...this.account(a).gifts]; }
  async recordInteraction(a: string, i: Omit<InteractionView, "id">) { this.account(a).interactions.push({ ...i, id: randomUUID() }); }
}
