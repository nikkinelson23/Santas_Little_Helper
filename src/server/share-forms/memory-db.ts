/**
 * In-memory ShareFormsDb for tests and local demos. Mirrors the SQL functions'
 * rules (status, expiry, max uses, rate limit, allowed keys, duplicate guard).
 */
import { randomUUID } from "node:crypto";
import type { Answers, QuestionKey } from "@/lib/share-forms/questions";
import { normalize, trigramSimilarity, type CandidateOrganization, type CandidatePerson } from "@/lib/share-forms/matching";
import type { ApproveInput, ApproveResult, ContactCard, Invite, NewInvite, PersonSnapshot, Pickers, PublicForm, ShareFormsDb, Submission, SubmitResult } from "./types";

interface Row extends Invite { tokenHash: string; tokenSealed: string }
interface SubRow extends Submission { ipHash: string }
export interface MemPerson extends CandidatePerson { prefs: { category: string; value: string; archived?: boolean }[] }

export class MemoryShareFormsDb implements ShareFormsDb {
  invites: Row[] = [];
  submissions: SubRow[] = [];
  people: MemPerson[] = [];
  organizations: CandidateOrganization[] = [];
  card: ContactCard | null = null;
  now = () => new Date();

  async publicForm(tokenHash: string): Promise<PublicForm> {
    const inv = this.invites.find((i) => i.tokenHash === tokenHash);
    if (!inv) return { state: "not_found" };
    const state: PublicForm["state"] =
      inv.status !== "active" || (inv.expiresAt && new Date(inv.expiresAt) <= this.now()) ? "inactive"
      : inv.maxUses !== null && inv.useCount >= inv.maxUses ? "used" : "open";
    if (state !== "open") return { state };
    return {
      state, heading: inv.heading, intro: inv.intro, greetingName: inv.greetingName, fromName: inv.fromName,
      officeName: inv.kind === "office" && inv.showOfficeName ? this.organizations.find((o) => o.id === inv.organizationId)?.name ?? null : null,
      questions: inv.questions,
    };
  }

  async submit(tokenHash: string, answers: Answers, ipHash: string): Promise<{ result: SubmitResult; inviteLabel?: string; accountId?: string }> {
    const form = await this.publicForm(tokenHash);
    if (form.state !== "open") return { result: form.state === "used" ? "used" : form.state === "not_found" ? "not_found" : "inactive" };
    const inv = this.invites.find((i) => i.tokenHash === tokenHash)!;
    if (Object.keys(answers).some((k) => !inv.questions.includes(k as QuestionKey))) return { result: "invalid" };
    const hourAgo = this.now().getTime() - 3600_000, dayAgo = this.now().getTime() - 86400_000;
    const mine = this.submissions.filter((s) => s.inviteId === inv.id && s.ipHash === ipHash);
    if (mine.some((s) => new Date(s.submittedAt).getTime() > dayAgo && JSON.stringify(s.answers) === JSON.stringify(answers)))
      return { result: "duplicate", inviteLabel: inv.label, accountId: "acct-demo" };
    if (mine.filter((s) => new Date(s.submittedAt).getTime() > hourAgo).length >= (inv.isPermanent ? 30 : 20))
      return { result: "rate_limited" };
    this.submissions.push({ id: randomUUID(), inviteId: inv.id, answers, status: "pending", submittedAt: this.now().toISOString(), resultPersonId: null, ipHash });
    inv.useCount++; inv.lastSubmittedAt = this.now().toISOString();
    return { result: "ok", inviteLabel: inv.label, accountId: "acct-demo" };
  }

  private pub(r: Row): Invite { const { tokenHash: _h, tokenSealed: _s, ...rest } = r; return rest; }
  async listInvites() { return this.invites.map((r) => this.pub(r)); }
  async getInvite(id: string) { const r = this.invites.find((i) => i.id === id); return r ? this.pub(r) : null; }
  async getSealedToken(id: string) { return this.invites.find((i) => i.id === id)?.tokenSealed ?? null; }
  async createInvite(input: NewInvite) {
    const r: Row = { ...input, isPermanent: input.isPermanent ?? false, id: randomUUID(), status: "active", useCount: 0, lastSubmittedAt: null, createdAt: this.now().toISOString() };
    this.invites.push(r);
    return this.pub(r);
  }
  async updateInvite(id: string, patch: Partial<Invite>) {
    const r = this.invites.find((i) => i.id === id);
    if (!r) return null;
    Object.assign(r, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)));
    return this.pub(r);
  }
  async publicContactCard(tokenHash: string) {
    const inv = this.invites.find((i) => i.tokenHash === tokenHash && i.status === "active");
    const c = this.card;
    return inv && c && c.enabled && (c.fullName || c.phone || c.email) ? c : null;
  }
  async permanentSealedTokenFor() { return this.invites.find((i) => i.isPermanent && i.status === "active")?.tokenSealed ?? null; }
  async getContactCard() { return this.card; }
  async saveContactCard(card: ContactCard) { this.card = { ...card, updatedAt: this.now().toISOString() }; return this.card; }
  async peopleByContact() { return []; }

  async rotateToken(id: string, tokenHash: string, tokenSealed: string) {
    const r = this.invites.find((i) => i.id === id);
    if (!r) return false;
    r.tokenHash = tokenHash; r.tokenSealed = tokenSealed;
    return true;
  }

  async listSubmissions(status: Submission["status"] | "all") {
    return this.submissions
      .filter((s) => status === "all" || s.status === status)
      .map(({ ipHash: _i, ...s }) => ({ ...s, inviteLabel: this.invites.find((i) => i.id === s.inviteId)?.label ?? "" }));
  }
  async getSubmission(id: string) { const s = this.submissions.find((x) => x.id === id); if (!s) return null; const { ipHash: _i, ...rest } = s; return rest; }
  async matchCandidates() { return { people: this.people, organizations: this.organizations }; }

  async personSnapshot(id: string): Promise<PersonSnapshot | null> {
    const p = this.people.find((x) => x.id === id);
    if (!p) return null;
    const values: PersonSnapshot["values"] = {};
    for (const f of p.prefs.filter((x) => !x.archived)) (values[f.category as QuestionKey] ??= []).push(f.value);
    return { id: p.id, name: `${p.firstName} ${p.lastName}`.trim(), nickname: p.nickname ?? null, birthday: p.birthday ?? null, organizations: p.organizations, values };
  }
  async pickers(): Promise<Pickers> {
    return {
      organizations: this.organizations.map((o) => ({ id: o.id, name: o.name })),
      people: this.people.map((p) => ({ id: p.id, name: `${p.firstName} ${p.lastName}`.trim(), organization: p.organizations[0]?.name ?? null })),
    };
  }

  async approve(input: ApproveInput): Promise<ApproveResult> {
    const sub = this.submissions.find((s) => s.id === input.submissionId);
    if (!sub) return { ok: false, code: "not_found" };
    if (sub.status !== "pending") return { ok: false, code: "already_reviewed" };
    const v = input.values as Record<string, string | undefined> & { birthday?: { month: number; day: number; year?: number } };
    let person: MemPerson | undefined;
    if (input.action === "create") {
      const key = normalize(`${v.first_name ?? ""} ${v.last_name ?? ""}`);
      if (!key) return { ok: false, code: "invalid" };
      if (!input.allowDuplicate && this.people.some((p) => trigramSimilarity(key, `${p.firstName} ${p.lastName}`) >= 0.6))
        return { ok: false, code: "possible_duplicate" };
      person = { id: randomUUID(), firstName: v.first_name ?? "", lastName: v.last_name ?? "", nickname: v.nickname ?? null, organizations: [], prefs: [] };
      this.people.push(person);
    } else {
      person = this.people.find((p) => p.id === input.personId);
      if (!person) return { ok: false, code: "not_found" };
      if (input.fields.name === "replace") { person.firstName = v.first_name ?? person.firstName; person.lastName = v.last_name ?? person.lastName; }
    }
    if (input.organizationId && !person.organizations.some((o) => o.id === input.organizationId)) {
      const org = this.organizations.find((o) => o.id === input.organizationId);
      if (org) person.organizations.push({ id: org.id, name: org.name });
    }
    const bmode = input.fields.birthday ?? "skip";
    if (bmode !== "skip" && v.birthday && (bmode === "replace" || !person.birthday)) person.birthday = v.birthday;
    for (const [k, mode] of Object.entries(input.fields)) {
      if (["name", "business", "birthday"].includes(k) || mode === "skip" || !v[k]) continue;
      if (mode === "replace") person.prefs.filter((p) => p.category === k).forEach((p) => (p.archived = true));
      person.prefs.push({ category: k, value: String(v[k]) });
    }
    sub.status = "approved"; sub.resultPersonId = person.id;
    return { ok: true, personId: person.id };
  }

  async discard(id: string) {
    const s = this.submissions.find((x) => x.id === id);
    if (!s || s.status !== "pending") return false;
    s.status = "discarded";
    return true;
  }
}
