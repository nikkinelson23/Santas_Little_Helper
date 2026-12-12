/**
 * Supabase adapters for the assistant. Pass a per-request client created from
 * the user's session so RLS applies (never the service-role client).
 *
 * Gifts and reminders belong to the appreciation and Checking It Twice
 * features; their readers/writers are injected rather than queried here.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  Affiliation, Gift, ImportantDate, Interaction, Organization, Person, Preference, PreferenceCategory,
  RelationshipReader, Reminder, SubjectRef,
} from "../domain";
import type { RelationshipWriter, SourceTag } from "../voice/apply";
import type { VoiceNoteRecord, VoiceNoteRepo } from "../voice/pipeline";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const subjectOf = (r: Row): SubjectRef => (r.person_id ? { type: "person", id: r.person_id } : { type: "organization", id: r.organization_id });
const subjectCols = (s: SubjectRef): Row => (s.type === "person" ? { person_id: s.id, organization_id: null } : { person_id: null, organization_id: s.id });

async function rows(q: PromiseLike<{ data: Row[] | null; error: { message: string } | null }>): Promise<Row[]> {
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return data ?? [];
}

/** Gifts (appreciation feature) and reminders (Checking It Twice). Empty until those are connected. */
export interface ExternalReaders {
  listGifts?(recipient?: SubjectRef): Promise<Gift[]>;
  listReminders?(filter?: { status?: Reminder["status"] }): Promise<Reminder[]>;
}

export class SupabaseReader implements RelationshipReader {
  constructor(private readonly db: SupabaseClient, private readonly external: ExternalReaders = {}) {}

  async listPeople(): Promise<Person[]> {
    return (await rows(this.db.from("people").select("id, first_name, last_name, nickname, contact_cadence_days, last_contacted_at").is("archived_at", null))).map((r) => ({
      id: r.id, firstName: r.first_name, lastName: r.last_name ?? undefined, nickname: r.nickname ?? undefined,
      contactCadenceDays: r.contact_cadence_days ?? undefined, lastContactedAt: r.last_contacted_at?.slice(0, 10),
    }));
  }
  async listOrganizations(): Promise<Organization[]> {
    return (await rows(this.db.from("organizations").select("id, name, kind, address_line1").is("archived_at", null))).map((r) => ({
      id: r.id, name: r.name, kind: r.kind === "office" ? "office" : "business", address: r.address_line1 ?? undefined,
    }));
  }
  async listAffiliations(): Promise<Affiliation[]> {
    return (await rows(this.db.from("affiliations").select("person_id, organization_id, role_title, end_date"))).map((r) => ({
      personId: r.person_id, organizationId: r.organization_id, roleTitle: r.role_title ?? undefined, endDate: r.end_date ?? undefined,
    }));
  }
  async listPreferences(subject?: SubjectRef): Promise<Preference[]> {
    let q = this.db.from("preferences").select("id, person_id, organization_id, value, sentiment, source, confirmed_at, preference_categories(slug)").not("confirmed_at", "is", null);
    if (subject) q = q.eq(subject.type === "person" ? "person_id" : "organization_id", subject.id);
    return (await rows(q)).map((r) => ({
      id: r.id, subject: subjectOf(r), category: (r.preference_categories?.slug ?? "other") as PreferenceCategory,
      value: r.value, sentiment: r.sentiment, source: r.source === "ai_suggestion" ? "voice" : r.source, confirmedAt: r.confirmed_at,
    }));
  }
  async listImportantDates(subject?: SubjectRef): Promise<ImportantDate[]> {
    let q = this.db.from("important_dates").select("id, person_id, organization_id, kind, label, month, day, year, recurs_yearly");
    if (subject) q = q.eq(subject.type === "person" ? "person_id" : "organization_id", subject.id);
    return (await rows(q)).map((r) => ({
      id: r.id, subject: subjectOf(r), kind: r.kind === "office_anniversary" ? "anniversary" : r.kind, label: r.label ?? undefined,
      month: r.month, day: r.day, year: r.year ?? undefined, recurring: r.recurs_yearly,
    }));
  }
  async listInteractions(filter?: { personId?: string; organizationId?: string }): Promise<Interaction[]> {
    let q = this.db.from("interactions").select("id, kind, occurred_at, summary, body, source, interaction_participants!inner(person_id, organization_id)").eq("status", "completed").order("occurred_at", { ascending: false }).limit(500);
    if (filter?.personId) q = q.eq("interaction_participants.person_id", filter.personId);
    if (filter?.organizationId) q = q.eq("interaction_participants.organization_id", filter.organizationId);
    const data = await rows(q);
    // With an !inner filter only matching participants come back, so fetch the full list per interaction.
    const ids = data.map((r) => r.id);
    const parts = ids.length ? await rows(this.db.from("interaction_participants").select("interaction_id, person_id, organization_id").in("interaction_id", ids)) : [];
    return data.map((r) => ({
      id: r.id, kind: r.kind, occurredOn: String(r.occurred_at).slice(0, 10), summary: r.summary ?? "", body: r.body ?? undefined,
      personIds: parts.filter((p) => p.interaction_id === r.id && p.person_id).map((p) => p.person_id),
      organizationIds: parts.filter((p) => p.interaction_id === r.id && p.organization_id).map((p) => p.organization_id),
      createdFrom: r.source === "voice" ? "voice" : "manual",
    }));
  }
  async listGifts(recipient?: SubjectRef) { return this.external.listGifts?.(recipient) ?? []; }
  async listReminders(filter?: { status?: Reminder["status"] }) { return this.external.listReminders?.(filter) ?? []; }
}

export type ExternalWriters = Pick<RelationshipWriter, "recordAppreciation" | "addGestureIdea" | "upsertSourcedReminder">;

export class SupabaseWriter implements RelationshipWriter {
  private categoryIds: Map<string, string> | null = null;
  recordAppreciation?: RelationshipWriter["recordAppreciation"];
  addGestureIdea?: RelationshipWriter["addGestureIdea"];
  upsertSourcedReminder?: RelationshipWriter["upsertSourcedReminder"];
  constructor(private readonly db: SupabaseClient, external: ExternalWriters = {}) {
    this.recordAppreciation = external.recordAppreciation;
    this.addGestureIdea = external.addGestureIdea;
    this.upsertSourcedReminder = external.upsertSourcedReminder;
  }

  private async one(q: PromiseLike<{ data: Row | null; error: { message: string } | null }>): Promise<Row> {
    const { data, error } = await q;
    if (error || !data) throw new Error(error?.message ?? "No row returned");
    return data;
  }
  private async categoryId(slug: string): Promise<string> {
    if (!this.categoryIds) this.categoryIds = new Map((await rows(this.db.from("preference_categories").select("id, slug"))).map((r) => [r.slug, r.id]));
    return this.categoryIds.get(slug) ?? this.categoryIds.get("other")!;
  }

  async createPerson(input: { firstName: string; lastName?: string; organizationId?: string }, _tag: SourceTag) {
    const p = await this.one(this.db.from("people").insert({ first_name: input.firstName, last_name: input.lastName ?? null }).select("id").single());
    if (input.organizationId) await rows(this.db.from("affiliations").insert({ person_id: p.id, organization_id: input.organizationId }).select("person_id"));
    return p.id as string;
  }
  async createOrganization(input: { name: string }, _tag: SourceTag) {
    return (await this.one(this.db.from("organizations").insert({ name: input.name, kind: "office" }).select("id").single())).id as string;
  }
  async addPreference(input: { subject: SubjectRef; category: PreferenceCategory; value: string; sentiment: Preference["sentiment"] }, tag: SourceTag) {
    const row = { ...subjectCols(input.subject), category_id: await this.categoryId(input.category), value: input.value, sentiment: input.sentiment, source: "voice", source_ref: tag.voiceNoteId, confirmed_at: new Date().toISOString() };
    return (await this.one(this.db.from("preferences").insert(row).select("id").single())).id as string;
  }
  async replacePreference(existingId: string, input: { value: string; sentiment: Preference["sentiment"] }, tag: SourceTag) {
    // Only reached when the user chose "replace" on the review screen.
    await this.one(this.db.from("preferences").update({ value: input.value, sentiment: input.sentiment, source: "voice", source_ref: tag.voiceNoteId, confirmed_at: new Date().toISOString() }).eq("id", existingId).select("id").single());
  }
  async upsertImportantDate(input: { subject: SubjectRef; kind: string; label?: string; month: number; day: number; year?: number; recurring: boolean; replaceId?: string }, _tag: SourceTag) {
    const kind = input.kind === "event" ? "custom" : input.kind;
    const row = { ...subjectCols(input.subject), kind, label: input.label ?? (kind === "custom" ? "Occasion" : null), month: input.month, day: input.day, year: input.year ?? null, recurs_yearly: input.recurring, source: "voice" };
    if (input.replaceId) return (await this.one(this.db.from("important_dates").update(row).eq("id", input.replaceId).select("id").single())).id as string;
    return (await this.one(this.db.from("important_dates").insert(row).select("id").single())).id as string;
  }
  async createInteraction(input: { kind: "visit"; occurredOn: string; summary: string; body?: string; personIds: string[]; organizationIds: string[] }, tag: SourceTag) {
    // Idempotent per voice note: re-saving reuses the visit.
    const existing = await rows(this.db.from("interactions").select("id").eq("source", "voice").eq("source_ref", tag.voiceNoteId).limit(1));
    if (existing[0]) return existing[0].id as string;
    const i = await this.one(this.db.from("interactions").insert({ kind: "visit", status: "completed", occurred_at: `${input.occurredOn}T12:00:00Z`, summary: input.summary, body: input.body ?? null, source: "voice", source_ref: tag.voiceNoteId }).select("id").single());
    const parts = [...input.personIds.map((id) => ({ interaction_id: i.id, person_id: id })), ...input.organizationIds.map((id) => ({ interaction_id: i.id, organization_id: id }))];
    if (parts.length) await rows(this.db.from("interaction_participants").insert(parts).select("id"));
    return i.id as string;
  }
  async linkVoiceNote(voiceNoteId: string, interactionId: string | null, summary: string) {
    await this.one(this.db.from("voice_notes").update({ linked_interaction_id: interactionId, ai_summary: summary }).eq("id", voiceNoteId).select("id").single());
  }
}

const toRecord = (r: Row): VoiceNoteRecord => ({
  id: r.id, status: r.status, audioPath: r.audio_path, transcript: r.transcript, extraction: r.extraction, review: r.review, result: r.result, error: r.error,
  startedFrom: r.started_from_person_id ? { type: "person", id: r.started_from_person_id } : r.started_from_organization_id ? { type: "organization", id: r.started_from_organization_id } : null,
});

export class SupabaseVoiceNoteRepo implements VoiceNoteRepo {
  constructor(private readonly db: SupabaseClient) {}
  async create(input: { audioPath: string | null; startedFrom: VoiceNoteRecord["startedFrom"]; transcript?: string }) {
    const { data, error } = await this.db.from("voice_notes").insert({
      audio_path: input.audioPath, transcript: input.transcript ?? null, status: input.transcript ? "extracting" : "transcribing",
      started_from_person_id: input.startedFrom?.type === "person" ? input.startedFrom.id : null,
      started_from_organization_id: input.startedFrom?.type === "organization" ? input.startedFrom.id : null,
    }).select("*").single();
    if (error || !data) throw new Error(error?.message ?? "insert failed");
    return toRecord(data);
  }
  async get(id: string) {
    const { data } = await this.db.from("voice_notes").select("*").eq("id", id).maybeSingle();
    return data ? toRecord(data) : null;
  }
  async update(id: string, patch: Partial<Omit<VoiceNoteRecord, "id">>) {
    const row: Row = {};
    if ("status" in patch) row.status = patch.status;
    if ("audioPath" in patch) row.audio_path = patch.audioPath;
    if ("transcript" in patch) row.transcript = patch.transcript;
    if ("extraction" in patch) row.extraction = patch.extraction;
    if ("review" in patch) row.review = patch.review;
    if ("result" in patch) row.result = patch.result;
    if ("error" in patch) row.error = patch.error;
    const { data, error } = await this.db.from("voice_notes").update(row).eq("id", id).select("*").single();
    if (error || !data) throw new Error(error?.message ?? "update failed");
    return toRecord(data);
  }
}
