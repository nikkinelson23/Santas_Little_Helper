/**
 * Supabase implementation of ShareFormsDb.
 *
 * - `service` is the service-role client: used ONLY for the two public
 *   security-definer functions (share_form_public / share_form_submit).
 * - `user` is the signed-in owner's client: every owner query runs under RLS,
 *   so one account can never see another's invites or submissions.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { CONTACT_METHOD_LABEL, questionForPreference, type Answers, type QuestionKey } from "@/lib/share-forms/questions";
import { normalize, type InviteContext } from "@/lib/share-forms/matching";
import type { ApproveInput, ApproveResult, ContactCard, Invite, NewInvite, PersonSnapshot, Pickers, PublicForm, ShareFormsDb, Submission, SubmitResult } from "./types";

type InviteRow = {
  id: string; kind: Invite["kind"]; label: string; organization_id: string | null; person_id: string | null;
  from_name: string; greeting_name: string | null; show_office_name: boolean; heading: string; intro: string; questions: QuestionKey[]; status: Invite["status"];
  expires_at: string | null; max_uses: number | null; use_count: number; last_submitted_at: string | null; created_at: string; is_permanent?: boolean;
};
const INVITE_COLS = "id,kind,label,organization_id,person_id,from_name,greeting_name,show_office_name,heading,intro,questions,status,expires_at,max_uses,use_count,last_submitted_at,created_at,is_permanent";

const toInvite = (r: InviteRow): Invite => ({
  id: r.id, kind: r.kind, label: r.label, organizationId: r.organization_id, personId: r.person_id,
  fromName: r.from_name, greetingName: r.greeting_name, showOfficeName: r.show_office_name, heading: r.heading, intro: r.intro, questions: r.questions, status: r.status,
  expiresAt: r.expires_at, maxUses: r.max_uses, useCount: r.use_count, lastSubmittedAt: r.last_submitted_at, createdAt: r.created_at,
  isPermanent: r.is_permanent === true,
});

type CardRow = {
  full_name: string; organization: string; title: string; phone: string; email: string; website: string;
  helper_url: string; note: string; enabled: boolean; updated_at: string | null;
};
const CARD_COLS = "full_name,organization,title,phone,email,website,helper_url,note,enabled,updated_at";
const toCard = (r: CardRow): ContactCard => ({
  fullName: r.full_name, organization: r.organization, title: r.title, phone: r.phone, email: r.email,
  website: r.website, helperUrl: r.helper_url, note: r.note, enabled: r.enabled, updatedAt: r.updated_at,
});

type SubRow = { id: string; invite_id: string; answers: Answers; status: Submission["status"]; submitted_at: string; result_person_id: string | null };
const toSub = (r: SubRow): Submission => ({
  id: r.id, inviteId: r.invite_id, answers: r.answers, status: r.status, submittedAt: r.submitted_at, resultPersonId: r.result_person_id,
});

// Without generated DB types supabase-js infers loose shapes; callers cast to the row type.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function must(res: { data: unknown; error: { message: string } | null }): any {
  if (res.error) throw new Error(res.error.message);
  return res.data;
}

export class SupabaseShareFormsDb implements ShareFormsDb {
  constructor(private service: SupabaseClient, private user: SupabaseClient) {}

  async publicForm(tokenHash: string): Promise<PublicForm> {
    const rows = must(await this.service.rpc("share_form_public", { p_token_hash: tokenHash })) as {
      state: PublicForm["state"]; heading: string; intro: string; from_name: string | null; greeting_name: string | null;
      office_name: string | null; questions: QuestionKey[];
    }[];
    const r = rows[0];
    if (!r || r.state !== "open") return { state: r?.state ?? "not_found" };
    return { state: "open", heading: r.heading, intro: r.intro, fromName: r.from_name, greetingName: r.greeting_name, officeName: r.office_name, questions: r.questions };
  }

  async submit(tokenHash: string, answers: Answers, ipHash: string) {
    const rows = must(await this.service.rpc("share_form_submit", { p_token_hash: tokenHash, p_answers: answers, p_ip_hash: ipHash })) as
      { result: SubmitResult; account_id: string | null; invite_label: string | null }[];
    const r = rows[0];
    return { result: r.result, inviteLabel: r.invite_label ?? undefined, accountId: r.account_id ?? undefined };
  }

  async publicContactCard(tokenHash: string): Promise<ContactCard | null> {
    const rows = must(await this.service.rpc("share_form_contact_card", { p_token_hash: tokenHash })) as CardRow[];
    return rows[0] ? toCard({ ...rows[0], enabled: true }) : null;
  }

  async permanentSealedTokenFor(tokenHash: string) {
    const inv = must(await this.service.from("share_invites").select("account_id").eq("token_hash", tokenHash).maybeSingle()) as { account_id: string } | null;
    if (!inv) return null;
    const p = must(await this.service.from("share_invites").select("token_sealed")
      .eq("account_id", inv.account_id).eq("is_permanent", true).eq("status", "active").maybeSingle()) as { token_sealed: string } | null;
    return p?.token_sealed ?? null;
  }

  async getContactCard() {
    const r = must(await this.user.from("contact_cards").select(CARD_COLS).maybeSingle()) as CardRow | null;
    return r ? toCard(r) : null;
  }
  async saveContactCard(c: ContactCard) {
    const row = {
      full_name: c.fullName, organization: c.organization, title: c.title, phone: c.phone, email: c.email,
      website: c.website, helper_url: c.helperUrl, note: c.note, enabled: c.enabled,
    };
    const existing = must(await this.user.from("contact_cards").select("account_id").maybeSingle()) as { account_id: string } | null;
    const r = existing
      ? must(await this.user.from("contact_cards").update(row).eq("account_id", existing.account_id).select(CARD_COLS).single())
      : must(await this.user.from("contact_cards").insert(row).select(CARD_COLS).single());
    return toCard(r as CardRow);
  }

  async peopleByContact(phone?: string, email?: string) {
    const ors: string[] = [];
    const digits = (phone ?? "").replace(/[^0-9+]/g, "");
    if (digits.replace(/\D/g, "").length >= 7) ors.push(`and(kind.eq.phone,value_normalized.eq."${digits}")`);
    const em = (email ?? "").trim().toLowerCase();
    if (em && !/[,()"\\]/.test(em)) ors.push(`and(kind.eq.email,value_normalized.eq."${em}")`);
    if (!ors.length) return [];
    const rows = must(await this.user.from("contact_methods").select("person_id").not("person_id", "is", null).or(ors.join(",")).limit(20)) as { person_id: string }[];
    return [...new Set(rows.map((r) => r.person_id))];
  }

  async listInvites() {
    return (must(await this.user.from("share_invites").select(INVITE_COLS).order("created_at", { ascending: false })) as InviteRow[]).map(toInvite);
  }
  async getInvite(id: string) {
    const r = must(await this.user.from("share_invites").select(INVITE_COLS).eq("id", id).maybeSingle()) as InviteRow | null;
    return r ? toInvite(r) : null;
  }
  async getSealedToken(id: string) {
    // token_sealed is revoked from `authenticated`; confirm ownership under RLS first, then read with the service role.
    if (!(await this.getInvite(id))) return null;
    const r = must(await this.service.from("share_invites").select("token_sealed").eq("id", id).single()) as { token_sealed: string };
    return r.token_sealed;
  }
  async createInvite(i: NewInvite) {
    const row = must(await this.user.from("share_invites").insert({
      kind: i.kind, label: i.label, organization_id: i.organizationId, person_id: i.personId,
      from_name: i.fromName, greeting_name: i.greetingName, show_office_name: i.showOfficeName,
      heading: i.heading, intro: i.intro, questions: i.questions, expires_at: i.expiresAt, max_uses: i.maxUses,
      token_hash: i.tokenHash, token_sealed: i.tokenSealed,
      ...(i.isPermanent ? { is_permanent: true } : {}),
    }).select(INVITE_COLS).single()) as InviteRow;
    return toInvite(row);
  }
  async updateInvite(id: string, p: Partial<Invite>) {
    const patch: Record<string, unknown> = {};
    if (p.label !== undefined) patch.label = p.label;
    if (p.heading !== undefined) patch.heading = p.heading;
    if (p.intro !== undefined) patch.intro = p.intro;
    if (p.greetingName !== undefined) patch.greeting_name = p.greetingName;
    if (p.fromName !== undefined) patch.from_name = p.fromName;
    if (p.showOfficeName !== undefined) patch.show_office_name = p.showOfficeName;
    if (p.questions !== undefined) patch.questions = p.questions;
    if (p.expiresAt !== undefined) patch.expires_at = p.expiresAt;
    if (p.maxUses !== undefined) patch.max_uses = p.maxUses;
    if (p.status !== undefined) patch.status = p.status; // deactivated_at is set by trigger
    const r = must(await this.user.from("share_invites").update(patch).eq("id", id).select(INVITE_COLS).maybeSingle()) as InviteRow | null;
    return r ? toInvite(r) : null;
  }
  async rotateToken(id: string, tokenHash: string, tokenSealed: string) {
    // RLS-scoped update: succeeds only for the owner's own invite. token_sealed is
    // write-only for `authenticated` (column select not granted, update allowed).
    const r = must(await this.user.from("share_invites").update({ token_hash: tokenHash, token_sealed: tokenSealed }).eq("id", id).select("id")) as { id: string }[];
    return r.length === 1;
  }

  async listSubmissions(status: Submission["status"] | "all") {
    let q = this.user.from("share_submissions").select("id,invite_id,answers,status,submitted_at,result_person_id,share_invites(label)").order("submitted_at", { ascending: false }).limit(200);
    if (status !== "all") q = q.eq("status", status);
    const rows = must(await q) as (SubRow & { share_invites: { label: string } | null })[];
    return rows.map((r) => ({ ...toSub(r), inviteLabel: r.share_invites?.label ?? "" }));
  }
  async getSubmission(id: string) {
    const r = must(await this.user.from("share_submissions").select("id,invite_id,answers,status,submitted_at,result_person_id").eq("id", id).maybeSingle()) as SubRow | null;
    return r ? toSub(r) : null;
  }

  // Table and column names follow The Nice List schema (/docs/nice-list-schema.md).
  async matchCandidates(answers: Answers, invite: InviteContext) {
    const name = normalize(answers.name);
    const ids = new Set<string>();
    if (name) {
      const sim = must(await this.user.rpc("share_match_people", { p_name: name, p_limit: 25 })) as { id: string }[];
      sim.forEach((r) => ids.add(r.id));
    }
    if (invite.personId) ids.add(invite.personId);
    const sameContact = new Set(await this.peopleByContact(answers.contact?.phone, answers.contact?.email));
    sameContact.forEach((id) => ids.add(id));
    if (invite.organizationId) {
      const aff = must(await this.user.from("affiliations").select("person_id").eq("organization_id", invite.organizationId).is("end_date", null).limit(200)) as { person_id: string }[];
      aff.forEach((a) => ids.add(a.person_id));
    }
    const people = ids.size === 0 ? [] : (must(await this.user.from("people")
      .select("id,first_name,last_name,nickname,important_dates(kind,month,day,year),affiliations(end_date,organizations(id,name))")
      .in("id", [...ids]).is("archived_at", null)) as {
        id: string; first_name: string; last_name: string; nickname: string | null;
        important_dates: { kind: string; month: number; day: number; year: number | null }[];
        affiliations: { end_date: string | null; organizations: { id: string; name: string } | null }[];
      }[]).map((p) => ({
        id: p.id, firstName: p.first_name, lastName: p.last_name, nickname: p.nickname,
        birthday: p.important_dates.find((d) => d.kind === "birthday") ?? null,
        organizations: p.affiliations.flatMap((a) => (a.organizations && !a.end_date ? [a.organizations] : [])),
        sameContact: sameContact.has(p.id),
      }));
    const organizations = must(await this.user.from("organizations").select("id,name,parent_org_id").is("archived_at", null).limit(500)) as { id: string; name: string; parent_org_id: string | null }[];
    return { people, organizations: organizations.map((o) => ({ id: o.id, name: o.name, parentId: o.parent_org_id })) };
  }

  async personSnapshot(id: string): Promise<PersonSnapshot | null> {
    const p = must(await this.user.from("people")
      .select("id,display_name,nickname,preferred_contact_method,contact_methods(kind,value),important_dates(kind,month,day,year),affiliations(end_date,organizations(id,name)),preferences(value,details,preference_categories(slug))")
      .eq("id", id).maybeSingle()) as {
        id: string; display_name: string; nickname: string | null;
        preferred_contact_method: string | null; contact_methods: { kind: string; value: string }[] | null;
        important_dates: { kind: string; month: number; day: number; year: number | null }[];
        affiliations: { end_date: string | null; organizations: { id: string; name: string } | null }[];
        preferences: { value: string; details: string | null; preference_categories: { slug: string } | null }[];
      } | null;
    if (!p) return null;
    const values: PersonSnapshot["values"] = {};
    for (const f of p.preferences) {
      const slug = f.preference_categories?.slug === "allergies" ? "dietary" : f.preference_categories?.slug ?? "";
      const k = questionForPreference(slug, f.details);
      if (k) (values[k] ??= []).push(f.value);
    }
    const contact = [
      p.preferred_contact_method ? `Prefers ${CONTACT_METHOD_LABEL[p.preferred_contact_method] ?? p.preferred_contact_method}` : "",
      ...(p.contact_methods ?? []).filter((m) => m.kind === "phone" || m.kind === "email").map((m) => m.value),
    ].filter(Boolean);
    if (contact.length) values.contact = contact;
    const b = p.important_dates.find((d) => d.kind === "birthday");
    return {
      id: p.id, name: p.display_name, nickname: p.nickname,
      birthday: b ? { month: b.month, day: b.day, year: b.year } : null,
      organizations: p.affiliations.flatMap((a) => (a.organizations && !a.end_date ? [a.organizations] : [])),
      values,
    };
  }

  async pickers(): Promise<Pickers> {
    const orgs = must(await this.user.from("organizations").select("id,name").is("archived_at", null).order("name").limit(500)) as { id: string; name: string }[];
    const people = must(await this.user.from("people").select("id,display_name,company_name").is("archived_at", null).order("display_name").limit(1000)) as
      { id: string; display_name: string; company_name: string | null }[];
    return { organizations: orgs, people: people.map((p) => ({ id: p.id, name: p.display_name, organization: p.company_name })) };
  }

  async approve(i: ApproveInput): Promise<ApproveResult> {
    const { data, error } = await this.user.rpc("approve_share_submission", {
      p_submission_id: i.submissionId, p_action: i.action, p_person_id: i.personId ?? null, p_organization: i.organizationId ?? null,
      p_fields: i.fields, p_values: i.values, p_allow_duplicate: i.allowDuplicate,
    });
    if (!error) return { ok: true, personId: data as string };
    if (error.message.includes("possible_duplicate")) return { ok: false, code: "possible_duplicate" };
    if (error.message.includes("already_reviewed")) return { ok: false, code: "already_reviewed" };
    if (error.message.includes("not_found")) return { ok: false, code: "not_found" };
    if (error.message.includes("name_required") || error.message.includes("bad_action")) return { ok: false, code: "invalid" };
    throw new Error(error.message);
  }

  async discard(id: string) {
    const r = must(await this.user.from("share_submissions").update({ status: "discarded", reviewed_at: new Date().toISOString() }).eq("id", id).eq("status", "pending").select("id")) as { id: string }[];
    return r.length === 1;
  }
}
