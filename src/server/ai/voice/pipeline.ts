/** Orchestrates a note: organize (AI or free rules) → review → (user approves) → save. */
import type { LlmClient } from "../llm";
import type { RelationshipReader } from "../domain";
import { extractFromTranscript, type Extraction } from "./extract";
import { buildReview, type ReviewPayload } from "./review";
import { applyReview, type ApplyDecisions, type ApplyResult, type RelationshipWriter } from "./apply";
import { extractWithRules } from "./rules-extract";

export type VoiceNoteStatus = "extracting" | "review_ready" | "saved" | "discarded" | "failed";

export interface VoiceNoteRecord {
  id: string;
  status: VoiceNoteStatus;
  transcript: string | null;
  extraction: Extraction | null;
  review: ReviewPayload | null;
  result: ApplyResult | null;
  error: string | null;
  startedFrom: { type: "person" | "organization"; id: string } | null;
}

/** Persistence for voice notes (public.voice_notes). */
export interface VoiceNoteRepo {
  create(input: { startedFrom: VoiceNoteRecord["startedFrom"]; transcript: string }): Promise<VoiceNoteRecord>;
  get(id: string): Promise<VoiceNoteRecord | null>;
  update(id: string, patch: Partial<Omit<VoiceNoteRecord, "id">>): Promise<VoiceNoteRecord>;
}

export interface PipelineDeps {
  /** Null = free mode: the rule-based organizer is used. */
  llm: LlmClient | null;
  reader: RelationshipReader;
  repo: VoiceNoteRepo;
  todayIso: string;
  timeZone: string;
  accountId?: string;
}

export async function processVoiceNote(
  deps: PipelineDeps,
  input: { transcript: string; startedFrom?: VoiceNoteRecord["startedFrom"] },
): Promise<VoiceNoteRecord> {
  // Typed or dictated (in the browser) text only: no audio reaches the server.
  const transcript = input.transcript.trim();
  const note = await deps.repo.create({ startedFrom: input.startedFrom ?? null, transcript });
  try {
    let extraction: Extraction;
    let organizedBy: "ai" | "rules" = "rules";
    if (deps.llm) {
      try {
        organizedBy = "ai";
        extraction = await extractFromTranscript(deps.llm, deps.reader, transcript, { todayIso: deps.todayIso, timeZone: deps.timeZone, startedFrom: input.startedFrom ?? undefined }, deps.accountId);
      } catch {
        organizedBy = "rules"; // AI unavailable or over the daily limit
        extraction = await extractWithRules(deps.reader, transcript, { todayIso: deps.todayIso });
      }
    } else {
      extraction = await extractWithRules(deps.reader, transcript, { todayIso: deps.todayIso });
    }
    const review = { ...(await buildReview(extraction, transcript, deps.reader, { todayIso: deps.todayIso })), organizedBy };
    return await deps.repo.update(note.id, { extraction, review, status: "review_ready" });
  } catch (err) {
    // The note's words are kept so nothing the user said is lost.
    return deps.repo.update(note.id, { status: "failed", error: err instanceof Error ? err.message : String(err) });
  }
}

/** Re-runs the checks after the user picks who someone is (e.g. which Sarah). */
export async function refreshReview(deps: Pick<PipelineDeps, "reader" | "repo" | "todayIso">, id: string, entityChoices: Record<string, string | null>) {
  const note = await deps.repo.get(id);
  if (!note?.extraction || !note.transcript) throw new Error("Voice note not ready for review");
  const review = { ...(await buildReview(note.extraction, note.transcript, deps.reader, { todayIso: deps.todayIso, entityChoices })), organizedBy: note.review?.organizedBy };
  return deps.repo.update(id, { review });
}

export async function saveVoiceNote(deps: Pick<PipelineDeps, "repo">, writer: RelationshipWriter, id: string, decisions: ApplyDecisions) {
  const note = await deps.repo.get(id);
  if (!note?.review) throw new Error("Voice note not ready to save");
  if (note.status === "saved") return note; // idempotent
  const result = await applyReview(id, note.review, decisions, writer);
  return deps.repo.update(id, { result, status: "saved" });
}
