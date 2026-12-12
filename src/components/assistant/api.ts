"use client";
/** Browser-side calls to the assistant API. Types come from the server modules (type-only imports). */
import type { ReviewPayload } from "@/server/ai/voice/review";
import type { ApplyDecisions } from "@/server/ai/voice/apply";
import type { VoiceNoteRecord } from "@/server/ai/voice/pipeline";
import type { Briefing } from "@/server/ai/briefing";
import type { SearchAnswer } from "@/server/ai/search";

export type { ReviewPayload, ApplyDecisions, VoiceNoteRecord, Briefing, SearchAnswer };

const BASE = "/api/v1";

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, { ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  const data = res.status === 204 ? null : await res.json();
  if (!res.ok && res.status !== 502) throw Object.assign(new Error(data?.message ?? data?.error ?? "Something went wrong"), { status: res.status, data });
  return data as T;
}

export const assistantApi = {
  status: () => call<{ ai: boolean; dictation: "browser" }>("/assistant/status"),
  createFromText: (transcript: string, startedFrom?: { type: "person" | "organization"; id: string }) =>
    call<VoiceNoteRecord>("/assistant/notes", { method: "POST", body: JSON.stringify({ transcript, started_from: startedFrom }) }),
  refreshReview: (id: string, entityChoices: Record<string, string | null>) =>
    call<VoiceNoteRecord>(`/assistant/notes/${id}/review`, { method: "POST", body: JSON.stringify({ entity_choices: entityChoices }) }),
  save: (id: string, decisions: ApplyDecisions) => call<VoiceNoteRecord>(`/assistant/notes/${id}/save`, { method: "POST", body: JSON.stringify(decisions) }),
  discard: (id: string) => call<{ ok: boolean }>(`/assistant/notes/${id}`, { method: "DELETE" }),
  briefing: (type: "person" | "organization", id: string) => call<Briefing>(`/assistant/briefings/${type}/${id}`),
  search: (question: string) => call<SearchAnswer>("/assistant/search", { method: "POST", body: JSON.stringify({ question }) }),
};
