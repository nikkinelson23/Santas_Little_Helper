import type { Answers, QuestionKey } from "@/lib/share-forms/questions";
import type { CandidateOrganization, CandidatePerson, InviteContext } from "@/lib/share-forms/matching";

export type PublicFormState = "open" | "inactive" | "used" | "not_found";

/** Everything a respondent is allowed to see. Nothing else leaves the server. */
export interface PublicForm {
  state: PublicFormState;
  heading?: string;
  intro?: string;
  greetingName?: string | null;
  fromName?: string | null;
  officeName?: string | null;
  questions?: QuestionKey[];
}

export type SubmitResult = "ok" | "duplicate" | "not_found" | "inactive" | "used" | "rate_limited" | "invalid";

export interface Invite {
  id: string;
  kind: "individual" | "office";
  label: string;
  organizationId: string | null;
  personId: string | null;
  fromName: string;
  greetingName: string | null;
  showOfficeName: boolean;
  heading: string;
  intro: string;
  questions: QuestionKey[];
  status: "active" | "deactivated";
  expiresAt: string | null;
  maxUses: number | null;
  useCount: number;
  lastSubmittedAt: string | null;
  createdAt: string;
  /** The one reusable, never-expiring link for the printed QR. */
  isPermanent: boolean;
}

/** The owner's public contact card (vCard on the thank-you screen). */
export interface ContactCard {
  fullName: string;
  organization: string;
  title: string;
  phone: string;
  email: string;
  website: string;
  helperUrl: string;
  note: string;
  enabled: boolean;
  updatedAt?: string | null;
}

export interface NewInvite extends Omit<Invite, "id" | "status" | "useCount" | "lastSubmittedAt" | "createdAt" | "isPermanent"> {
  isPermanent?: boolean;
  tokenHash: string;
  tokenSealed: string;
}

export interface Submission {
  id: string;
  inviteId: string;
  answers: Answers;
  status: "pending" | "approved" | "discarded";
  submittedAt: string;
  resultPersonId: string | null;
}

export interface ApproveInput {
  submissionId: string;
  action: "create" | "update";
  personId?: string | null;
  organizationId?: string | null;
  fields: Partial<Record<QuestionKey, "add" | "replace" | "skip">>;
  values: Record<string, unknown>;
  allowDuplicate: boolean;
}

/** What the owner already has on file for a contact, keyed by question. Owner-only. */
export interface PersonSnapshot {
  id: string;
  name: string;
  nickname: string | null;
  birthday: { month: number; day: number; year?: number | null } | null;
  organizations: { id: string; name: string }[];
  values: Partial<Record<QuestionKey, string[]>>;
}

export interface Pickers {
  organizations: { id: string; name: string }[];
  people: { id: string; name: string; organization: string | null }[];
}

export type ApproveResult =
  | { ok: true; personId: string }
  | { ok: false; code: "possible_duplicate" | "already_reviewed" | "not_found" | "invalid" };

/** Data access used by the routes. Owner methods run as the signed-in user (RLS applies). */
export interface ShareFormsDb {
  // Public (service role, via security-definer functions)
  publicForm(tokenHash: string): Promise<PublicForm>;
  submit(tokenHash: string, answers: Answers, ipHash: string): Promise<{ result: SubmitResult; inviteLabel?: string; accountId?: string }>;
  /** The owner's card behind a live link, or null. */
  publicContactCard(tokenHash: string): Promise<ContactCard | null>;
  /** Sealed token of the permanent link in the same account as this link, if there is one. */
  permanentSealedTokenFor(tokenHash: string): Promise<string | null>;

  // Owner
  listInvites(): Promise<Invite[]>;
  getInvite(id: string): Promise<Invite | null>;
  getSealedToken(id: string): Promise<string | null>;
  createInvite(input: NewInvite): Promise<Invite>;
  updateInvite(id: string, patch: Partial<Pick<Invite, "label" | "heading" | "intro" | "questions" | "status" | "expiresAt" | "maxUses" | "greetingName" | "fromName" | "showOfficeName">>): Promise<Invite | null>;
  rotateToken(id: string, tokenHash: string, tokenSealed: string): Promise<boolean>;
  getContactCard(): Promise<ContactCard | null>;
  saveContactCard(card: ContactCard): Promise<ContactCard>;
  /** People who already have this phone or email (duplicate prevention). */
  peopleByContact(phone?: string, email?: string): Promise<string[]>;

  listSubmissions(status: Submission["status"] | "all"): Promise<(Submission & { inviteLabel: string })[]>;
  getSubmission(id: string): Promise<Submission | null>;
  /** Candidates for matching: people pre-filtered by name similarity, the invite's office and person. */
  matchCandidates(answers: Answers, invite: InviteContext): Promise<{ people: CandidatePerson[]; organizations: CandidateOrganization[] }>;
  personSnapshot(id: string): Promise<PersonSnapshot | null>;
  pickers(): Promise<Pickers>;
  approve(input: ApproveInput): Promise<ApproveResult>;
  discard(id: string): Promise<boolean>;
}

export interface ShareFormsDeps {
  db: ShareFormsDb;
  verifyTurnstile(token: string, ip: string): Promise<boolean>;
  /** Tell the owner something arrived. Text must be lock-screen safe (no answers). */
  notifyOwner(n: { accountId?: string; inviteLabel?: string }): Promise<void>;
  hashIp(ip: string): string;
  generateToken(): string;
  hashToken(token: string): string;
  sealToken(token: string): string;
  unsealToken(sealed: string): string;
  shareUrl(token: string): string;
}
