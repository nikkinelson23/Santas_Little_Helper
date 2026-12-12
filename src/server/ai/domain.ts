/**
 * Read model the AI features need. The database thread owns the real schema;
 * its data layer implements `RelationshipReader` (Postgres + RLS) and the
 * in-memory version in ./memory-store.ts backs tests and demos.
 * Field names follow the architecture plan's data model.
 */

export type SubjectType = "person" | "organization";
export interface SubjectRef {
  type: SubjectType;
  id: string;
}

export interface Person {
  id: string;
  firstName: string;
  lastName?: string;
  nickname?: string;
  contactCadenceDays?: number;
  lastContactedAt?: string; // ISO date
}

export interface Organization {
  id: string;
  name: string;
  kind: "business" | "office" | "school" | "club" | "family";
  address?: string;
  aliases?: string[];
}

export interface Affiliation {
  personId: string;
  organizationId: string;
  roleTitle?: string;
  endDate?: string;
}

export const PREFERENCE_CATEGORIES = [
  "coffee_drinks",
  "restaurants",
  "foods",
  "snacks_desserts",
  "colors",
  "flowers",
  "hobbies",
  "sports_teams",
  "conversation",
  "family_pets",
  "dietary",
  "allergies",
  "avoid",
  "office_treats",
  "office_preferences",
  "other",
] as const;
/** Matches preference_categories.is_sensitive in the Nice List schema. */
export const SENSITIVE_CATEGORIES: readonly PreferenceCategory[] = ["dietary", "allergies", "avoid"];
export type PreferenceCategory = (typeof PREFERENCE_CATEGORIES)[number];

export type Sentiment = "likes" | "dislikes" | "avoid" | "neutral";
export type DataSource = "manual" | "voice" | "share_form" | "import";

export interface Preference {
  id: string;
  subject: SubjectRef;
  category: PreferenceCategory;
  value: string;
  sentiment: Sentiment;
  source: DataSource;
  confirmedAt?: string;
}

export type DateKind = "birthday" | "anniversary" | "work_anniversary" | "event" | "custom";
export interface ImportantDate {
  id: string;
  subject: SubjectRef;
  kind: DateKind;
  label?: string;
  month: number;
  day: number;
  year?: number;
  /** One-off events (a recital) have a year and don't recur. */
  recurring: boolean;
}

export type InteractionKind = "conversation" | "visit" | "call" | "meal" | "event" | "message" | "delivery" | "other";
export interface Interaction {
  id: string;
  kind: InteractionKind;
  occurredOn: string; // ISO date
  summary: string;
  body?: string;
  personIds: string[];
  organizationIds: string[];
  createdFrom: "manual" | "voice";
}

/** A treat or gift given (or an idea). Owned by the appreciation thread. */
export interface Gift {
  id: string;
  recipient: SubjectRef;
  direction: "given" | "received" | "idea";
  description: string;
  occasion?: string;
  givenOn?: string;
  reaction?: string;
}

export interface Reminder {
  id: string;
  subject?: SubjectRef;
  kind: "follow_up" | "date" | "cadence" | "gift";
  title: string;
  dueOn: string; // ISO date
  status: "open" | "done" | "dismissed" | "snoozed";
}

export interface RelationshipReader {
  listPeople(): Promise<Person[]>;
  listOrganizations(): Promise<Organization[]>;
  listAffiliations(): Promise<Affiliation[]>;
  listPreferences(subject?: SubjectRef): Promise<Preference[]>;
  listImportantDates(subject?: SubjectRef): Promise<ImportantDate[]>;
  listInteractions(filter?: { personId?: string; organizationId?: string }): Promise<Interaction[]>;
  listGifts(recipient?: SubjectRef): Promise<Gift[]>;
  listReminders(filter?: { status?: Reminder["status"] }): Promise<Reminder[]>;
}

export function personName(p: Person): string {
  return [p.firstName, p.lastName].filter(Boolean).join(" ");
}
