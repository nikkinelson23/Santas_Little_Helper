"use client";
/** Typed client for the owner share-form API. */
import type { QuestionKey, Answers } from "@/lib/share-forms/questions";
import type { OrganizationSuggestion, PersonMatch } from "@/lib/share-forms/matching";
import type { ContactCard, Invite, PersonSnapshot, Pickers, Submission } from "@/server/share-forms/types";

const BASE = "/api/v1";

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(BASE + path, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) }, cache: "no-store" });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error ?? `HTTP ${r.status}`), { code: j.error, status: r.status, issues: j.issues });
  return j as T;
}

export type InviteInput = {
  kind: "individual" | "office"; label: string; organizationId?: string | null; personId?: string | null;
  fromName: string; greetingName?: string | null; showOfficeName?: boolean;
  heading: string; intro: string; questions: QuestionKey[]; expiresAt?: string | null; maxUses?: number | null;
};

export type SubmissionDetail = {
  submission: Submission;
  invite: { id: string; label: string; kind: Invite["kind"]; organizationId: string | null } | null;
  parsedName: { first: string; last: string; nickname?: string };
  matches: PersonMatch[];
  snapshots: PersonSnapshot[];
  organization: OrganizationSuggestion | null;
  duplicateSubmissions: string[];
};

export const api = {
  invites: () => call<{ invites: Invite[] }>("/share-invites"),
  createInvite: (b: InviteInput) => call<{ invite: Invite; url: string }>("/share-invites", { method: "POST", body: JSON.stringify(b) }),
  updateInvite: (id: string, b: Partial<InviteInput>) => {
    const { kind: _k, organizationId: _o, personId: _p, ...patch } = b;
    return call<{ invite: Invite }>(`/share-invites/${id}`, { method: "PATCH", body: JSON.stringify(patch) });
  },
  link: (id: string) => call<{ url: string }>(`/share-invites/${id}/link`),
  deactivate: (id: string) => call<{ invite: Invite }>(`/share-invites/${id}/deactivate`, { method: "POST" }),
  reactivate: (id: string) => call<{ invite: Invite }>(`/share-invites/${id}/reactivate`, { method: "POST" }),
  rotate: (id: string) => call<{ url: string }>(`/share-invites/${id}/rotate`, { method: "POST" }),
  permanent: (fromName: string) => call<{ invite: Invite; url: string | null }>("/share-invites/permanent", { method: "POST", body: JSON.stringify({ fromName }) }),
  contactCard: () => call<{ card: ContactCard | null }>("/contact-card"),
  saveContactCard: (c: ContactCard) => call<{ card: ContactCard }>("/contact-card", { method: "PUT", body: JSON.stringify(c) }),
  options: () => call<Pickers>("/share-options"),
  submissions: (status: "pending" | "approved" | "discarded" | "all" = "pending") =>
    call<{ submissions: (Submission & { inviteLabel: string })[] }>(`/share-submissions?status=${status}`),
  submission: (id: string) => call<SubmissionDetail>(`/share-submissions/${id}`),
  approve: (id: string, b: { action: "create" | "update"; personId?: string | null; organizationId?: string | null;
    fields: Partial<Record<QuestionKey, "add" | "replace" | "skip">>; values: Record<string, unknown>; allowDuplicate?: boolean }) =>
    call<{ personId: string }>(`/share-submissions/${id}/approve`, { method: "POST", body: JSON.stringify(b) }),
  discard: (id: string) => call<{ ok: true }>(`/share-submissions/${id}/discard`, { method: "POST" }),
};

export type { Answers, ContactCard, Invite, Submission, PersonSnapshot, Pickers };
