/**
 * Storage port. The Supabase implementation maps these to the tables in
 * supabase/migrations/*_checking_it_twice.sql (RLS scopes every query to the
 * caller's account). MemoryRepository is used by tests and the demo.
 *
 * Read-only methods at the bottom come from sibling features (contact &
 * office profiles, appreciation/gifts). Map their rows onto these views.
 */
import type { IsoDate } from "../domain/dates";
import type { NewReminder } from "../domain/engine";
import type { IntegrationId, IntegrationState } from "../domain/integrations";
import type { NotificationPrefs } from "../domain/notifications";
import type {
  CheckInRule,
  ContactView,
  FollowUpPolicy,
  InteractionView,
  OccasionView,
  OfficeView,
  Reminder,
  ReminderEvent,
  ReminderSettings,
} from "../domain/types";
import type { GiftView, StoredChecklistState, VisitStop } from "../domain/visit-planner";

export interface VisitPlanRecord {
  id: string;
  title?: string | null;
  visitOn: IsoDate;
  stops: VisitStop[];
  excludedContactIds: string[];
  status: "planned" | "done" | "cancelled";
}

export interface Repository {
  getSettings(accountId: string): Promise<ReminderSettings>;
  saveSettings(accountId: string, s: ReminderSettings): Promise<void>;
  getNotificationPrefs(accountId: string): Promise<NotificationPrefs>;

  listReminders(accountId: string, filter?: { status?: Reminder["status"] }): Promise<Reminder[]>;
  getReminder(accountId: string, id: string): Promise<Reminder | null>;
  findReminderByKey(accountId: string, dedupeKey: string): Promise<Reminder | null>;
  insertReminder(accountId: string, r: NewReminder): Promise<Reminder>;
  updateReminder(accountId: string, id: string, patch: Partial<Reminder>): Promise<Reminder>;
  addEvent(accountId: string, e: Omit<ReminderEvent, "id">): Promise<void>;
  listEvents(accountId: string, reminderId: string): Promise<ReminderEvent[]>;

  listPolicies(accountId: string): Promise<FollowUpPolicy[]>;
  upsertPolicy(accountId: string, p: Omit<FollowUpPolicy, "id"> & { id?: string }): Promise<FollowUpPolicy>;
  deletePolicy(accountId: string, id: string): Promise<void>;

  listCheckInRules(accountId: string): Promise<CheckInRule[]>;
  upsertCheckInRule(accountId: string, r: Omit<CheckInRule, "id"> & { id?: string }): Promise<CheckInRule>;

  createVisitPlan(accountId: string, p: Omit<VisitPlanRecord, "id">): Promise<VisitPlanRecord>;
  getVisitPlan(accountId: string, id: string): Promise<VisitPlanRecord | null>;
  updateVisitPlan(accountId: string, id: string, patch: Partial<Omit<VisitPlanRecord, "id">>): Promise<VisitPlanRecord>;
  listVisitPlans(accountId: string, range?: { from: IsoDate; to: IsoDate }): Promise<VisitPlanRecord[]>;
  listChecklistState(accountId: string, planId: string): Promise<StoredChecklistState[]>;
  upsertChecklistState(accountId: string, planId: string, s: StoredChecklistState): Promise<void>;

  getIntegrationStates(accountId: string): Promise<Partial<Record<IntegrationId, IntegrationState>>>;

  // ---- owned by sibling features (read, plus logging an interaction) ----
  listContacts(accountId: string): Promise<ContactView[]>;
  listOffices(accountId: string): Promise<OfficeView[]>;
  listOccasions(accountId: string): Promise<OccasionView[]>;
  listInteractions(accountId: string): Promise<InteractionView[]>;
  listGifts(accountId: string): Promise<GiftView[]>;
  recordInteraction(accountId: string, i: Omit<InteractionView, "id">): Promise<void>;
}
