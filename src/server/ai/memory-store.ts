/** In-memory RelationshipReader for tests, demos and the prototype. Fictional data only. */
import type {
  Affiliation, Gift, ImportantDate, Interaction, Organization, Person, Preference,
  RelationshipReader, Reminder, SubjectRef,
} from "./domain";

export interface StoreData {
  people: Person[];
  organizations: Organization[];
  affiliations: Affiliation[];
  preferences: Preference[];
  importantDates: ImportantDate[];
  interactions: Interaction[];
  gifts: Gift[];
  reminders: Reminder[];
}

const same = (a: SubjectRef, b: SubjectRef) => a.type === b.type && a.id === b.id;

export class InMemoryReader implements RelationshipReader {
  constructor(public data: StoreData) {}
  async listPeople() { return this.data.people; }
  async listOrganizations() { return this.data.organizations; }
  async listAffiliations() { return this.data.affiliations; }
  async listPreferences(subject?: SubjectRef) {
    return subject ? this.data.preferences.filter((p) => same(p.subject, subject)) : this.data.preferences;
  }
  async listImportantDates(subject?: SubjectRef) {
    return subject ? this.data.importantDates.filter((d) => same(d.subject, subject)) : this.data.importantDates;
  }
  async listInteractions(filter?: { personId?: string; organizationId?: string }) {
    return this.data.interactions.filter(
      (i) =>
        (!filter?.personId || i.personIds.includes(filter.personId)) &&
        (!filter?.organizationId || i.organizationIds.includes(filter.organizationId)),
    );
  }
  async listGifts(recipient?: SubjectRef) {
    return recipient ? this.data.gifts.filter((g) => same(g.recipient, recipient)) : this.data.gifts;
  }
  async listReminders(filter?: { status?: Reminder["status"] }) {
    return filter?.status ? this.data.reminders.filter((r) => r.status === filter.status) : this.data.reminders;
  }
}

/** Demo "today" the seed is written around. */
export const SEED_TODAY = "2026-12-12";

const P = (id: string): SubjectRef => ({ type: "person", id });
const O = (id: string): SubjectRef => ({ type: "organization", id });

/** Fictional cast. Any resemblance to real people or businesses is unintended. */
export function seedData(): StoreData {
  return {
    organizations: [
      { id: "org_oakwood", name: "Oakwood Insurance", kind: "office", address: "410 Maple Ave", aliases: ["Oakwood"] },
      { id: "org_brightwater", name: "Brightwater Dental", kind: "office", address: "88 Harbor St" },
      { id: "org_juniper", name: "Juniper Lane Studio", kind: "business" },
      { id: "org_harbor", name: "Harbor & Pine Realty", kind: "office" },
    ],
    people: [
      { id: "p_sarah_kim", firstName: "Sarah", lastName: "Kim", lastContactedAt: "2026-11-20" },
      { id: "p_tom_reyes", firstName: "Tom", lastName: "Reyes", lastContactedAt: "2026-11-20" },
      { id: "p_lena_ortiz", firstName: "Lena", lastName: "Ortiz" },
      { id: "p_priya_raman", firstName: "Priya", lastName: "Raman", lastContactedAt: "2026-12-03" },
      { id: "p_sarah_bell", firstName: "Sarah", lastName: "Bell" },
      { id: "p_jordan_avery", firstName: "Jordan", lastName: "Avery", lastContactedAt: "2026-10-28" },
      { id: "p_marcus_lee", firstName: "Marcus", lastName: "Lee", contactCadenceDays: 30, lastContactedAt: "2026-10-15" },
      { id: "p_dana_okafor", firstName: "Dana", lastName: "Okafor", lastContactedAt: "2026-11-01" },
    ],
    affiliations: [
      { personId: "p_sarah_kim", organizationId: "org_oakwood", roleTitle: "Office Manager" },
      { personId: "p_tom_reyes", organizationId: "org_oakwood", roleTitle: "Agent" },
      { personId: "p_lena_ortiz", organizationId: "org_oakwood", roleTitle: "Receptionist" },
      { personId: "p_priya_raman", organizationId: "org_brightwater", roleTitle: "Practice Manager" },
      { personId: "p_sarah_bell", organizationId: "org_brightwater", roleTitle: "Hygienist" },
      { personId: "p_jordan_avery", organizationId: "org_juniper", roleTitle: "Owner" },
      { personId: "p_marcus_lee", organizationId: "org_harbor", roleTitle: "Broker" },
      { personId: "p_dana_okafor", organizationId: "org_harbor", roleTitle: "Agent" },
    ],
    preferences: [
      { id: "pref_1", subject: P("p_sarah_kim"), category: "coffee_drinks", value: "Hot vanilla latte", sentiment: "likes", source: "manual" },
      { id: "pref_2", subject: P("p_tom_reyes"), category: "sports_teams", value: "Chicago Cubs", sentiment: "likes", source: "manual" },
      { id: "pref_3", subject: P("p_priya_raman"), category: "coffee_drinks", value: "Iced caramel macchiato", sentiment: "likes", source: "share_form" },
      { id: "pref_4", subject: P("p_jordan_avery"), category: "coffee_drinks", value: "Oat-milk latte", sentiment: "likes", source: "voice" },
      { id: "pref_5", subject: P("p_marcus_lee"), category: "snacks_desserts", value: "Dark chocolate", sentiment: "likes", source: "manual" },
      { id: "pref_6", subject: P("p_dana_okafor"), category: "dietary", value: "Gluten", sentiment: "avoid", source: "share_form" },
      { id: "pref_7", subject: P("p_lena_ortiz"), category: "allergies", value: "Tree nuts", sentiment: "avoid", source: "manual" },
      { id: "pref_8", subject: O("org_brightwater"), category: "office_treats", value: "Fruit platters", sentiment: "likes", source: "manual" },
    ],
    importantDates: [
      { id: "date_1", subject: P("p_tom_reyes"), kind: "birthday", month: 12, day: 18, recurring: true },
      { id: "date_2", subject: P("p_priya_raman"), kind: "birthday", month: 12, day: 22, recurring: true },
      { id: "date_3", subject: P("p_jordan_avery"), kind: "work_anniversary", label: "Studio opened", month: 1, day: 5, year: 2019, recurring: true },
      { id: "date_4", subject: P("p_dana_okafor"), kind: "birthday", month: 3, day: 9, recurring: true },
    ],
    interactions: [
      { id: "int_1", kind: "visit", occurredOn: "2026-11-20", summary: "Dropped off 2027 desk calendars.", body: "Tom said his son made the travel soccer team. Sarah was planning the office holiday lunch.", personIds: ["p_sarah_kim", "p_tom_reyes"], organizationIds: ["org_oakwood"], createdFrom: "voice" },
      { id: "int_2", kind: "visit", occurredOn: "2026-12-03", summary: "Lunch-and-learn for the front desk team.", body: "Priya is training two new hires in January.", personIds: ["p_priya_raman", "p_sarah_bell"], organizationIds: ["org_brightwater"], createdFrom: "manual" },
      { id: "int_3", kind: "visit", occurredOn: "2026-10-28", summary: "Toured the new studio space.", personIds: ["p_jordan_avery"], organizationIds: ["org_juniper"], createdFrom: "manual" },
      { id: "int_4", kind: "visit", occurredOn: "2026-11-01", summary: "Open house coffee drop.", personIds: ["p_dana_okafor"], organizationIds: ["org_harbor"], createdFrom: "manual" },
      { id: "int_5", kind: "call", occurredOn: "2026-10-15", summary: "Caught up on spring listings.", personIds: ["p_marcus_lee"], organizationIds: ["org_harbor"], createdFrom: "manual" },
    ],
    gifts: [
      { id: "gift_1", recipient: O("org_oakwood"), direction: "given", description: "Box of cinnamon rolls", givenOn: "2026-11-20", reaction: "Gone by noon" },
      { id: "gift_2", recipient: O("org_brightwater"), direction: "given", description: "Fruit platter", givenOn: "2026-12-03" },
      { id: "gift_3", recipient: P("p_tom_reyes"), direction: "idea", description: "Cubs spring training mug" },
      { id: "gift_4", recipient: O("org_harbor"), direction: "given", description: "Coffee and pastries for open house", givenOn: "2026-11-01" },
    ],
    reminders: [
      { id: "rem_1", subject: P("p_tom_reyes"), kind: "follow_up", title: "Send Tom the youth soccer sponsorship info", dueOn: "2026-12-01", status: "open" },
      { id: "rem_2", subject: P("p_priya_raman"), kind: "follow_up", title: "Bring Priya the new-hire welcome kit", dueOn: "2026-12-20", status: "open" },
      { id: "rem_3", subject: P("p_jordan_avery"), kind: "follow_up", title: "Intro Jordan to the Harbor & Pine team", dueOn: "2026-11-15", status: "done" },
    ],
  };
}
