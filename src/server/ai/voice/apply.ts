/**
 * Step 4 of the voice pipeline: save what the user accepted on the review screen.
 *
 * Only accepted items are written. An item that conflicts with stored data is
 * refused unless the user picked how to resolve it, and an existing value is
 * replaced only when the user chose "replace". Every write carries
 * source "voice" and the voice note id.
 */
import type { PreferenceCategory, SubjectRef } from "../domain";
import { isIsoDate } from "../dates";
import type { ReviewItem, ReviewPayload } from "./review";

export type Resolution = "add" | "replace" | "keep_existing";

export interface ItemDecision {
  accept: boolean;
  /** User edits from the card (value, date, detail, title). */
  edits?: Partial<ReviewItem["proposal"]> & { title?: string };
  /** Required for accepted items with status "conflict". */
  resolution?: Resolution;
}

export interface NewPersonInput {
  firstName: string;
  lastName?: string;
  organizationId?: string;
}

export interface ApplyDecisions {
  /** For entities with status "new" or "ambiguous": an existing id, or details for a new profile. */
  entities?: Record<string, { id: string } | { create: NewPersonInput | { name: string } }>;
  items: Record<string, ItemDecision>;
}

export interface SourceTag {
  source: "voice";
  voiceNoteId: string;
  /** Unique per suggestion, so re-saving the same note never duplicates. */
  sourceId: string;
}

/**
 * Write side. The real implementation calls the profiles data layer,
 * upsertSourcedReminder() from checking-it-twice, and the appreciation API.
 */
export interface RelationshipWriter {
  createPerson(input: NewPersonInput, tag: SourceTag): Promise<string>;
  createOrganization(input: { name: string }, tag: SourceTag): Promise<string>;
  addPreference(input: { subject: SubjectRef; category: PreferenceCategory; value: string; sentiment: "likes" | "dislikes" | "avoid" | "neutral" }, tag: SourceTag): Promise<string>;
  replacePreference(existingId: string, input: { value: string; sentiment: "likes" | "dislikes" | "avoid" | "neutral" }, tag: SourceTag): Promise<void>;
  upsertImportantDate(input: { subject: SubjectRef; kind: string; label?: string; month: number; day: number; year?: number; recurring: boolean; replaceId?: string }, tag: SourceTag): Promise<string>;
  createInteraction(input: { kind: "visit"; occurredOn: string; summary: string; body?: string; personIds: string[]; organizationIds: string[] }, tag: SourceTag): Promise<string>;
  /** Optional until the appreciation feature is connected; without it the item goes into the visit notes. */
  recordAppreciation?(input: { recipient: SubjectRef | null; description: string; givenOn: string; interactionId?: string }, tag: SourceTag): Promise<string>;
  addGestureIdea?(input: { recipient: SubjectRef | null; description: string }, tag: SourceTag): Promise<string>;
  /** Optional until Checking It Twice is connected; without it the follow-up goes into the visit notes. */
  upsertSourcedReminder?(input: { kind: "follow_up"; title: string; dueOn: string; contactId?: string; officeId?: string; notes?: string }, tag: SourceTag): Promise<string>;
  linkVoiceNote(voiceNoteId: string, interactionId: string | null, summary: string): Promise<void>;
}

export class ApplyError extends Error {
  constructor(message: string, public itemId?: string) {
    super(message);
  }
}

export interface ApplyResult {
  saved: { itemId: string; kind: string; recordId: string; replaced?: boolean }[];
  skipped: { itemId: string; reason: string }[];
  createdEntities: Record<string, string>;
}

export async function applyReview(
  voiceNoteId: string,
  review: ReviewPayload,
  decisions: ApplyDecisions,
  writer: RelationshipWriter,
): Promise<ApplyResult> {
  const result: ApplyResult = { saved: [], skipped: [], createdEntities: {} };
  const accepted = review.items.filter((i) => decisions.items[i.id]?.accept);

  // Validate everything before writing anything.
  for (const item of accepted) {
    const d = decisions.items[item.id]!;
    const date = d.edits?.dateIso ?? item.proposal.dateIso;
    if (item.status === "conflict" && !d.resolution) {
      throw new ApplyError(`"${item.title}" conflicts with saved information. Choose add, replace or keep existing.`, item.id);
    }
    if (item.status === "incomplete" && !d.edits) {
      throw new ApplyError(`"${item.title}" needs a detail or date before it can be saved.`, item.id);
    }
    if ((item.type === "follow_up" || item.type === "visit") && !isIsoDate(date)) {
      throw new ApplyError(`"${item.title}" needs a valid date.`, item.id);
    }
    const ent = item.subjectRef ? review.entities.find((e) => e.ref === item.subjectRef) : undefined;
    if (ent?.status === "ambiguous" && !decisions.entities?.[ent.ref]) {
      throw new ApplyError(`Confirm which ${ent.spokenName} "${item.title}" is about.`, item.id);
    }
  }

  // Resolve entities only once something referencing them is accepted.
  const refsInUse = new Set<string>();
  for (const item of accepted) {
    if (item.subjectRef) refsInUse.add(item.subjectRef);
    item.proposal.participantRefs?.forEach((r) => refsInUse.add(r));
  }
  const resolved = new Map<string, SubjectRef>();
  const orgForNewPeople = review.entities.find((e) => e.kind === "organization" && e.matchedId)?.matchedId ?? undefined;
  for (const e of review.entities) {
    if (!refsInUse.has(e.ref)) continue;
    const choice = decisions.entities?.[e.ref];
    const tag: SourceTag = { source: "voice", voiceNoteId, sourceId: `${voiceNoteId}:${e.ref}` };
    if (choice && "id" in choice) {
      resolved.set(e.ref, { type: e.kind, id: choice.id });
    } else if (e.matchedId && !choice) {
      resolved.set(e.ref, { type: e.kind, id: e.matchedId });
    } else {
      // New profile: from the user's details, or from the spoken name.
      let id: string;
      if (e.kind === "organization") {
        const name = choice && "create" in choice && "name" in choice.create ? choice.create.name : e.spokenName;
        id = await writer.createOrganization({ name }, tag);
      } else {
        const input: NewPersonInput =
          choice && "create" in choice && "firstName" in choice.create
            ? choice.create
            : { firstName: e.spokenName.split(" ")[0], lastName: e.spokenName.split(" ").slice(1).join(" ") || undefined, organizationId: orgForNewPeople };
        id = await writer.createPerson(input, tag);
      }
      result.createdEntities[e.ref] = id;
      resolved.set(e.ref, { type: e.kind, id });
    }
  }
  const subj = (ref: string | null) => (ref ? resolved.get(ref) ?? null : null);

  // Visit first, so appreciation can link to it.
  let interactionId: string | null = null;
  const ordered = [...accepted].sort((a, b) => (a.type === "visit" ? -1 : b.type === "visit" ? 1 : 0));
  const notes = accepted.filter((i) => i.type === "conversation_note").map((i) => decisions.items[i.id]!.edits?.detail ?? i.proposal.detail ?? i.title);
  // Items whose feature isn't connected yet are kept in the visit notes so nothing is lost.
  const notConnected = (i: ReviewItem) =>
    (i.type === "follow_up" && !writer.upsertSourcedReminder) ||
    (i.type === "appreciation" && !writer.recordAppreciation) ||
    (i.type === "gesture_idea" && !writer.addGestureIdea);
  for (const i of accepted.filter(notConnected)) {
    const d = decisions.items[i.id]!;
    const text = d.edits?.title ?? i.title;
    const date = d.edits?.dateIso ?? i.proposal.dateIso;
    notes.push(i.type === "follow_up" ? `Follow-up: ${text}${date ? ` (by ${date})` : ""}` : i.type === "appreciation" ? `Brought: ${i.proposal.detail ?? text}` : `Idea: ${i.proposal.detail ?? text}`);
  }

  for (const item of ordered) {
    const d = decisions.items[item.id]!;
    const p = { ...item.proposal, ...d.edits };
    const title = d.edits?.title ?? item.title;
    const tag: SourceTag = { source: "voice", voiceNoteId, sourceId: `${voiceNoteId}:${item.id}` };
    const subject = subj(item.subjectRef);

    if (d.resolution === "keep_existing") {
      result.skipped.push({ itemId: item.id, reason: "Kept the saved value" });
      continue;
    }
    if (item.status === "duplicate") {
      result.skipped.push({ itemId: item.id, reason: "Already saved" });
      continue;
    }
    if (notConnected(item)) {
      result.saved.push({ itemId: item.id, kind: "note", recordId: interactionId ?? voiceNoteId });
      continue;
    }

    switch (item.type) {
      case "preference": {
        if (!subject) throw new ApplyError(`No contact for "${title}".`, item.id);
        if (d.resolution === "replace" && item.existing[0]) {
          await writer.replacePreference(item.existing[0].id, { value: p.value!, sentiment: p.sentiment! }, tag);
          result.saved.push({ itemId: item.id, kind: "preference", recordId: item.existing[0].id, replaced: true });
        } else {
          const id = await writer.addPreference({ subject, category: p.category!, value: p.value!, sentiment: p.sentiment! }, tag);
          result.saved.push({ itemId: item.id, kind: "preference", recordId: id });
        }
        break;
      }
      case "important_date": {
        if (!subject) throw new ApplyError(`No contact for "${title}".`, item.id);
        const replaceId = d.resolution === "replace" ? item.existing[0]?.id : undefined;
        const id = await writer.upsertImportantDate(
          { subject, kind: p.dateKind!, label: p.label, month: p.month!, day: p.day!, year: p.year, recurring: p.dateKind !== "event", replaceId },
          tag,
        );
        result.saved.push({ itemId: item.id, kind: "important_date", recordId: id, replaced: !!replaceId });
        break;
      }
      case "visit": {
        const participants = (p.participantRefs ?? []).map(subj).filter((s): s is SubjectRef => !!s);
        const orgIds = [subject, ...participants].filter((s): s is SubjectRef => s?.type === "organization").map((s) => s.id);
        interactionId = await writer.createInteraction(
          {
            kind: "visit",
            occurredOn: p.dateIso!,
            summary: p.detail ?? review.summary,
            body: notes.length ? notes.map((n) => `- ${n}`).join("\n") : undefined,
            personIds: participants.filter((s) => s.type === "person").map((s) => s.id),
            organizationIds: [...new Set(orgIds)],
          },
          tag,
        );
        result.saved.push({ itemId: item.id, kind: "interaction", recordId: interactionId });
        break;
      }
      case "conversation_note": {
        // Stored in the visit's notes. Without a visit, kept on the voice note summary.
        result.saved.push({ itemId: item.id, kind: "note", recordId: interactionId ?? voiceNoteId });
        break;
      }
      case "appreciation": {
        const id = await writer.recordAppreciation!({ recipient: subject, description: p.detail ?? title, givenOn: p.dateIso ?? review.visitDate, interactionId: interactionId ?? undefined }, tag);
        result.saved.push({ itemId: item.id, kind: "appreciation", recordId: id });
        break;
      }
      case "gesture_idea": {
        const id = await writer.addGestureIdea!({ recipient: subject, description: p.detail ?? title }, tag);
        result.saved.push({ itemId: item.id, kind: "gesture_idea", recordId: id });
        break;
      }
      case "follow_up": {
        const id = await writer.upsertSourcedReminder!(
          {
            kind: "follow_up",
            title,
            dueOn: p.dateIso!,
            contactId: subject?.type === "person" ? subject.id : undefined,
            officeId: subject?.type === "organization" ? subject.id : undefined,
            notes: p.detail,
          },
          tag,
        );
        result.saved.push({ itemId: item.id, kind: "reminder", recordId: id });
        break;
      }
    }
  }
  for (const item of review.items) {
    if (!decisions.items[item.id]?.accept) result.skipped.push({ itemId: item.id, reason: "Not selected" });
  }
  await writer.linkVoiceNote(voiceNoteId, interactionId, review.summary);
  return result;
}
