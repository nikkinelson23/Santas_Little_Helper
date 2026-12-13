/**
 * Step 3 of the voice pipeline: check Claude's proposals before the user sees them.
 *
 * - Every item must be backed by words in the transcript, or it is unchecked and flagged.
 * - People and offices must match real records; unclear matches need a choice.
 * - New details are compared with what is already stored: duplicates are skipped,
 *   and conflicts need an explicit decision. Nothing is ever overwritten here.
 */
import type { Preference, PreferenceCategory, RelationshipReader, SubjectRef } from "../domain";
import { personName, SENSITIVE_CATEGORIES } from "../domain";
import { addDays, formatMonthDay, isIsoDate, isVagueDatePhrase, resolveOffsetPhrase } from "../dates";
import { overlap, quoteIsSupported, sameValue } from "../text";
import type { ExtractedItem, Extraction } from "./extract";

export type Section =
  | "Favorite Things"
  | "Important Dates"
  | "The Little Ledger"
  | "Making Spirits Bright"
  | "Checking It Twice";

const SECTION: Record<ExtractedItem["type"], Section> = {
  preference: "Favorite Things",
  important_date: "Important Dates",
  visit: "The Little Ledger",
  conversation_note: "The Little Ledger",
  appreciation: "Making Spirits Bright",
  gesture_idea: "Making Spirits Bright",
  follow_up: "Checking It Twice",
};

export interface EntityOption {
  id: string;
  name: string;
  detail?: string;
}

export interface ReviewEntity {
  ref: string;
  kind: "person" | "organization";
  spokenName: string;
  evidence: string;
  status: "matched" | "ambiguous" | "new";
  /** Current choice: an existing id, or null when it would be created as new. */
  matchedId: string | null;
  displayName: string;
  options: EntityOption[];
}

export type ItemStatus = "new" | "duplicate" | "conflict" | "unsupported" | "incomplete";

export interface ExistingValue {
  id: string;
  text: string;
  source: string;
}

export interface ReviewItem {
  id: string;
  type: ExtractedItem["type"];
  section: Section;
  /** "fact" = you said it. "suggestion" = an idea from the assistant. */
  basis: "fact" | "suggestion";
  title: string;
  subjectRef: string | null;
  subjectName: string | null;
  proposal: {
    category?: PreferenceCategory;
    sentiment?: "likes" | "dislikes" | "avoid" | "neutral";
    value?: string;
    dateKind?: string;
    label?: string;
    month?: number;
    day?: number;
    year?: number;
    dateIso?: string;
    datePhrase?: string;
    detail?: string;
    participantRefs?: string[];
  };
  evidence: string;
  evidenceVerified: boolean;
  status: ItemStatus;
  existing: ExistingValue[];
  /** Plain-language flags shown on the card. */
  notes: string[];
  /** Pre-checked on the review screen. */
  defaultSelected: boolean;
  /** Can't be saved until the user decides (conflict, missing date, unclear person). */
  needsDecision: string | null;
}

export interface ReviewPayload {
  /** "ai" = organized by Claude; "rules" = the free organizer. */
  organizedBy?: "ai" | "rules";
  transcript: string;
  summary: string;
  visitDate: string;
  entities: ReviewEntity[];
  items: ReviewItem[];
  questions: string[];
}

export interface ReviewContext {
  todayIso: string;
  /** User's picks from the review screen, by entity ref: an id, or null for "new contact". */
  entityChoices?: Record<string, string | null>;
}

/** Categories where a person usually has one answer, so a different value may replace the old one. */
const SINGLE_ANSWER: PreferenceCategory[] = ["coffee_drinks"];

export async function buildReview(
  extraction: Extraction,
  transcript: string,
  reader: RelationshipReader,
  ctx: ReviewContext,
): Promise<ReviewPayload> {
  const [people, orgs, affs] = await Promise.all([reader.listPeople(), reader.listOrganizations(), reader.listAffiliations()]);
  const personById = new Map(people.map((p) => [p.id, p]));
  const orgById = new Map(orgs.map((o) => [o.id, o]));
  const orgNamesFor = (pid: string) =>
    affs.filter((a) => a.personId === pid && !a.endDate).map((a) => orgById.get(a.organizationId)?.name).filter(Boolean).join(", ");
  const option = (kind: "person" | "organization", id: string): EntityOption | null => {
    if (kind === "person") {
      const p = personById.get(id);
      return p ? { id, name: personName(p), detail: orgNamesFor(id) || undefined } : null;
    }
    const o = orgById.get(id);
    return o ? { id, name: o.name } : null;
  };

  // ---- Entities
  const entities: ReviewEntity[] = extraction.entities.map((e) => {
    const valid = (id: string | null) => (id && option(e.kind, id) ? id : null);
    const matched = valid(e.matched_id);
    const alts = e.alternative_ids.map(valid).filter((x): x is string => !!x && x !== matched);
    const options = [matched, ...alts].filter((x): x is string => !!x).map((id) => option(e.kind, id)!);
    let status: ReviewEntity["status"] = !matched ? "new" : e.match_confidence === "low" || alts.length > 0 ? "ambiguous" : "matched";
    let matchedId = matched;
    const choice = ctx.entityChoices?.[e.ref];
    if (choice !== undefined) {
      const chosen = choice === null ? null : valid(choice);
      matchedId = chosen;
      status = chosen ? "matched" : "new";
      if (chosen && !options.some((o) => o.id === chosen)) options.push(option(e.kind, chosen)!);
    }
    const displayName = matchedId ? option(e.kind, matchedId)!.name : e.spoken_name;
    return { ref: e.ref, kind: e.kind, spokenName: e.spoken_name, evidence: e.evidence, status, matchedId, displayName, options };
  });
  const entityByRef = new Map(entities.map((e) => [e.ref, e]));
  const subjectOf = (ref: string | null): SubjectRef | null => {
    const e = ref ? entityByRef.get(ref) : undefined;
    return e?.matchedId ? { type: e.kind, id: e.matchedId } : null;
  };

  // Avoid-list for a subject; for an office, everyone who works there too.
  const avoidsFor = async (subject: SubjectRef | null): Promise<{ who: string; pref: Preference }[]> => {
    if (!subject) return [];
    const ids: SubjectRef[] = [subject];
    if (subject.type === "organization") {
      for (const a of affs) if (a.organizationId === subject.id && !a.endDate) ids.push({ type: "person", id: a.personId });
    }
    const out: { who: string; pref: Preference }[] = [];
    for (const s of ids) {
      for (const pref of await reader.listPreferences(s)) {
        if (pref.sentiment === "avoid" || SENSITIVE_CATEGORIES.includes(pref.category)) {
          out.push({ who: option(s.type, s.id)?.name ?? "", pref });
        }
      }
    }
    return out;
  };

  const visitDate = isIsoDate(extraction.visit_date_iso) && extraction.visit_date_iso <= ctx.todayIso ? extraction.visit_date_iso : ctx.todayIso;
  const peopleRefs = entities.filter((e) => e.kind === "person").map((e) => e.ref);

  // ---- Items
  const items: ReviewItem[] = [];
  for (const raw of extraction.items) {
    const subjEntity = raw.subject_ref ? entityByRef.get(raw.subject_ref) : undefined;
    // Until the user confirms who an unclear name is, don't compare against anyone's saved data.
    const subject = subjEntity?.status === "ambiguous" ? null : subjectOf(raw.subject_ref);
    const evidenceVerified = quoteIsSupported(raw.evidence, transcript);
    const item: ReviewItem = {
      id: raw.id,
      type: raw.type,
      section: SECTION[raw.type],
      basis: raw.type === "gesture_idea" || raw.basis === "suggested" ? "suggestion" : "fact",
      title: raw.title,
      subjectRef: raw.subject_ref,
      subjectName: subjEntity?.displayName ?? null,
      proposal: {},
      evidence: raw.evidence,
      evidenceVerified,
      status: "new",
      existing: [],
      notes: [],
      defaultSelected: true,
      needsDecision: null,
    };
    if (raw.needs_clarification) item.notes.push(raw.needs_clarification);
    if (subjEntity && subjEntity.status === "ambiguous") {
      item.needsDecision = `Confirm which ${subjEntity.spokenName} this is.`;
    } else if (subjEntity && subjEntity.status === "new") {
      item.notes.push(`${subjEntity.spokenName} isn't in your contacts yet. Saving will create a new profile.`);
    }

    switch (raw.type) {
      case "preference": {
        const value = raw.value?.trim();
        item.proposal = { category: raw.category ?? "other", sentiment: raw.sentiment ?? "likes", value };
        if (!value) {
          item.status = "incomplete";
          item.needsDecision = "Add the detail before saving.";
          break;
        }
        const existing = subject ? await reader.listPreferences(subject) : [];
        const sameCat = existing.filter((p) => p.category === item.proposal.category);
        const dup = existing.find((p) => sameValue(p.value, value) && p.sentiment === item.proposal.sentiment);
        const opposite = existing.find((p) => p.sentiment !== item.proposal.sentiment && overlap(p.value, value) >= 0.5);
        if (dup) {
          item.status = "duplicate";
          item.existing = [{ id: dup.id, text: dup.value, source: dup.source }];
          item.defaultSelected = false;
          item.notes.push("Already saved. Nothing to change.");
        } else if (opposite) {
          item.status = "conflict";
          item.existing = [{ id: opposite.id, text: `${opposite.sentiment}: ${opposite.value}`, source: opposite.source }];
          item.needsDecision = `Your notes say ${item.subjectName ?? "they"} ${opposite.sentiment} "${opposite.value}". Which is right?`;
        } else if (sameCat.length && SINGLE_ANSWER.includes(item.proposal.category!)) {
          item.status = "conflict";
          item.existing = sameCat.map((p) => ({ id: p.id, text: p.value, source: p.source }));
          item.needsDecision = `You already have "${sameCat.map((p) => p.value).join('", "')}" saved. Add this as another favorite, or replace it?`;
        } else if (sameCat.length) {
          item.existing = sameCat.map((p) => ({ id: p.id, text: p.value, source: p.source }));
          item.notes.push("Will be added alongside what's already saved.");
        }
        if (item.proposal.sentiment === "likes") {
          for (const a of await avoidsFor(subject)) {
            if (overlap(a.pref.value, value) >= 0.5) {
              item.status = "conflict";
              item.needsDecision = `${a.who} is noted to avoid "${a.pref.value}". Please check before saving.`;
            }
          }
        }
        break;
      }
      case "important_date": {
        const valid = raw.month != null && raw.day != null && raw.month >= 1 && raw.month <= 12 && raw.day >= 1 && raw.day <= 31;
        item.proposal = {
          dateKind: raw.date_kind ?? "custom",
          label: raw.label ?? undefined,
          month: raw.month ?? undefined,
          day: raw.day ?? undefined,
          year: raw.year ?? undefined,
          dateIso: isIsoDate(raw.date_iso) ? raw.date_iso : undefined,
          datePhrase: raw.date_phrase ?? undefined,
        };
        if (raw.date_kind === "event" && item.proposal.dateIso) {
          const [y, m, d] = item.proposal.dateIso.split("-").map(Number);
          Object.assign(item.proposal, { year: y, month: m, day: d });
        } else if (!valid) {
          item.status = "incomplete";
          item.needsDecision = "The date wasn't clear. Pick the date before saving.";
          break;
        }
        if (isVagueDatePhrase(raw.date_phrase)) {
          item.notes.push(`Approximate: you said "${raw.date_phrase}". Adjust the date if you know it.`);
        }
        if (subject && (raw.date_kind === "birthday" || raw.date_kind === "anniversary" || raw.date_kind === "work_anniversary")) {
          const prior = (await reader.listImportantDates(subject)).find((d) => d.kind === raw.date_kind);
          if (prior) {
            const priorText = formatMonthDay(prior.month, prior.day);
            item.existing = [{ id: prior.id, text: priorText, source: "saved" }];
            if (prior.month === raw.month && prior.day === raw.day) {
              item.status = "duplicate";
              item.defaultSelected = false;
              item.notes.push("Already saved. Nothing to change.");
            } else {
              item.status = "conflict";
              item.needsDecision = `Saved ${raw.date_kind.replace("_", " ")} is ${priorText}. Keep that or change it?`;
            }
          }
        }
        break;
      }
      case "visit": {
        item.proposal = { dateIso: visitDate, detail: raw.detail ?? extraction.summary, participantRefs: peopleRefs };
        break;
      }
      case "follow_up": {
        const fromPhrase = raw.date_phrase ? resolveOffsetPhrase(raw.date_phrase, visitDate) : null;
        const modelDate = isIsoDate(raw.date_iso) ? raw.date_iso : null;
        const due = fromPhrase ?? modelDate;
        item.proposal = { dateIso: due ?? undefined, datePhrase: raw.date_phrase ?? undefined, detail: raw.detail ?? undefined };
        if (!due) {
          item.status = "incomplete";
          item.needsDecision = "No date was mentioned. Pick when to be reminded.";
          item.proposal.dateIso = addDays(ctx.todayIso, 7); // pre-filled in the picker, not saved until confirmed
        } else if (due < ctx.todayIso) {
          item.notes.push("This date is in the past. Check it before saving.");
        } else if (!fromPhrase && isVagueDatePhrase(raw.date_phrase)) {
          item.notes.push(`Approximate: you said "${raw.date_phrase}".`);
        }
        break;
      }
      case "appreciation":
      case "gesture_idea":
      case "conversation_note": {
        item.proposal = { detail: raw.detail ?? raw.title, dateIso: raw.type === "appreciation" ? visitDate : undefined };
        if (raw.type === "gesture_idea") {
          item.defaultSelected = false; // ideas are opt-in
          for (const a of await avoidsFor(subject)) {
            item.notes.push(`Keep in mind: ${a.who} avoids ${a.pref.value.toLowerCase()}.`);
          }
        }
        break;
      }
    }

    if (!evidenceVerified) {
      item.status = "unsupported";
      item.defaultSelected = false;
      item.notes.unshift("I couldn't find this in your note, so it's unchecked. Only save it if it's right.");
    }
    if (item.status === "conflict" || item.status === "incomplete") item.defaultSelected = true;
    items.push(item);
  }

  return { transcript, summary: extraction.summary, visitDate, entities, items, questions: extraction.questions };
}
