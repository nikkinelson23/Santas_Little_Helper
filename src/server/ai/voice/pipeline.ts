/** Orchestrates a voice note: transcribe → extract → review → (user) → save. */
import type { LlmClient } from "../llm";
import type { RelationshipReader } from "../domain";
import { personName } from "../domain";
import { extractFromTranscript, type Extraction } from "./extract";
import { buildReview, type ReviewPayload } from "./review";
import { applyReview, type ApplyDecisions, type ApplyResult, type RelationshipWriter } from "./apply";
import { keyTermsFrom, type AudioInput, type Transcriber } from "./transcribe";

export type VoiceNoteStatus = "transcribing" | "extracting" | "review_ready" | "saved" | "discarded" | "failed";

export interface VoiceNoteRecord {
  id: string;
  status: VoiceNoteStatus;
  audioPath: string | null;
  transcript: string | null;
  extraction: Extraction | null;
  review: ReviewPayload | null;
  result: ApplyResult | null;
  error: string | null;
  startedFrom: { type: "person" | "organization"; id: string } | null;
}

/** Persistence for voice notes (public.voice_notes). */
export interface VoiceNoteRepo {
  create(input: { audioPath: string | null; startedFrom: VoiceNoteRecord["startedFrom"]; transcript?: string }): Promise<VoiceNoteRecord>;
  get(id: string): Promise<VoiceNoteRecord | null>;
  update(id: string, patch: Partial<Omit<VoiceNoteRecord, "id">>): Promise<VoiceNoteRecord>;
}

export interface PipelineDeps {
  llm: LlmClient;
  reader: RelationshipReader;
  repo: VoiceNoteRepo;
  transcriber?: Transcriber;
  todayIso: string;
  timeZone: string;
  accountId?: string;
}

export async function processVoiceNote(
  deps: PipelineDeps,
  input: { audio?: AudioInput; audioPath?: string; transcript?: string; startedFrom?: VoiceNoteRecord["startedFrom"] },
): Promise<VoiceNoteRecord> {
  let note = await deps.repo.create({ audioPath: input.audioPath ?? null, startedFrom: input.startedFrom ?? null, transcript: input.transcript });
  try {
    let transcript = input.transcript?.trim();
    if (!transcript) {
      if (!input.audio || !deps.transcriber) throw new Error("No audio or transcript provided");
      const [people, orgs] = await Promise.all([deps.reader.listPeople(), deps.reader.listOrganizations()]);
      const keyTerms = keyTermsFrom([...people.flatMap((p) => [personName(p), p.nickname ?? ""]), ...orgs.map((o) => o.name)]);
      transcript = (await deps.transcriber.transcribe(input.audio, { keyTerms })).text;
      note = await deps.repo.update(note.id, { transcript, status: "extracting" });
    } else {
      note = await deps.repo.update(note.id, { transcript, status: "extracting" });
    }
    const extraction = await extractFromTranscript(deps.llm, deps.reader, transcript, { todayIso: deps.todayIso, timeZone: deps.timeZone, startedFrom: input.startedFrom ?? undefined }, deps.accountId);
    const review = await buildReview(extraction, transcript, deps.reader, { todayIso: deps.todayIso });
    return await deps.repo.update(note.id, { extraction, review, status: "review_ready" });
  } catch (err) {
    // The transcript (if any) is kept so the user can retry or save it as a plain note.
    return deps.repo.update(note.id, { status: "failed", error: err instanceof Error ? err.message : String(err) });
  }
}

/** Re-runs the checks after the user picks who someone is (e.g. which Sarah). */
export async function refreshReview(deps: Pick<PipelineDeps, "reader" | "repo" | "todayIso">, id: string, entityChoices: Record<string, string | null>) {
  const note = await deps.repo.get(id);
  if (!note?.extraction || !note.transcript) throw new Error("Voice note not ready for review");
  const review = await buildReview(note.extraction, note.transcript, deps.reader, { todayIso: deps.todayIso, entityChoices });
  return deps.repo.update(id, { review });
}

export async function saveVoiceNote(deps: Pick<PipelineDeps, "repo">, writer: RelationshipWriter, id: string, decisions: ApplyDecisions) {
  const note = await deps.repo.get(id);
  if (!note?.review) throw new Error("Voice note not ready to save");
  if (note.status === "saved") return note; // idempotent
  const result = await applyReview(id, note.review, decisions, writer);
  return deps.repo.update(id, { result, status: "saved" });
}
