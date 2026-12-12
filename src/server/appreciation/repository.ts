/**
 * Data access for appreciation tables through the user's Supabase client (`c.var.supabase`),
 * so row-level security applies to every query. Rows are also filtered by account_id.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  Budget,
  BudgetInput,
  Gesture,
  GestureInput,
  GesturePatch,
  GesturePhoto,
  GiftIdea,
  GiftIdeaInput,
  Plan,
  Policy,
  PolicyFinding,
  PolicyInput,
  Recipient,
} from "@/lib/appreciation/types";
import { dateStr, fromCents, toCents, tsStr } from "./db";

type Row = Record<string, any>;

const GESTURE_COLUMNS =
  "*, gesture_recipients(person_id, organization_id, created_at), gesture_photos(id, storage_path, content_type, caption, created_at)";

export function mapGesture(r: Row): Gesture {
  const recipients = [...(r.gesture_recipients ?? [])]
    .sort((a: Row, b: Row) => String(a.created_at).localeCompare(String(b.created_at)))
    .map((x: Row): Recipient => (x.person_id ? { personId: x.person_id } : { organizationId: x.organization_id }));
  const photos = [...(r.gesture_photos ?? [])]
    .sort((a: Row, b: Row) => String(a.created_at).localeCompare(String(b.created_at)))
    .map((p: Row): GesturePhoto => ({ id: p.id, storageKey: p.storage_path, contentType: p.content_type, caption: p.caption ?? null, url: null }));
  return {
    id: r.id,
    kind: r.kind,
    status: r.status,
    direction: r.direction,
    title: r.title,
    recipients,
    occurredOn: dateStr(r.occurred_on),
    plannedFor: dateStr(r.planned_for),
    description: r.description,
    costCents: toCents(r.cost),
    currency: r.currency,
    notes: r.notes,
    recipientResponse: r.recipient_response,
    occasionLabel: r.occasion_label,
    occasionId: r.occasion_id,
    interactionId: r.interaction_id,
    planId: r.plan_id,
    giftIdeaId: r.gift_idea_id,
    itemTags: r.item_tags ?? [],
    thankYouSentAt: tsStr(r.thank_you_sent_at),
    policyNotes: r.policy_notes ?? [],
    photos,
    createdAt: tsStr(r.created_at)!,
    updatedAt: tsStr(r.updated_at)!,
  };
}

function mapIdea(r: Row): GiftIdea {
  return {
    id: r.id,
    personId: r.person_id,
    organizationId: r.organization_id,
    title: r.title,
    description: r.description,
    url: r.url,
    estCostCents: toCents(r.est_cost),
    currency: r.currency,
    occasionLabel: r.occasion_label,
    notes: r.notes,
    status: r.status,
    source: r.source,
    givenGestureId: r.given_gesture_id,
    itemTags: r.item_tags ?? [],
    createdAt: tsStr(r.created_at)!,
    updatedAt: tsStr(r.updated_at)!,
  };
}

function mapBudget(r: Row): Budget {
  return {
    id: r.id,
    name: r.name,
    scope: r.scope,
    personId: r.person_id ?? undefined,
    organizationId: r.organization_id ?? undefined,
    kind: r.kind ?? undefined,
    period: r.period,
    startsOn: dateStr(r.starts_on) ?? undefined,
    endsOn: dateStr(r.ends_on) ?? undefined,
    amountCents: toCents(r.amount)!,
    currency: r.currency,
    active: r.active,
  };
}

function mapPolicy(r: Row): Policy {
  return {
    id: r.id,
    name: r.name,
    appliesTo: r.applies_to,
    organizationId: r.organization_id ?? undefined,
    personId: r.person_id ?? undefined,
    maxPerGestureCents: toCents(r.max_per_gesture) ?? undefined,
    maxPerRecipientPerYearCents: toCents(r.max_per_recipient_per_year) ?? undefined,
    disallowedKinds: r.disallowed_kinds ?? [],
    disallowedKeywords: r.disallowed_keywords ?? [],
    enforcement: r.enforcement,
    notes: r.notes ?? undefined,
    active: r.active,
  };
}

function mapPlanRow(r: Row): Omit<Plan, "items" | "totals"> {
  return { id: r.id, title: r.title, plannedFor: dateStr(r.planned_for), budgetCents: toCents(r.budget), currency: r.currency, notes: r.notes, status: r.status };
}

export interface GestureFilter {
  personId?: string;
  organizationId?: string;
  kind?: string;
  status?: string;
  direction?: string;
  planId?: string;
  from?: string;
  to?: string;
  q?: string;
  limit?: number;
  offset?: number;
}

export class NotFoundError extends Error {
  constructor(what: string) {
    super(`${what} not found`);
  }
}

export class DbError extends Error {}

function check<T>(res: { data: T; error: { message: string } | null }): T {
  if (res.error) throw new DbError(res.error.message);
  return res.data;
}

/** Drops undefined keys so partial updates only touch what was sent. */
function defined(o: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}

export class AppreciationRepository {
  constructor(
    private readonly sb: SupabaseClient,
    private readonly accountId: string,
  ) {}

  // ---------------------------------------------------------------- gestures

  private async gestureIdsFor(col: "person_id" | "organization_id", id: string): Promise<string[]> {
    const rows = check(await this.sb.from("gesture_recipients").select("gesture_id").eq("account_id", this.accountId).eq(col, id).limit(5000));
    return [...new Set((rows as Row[]).map((r) => r.gesture_id as string))];
  }

  async listGestures(f: GestureFilter = {}): Promise<Gesture[]> {
    let ids: string[] | null = null;
    if (f.personId) ids = await this.gestureIdsFor("person_id", f.personId);
    if (f.organizationId) {
      const o = await this.gestureIdsFor("organization_id", f.organizationId);
      ids = ids ? ids.filter((x) => o.includes(x)) : o;
    }
    if (ids && ids.length === 0) return [];

    let q = this.sb.from("gestures").select(GESTURE_COLUMNS).eq("account_id", this.accountId).is("deleted_at", null);
    if (ids) q = q.in("id", ids);
    if (f.kind) q = q.eq("kind", f.kind);
    if (f.status) q = q.eq("status", f.status);
    if (f.direction) q = q.eq("direction", f.direction);
    if (f.planId) q = q.eq("plan_id", f.planId);
    if (f.from) q = q.gte("effective_date", f.from);
    if (f.to) q = q.lte("effective_date", f.to);
    if (f.q) {
      const term = f.q.replace(/[,()*%\\:"]/g, " ").trim();
      if (term) q = q.or(`title.ilike.*${term}*,description.ilike.*${term}*,notes.ilike.*${term}*`);
    }
    const limit = Math.min(f.limit ?? 100, 1000);
    const offset = f.offset ?? 0;
    const rows = check(
      await q
        .order("effective_date", { ascending: false, nullsFirst: true })
        .order("created_at", { ascending: false })
        .range(offset, offset + limit - 1),
    );
    return (rows as Row[]).map(mapGesture);
  }

  async getGesture(id: string): Promise<Gesture | null> {
    const row = check(await this.sb.from("gestures").select(GESTURE_COLUMNS).eq("id", id).eq("account_id", this.accountId).is("deleted_at", null).maybeSingle());
    return row ? mapGesture(row as Row) : null;
  }

  async insertGesture(input: GestureInput, extra: { itemTags: string[]; policyNotes: PolicyFinding[] }): Promise<string> {
    const row = check(
      await this.sb
        .from("gestures")
        .insert({
          account_id: this.accountId,
          kind: input.kind,
          status: input.status,
          direction: input.direction,
          title: input.title,
          occurred_on: input.occurredOn ?? null,
          planned_for: input.plannedFor ?? null,
          description: input.description ?? null,
          cost: fromCents(input.costCents),
          currency: input.currency,
          notes: input.notes ?? null,
          recipient_response: input.recipientResponse ?? null,
          occasion_label: input.occasionLabel ?? null,
          occasion_id: input.occasionId ?? null,
          interaction_id: input.interactionId ?? null,
          plan_id: input.planId ?? null,
          gift_idea_id: input.giftIdeaId ?? null,
          item_tags: extra.itemTags,
          policy_notes: extra.policyNotes,
        })
        .select("id")
        .single(),
    ) as Row;
    try {
      await this.replaceRecipients(row.id, input.recipients);
    } catch (e) {
      // No multi-statement transactions over PostgREST: undo the half-written gesture.
      await this.sb.from("gestures").delete().eq("id", row.id).eq("account_id", this.accountId);
      throw e;
    }
    return row.id;
  }

  async replaceRecipients(gestureId: string, recipients: Recipient[]): Promise<void> {
    check(await this.sb.from("gesture_recipients").delete().eq("gesture_id", gestureId).eq("account_id", this.accountId));
    if (recipients.length === 0) return;
    // Stagger created_at so recipients keep the order they were given in.
    const base = Date.now();
    check(
      await this.sb.from("gesture_recipients").insert(
        recipients.map((r, i) => ({
          account_id: this.accountId,
          gesture_id: gestureId,
          person_id: r.personId ?? null,
          organization_id: r.organizationId ?? null,
          created_at: new Date(base + i).toISOString(),
        })),
      ),
    );
  }

  async updateGesture(id: string, p: GesturePatch & { itemTags?: string[]; policyNotes?: PolicyFinding[] }): Promise<boolean> {
    const fields = defined({
      kind: p.kind,
      status: p.status,
      direction: p.direction,
      title: p.title,
      occurred_on: p.occurredOn,
      planned_for: p.plannedFor,
      description: p.description,
      cost: p.costCents === undefined ? undefined : fromCents(p.costCents),
      currency: p.currency,
      notes: p.notes,
      recipient_response: p.recipientResponse,
      occasion_label: p.occasionLabel,
      occasion_id: p.occasionId,
      interaction_id: p.interactionId,
      plan_id: p.planId,
      gift_idea_id: p.giftIdeaId,
      thank_you_sent_at: p.thankYouSentAt,
      item_tags: p.itemTags,
      policy_notes: p.policyNotes,
    });
    if (Object.keys(fields).length) {
      const rows = check(await this.sb.from("gestures").update(fields).eq("id", id).eq("account_id", this.accountId).is("deleted_at", null).select("id"));
      if ((rows as Row[]).length === 0) return false;
    } else if (!(await this.getGesture(id))) {
      return false;
    }
    if (p.recipients) await this.replaceRecipients(id, p.recipients);
    return true;
  }

  async deleteGesture(id: string): Promise<boolean> {
    const rows = check(await this.sb.from("gestures").update({ deleted_at: new Date().toISOString() }).eq("id", id).eq("account_id", this.accountId).is("deleted_at", null).select("id"));
    return (rows as Row[]).length > 0;
  }

  // ------------------------------------------------------------------ photos

  async addPhoto(gestureId: string, storagePath: string, contentType: string, caption?: string): Promise<GesturePhoto> {
    if (!(await this.getGesture(gestureId))) throw new NotFoundError("gesture");
    const r = check(
      await this.sb
        .from("gesture_photos")
        .insert({ account_id: this.accountId, gesture_id: gestureId, storage_path: storagePath, content_type: contentType, caption: caption ?? null })
        .select("id, storage_path, content_type, caption")
        .single(),
    ) as Row;
    return { id: r.id, storageKey: r.storage_path, contentType: r.content_type, caption: r.caption ?? null, url: null };
  }

  async deletePhoto(gestureId: string, photoId: string): Promise<string | null> {
    const rows = check(await this.sb.from("gesture_photos").delete().eq("id", photoId).eq("gesture_id", gestureId).eq("account_id", this.accountId).select("storage_path"));
    return ((rows as Row[])[0]?.storage_path as string) ?? null;
  }

  // -------------------------------------------------------------- gift ideas

  async listIdeas(f: { personId?: string; organizationId?: string; status?: string; includeArchived?: boolean } = {}): Promise<GiftIdea[]> {
    let q = this.sb.from("gift_ideas").select("*").eq("account_id", this.accountId);
    if (f.personId) q = q.eq("person_id", f.personId);
    if (f.organizationId) q = q.eq("organization_id", f.organizationId);
    if (f.status) q = q.eq("status", f.status);
    else if (!f.includeArchived) q = q.neq("status", "archived");
    const rows = check(await q.order("created_at", { ascending: false }).limit(500));
    return (rows as Row[]).map(mapIdea);
  }

  async getIdea(id: string): Promise<GiftIdea | null> {
    const row = check(await this.sb.from("gift_ideas").select("*").eq("id", id).eq("account_id", this.accountId).maybeSingle());
    return row ? mapIdea(row as Row) : null;
  }

  async insertIdea(i: GiftIdeaInput, itemTags: string[]): Promise<GiftIdea> {
    const row = check(
      await this.sb
        .from("gift_ideas")
        .insert({
          account_id: this.accountId,
          person_id: i.personId ?? null,
          organization_id: i.organizationId ?? null,
          title: i.title,
          description: i.description ?? null,
          url: i.url ?? null,
          est_cost: fromCents(i.estCostCents),
          currency: i.currency,
          occasion_label: i.occasionLabel ?? null,
          notes: i.notes ?? null,
          status: i.status,
          source: i.source,
          item_tags: itemTags,
        })
        .select("*")
        .single(),
    );
    return mapIdea(row as Row);
  }

  async updateIdea(id: string, p: Partial<GiftIdeaInput> & { itemTags?: string[]; givenGestureId?: string | null }): Promise<GiftIdea | null> {
    const fields = defined({
      person_id: p.personId,
      organization_id: p.organizationId,
      title: p.title,
      description: p.description,
      url: p.url,
      est_cost: p.estCostCents === undefined ? undefined : fromCents(p.estCostCents),
      currency: p.currency,
      occasion_label: p.occasionLabel,
      notes: p.notes,
      status: p.status,
      item_tags: p.itemTags,
      given_gesture_id: p.givenGestureId,
    });
    if (!Object.keys(fields).length) return this.getIdea(id);
    const row = check(await this.sb.from("gift_ideas").update(fields).eq("id", id).eq("account_id", this.accountId).select("*").maybeSingle());
    return row ? mapIdea(row as Row) : null;
  }

  async deleteIdea(id: string): Promise<boolean> {
    const rows = check(await this.sb.from("gift_ideas").delete().eq("id", id).eq("account_id", this.accountId).select("id"));
    return (rows as Row[]).length > 0;
  }

  // ----------------------------------------------------------------- budgets

  private budgetRow(b: BudgetInput) {
    return {
      name: b.name,
      scope: b.scope,
      person_id: b.personId ?? null,
      organization_id: b.organizationId ?? null,
      kind: b.kind ?? null,
      period: b.period,
      starts_on: b.startsOn ?? null,
      ends_on: b.endsOn ?? null,
      amount: fromCents(b.amountCents),
      currency: b.currency,
      active: b.active,
    };
  }

  async listBudgets(activeOnly = false): Promise<Budget[]> {
    let q = this.sb.from("appreciation_budgets").select("*").eq("account_id", this.accountId);
    if (activeOnly) q = q.eq("active", true);
    return (check(await q.order("created_at")) as Row[]).map(mapBudget);
  }

  async insertBudget(b: BudgetInput): Promise<Budget> {
    return mapBudget(check(await this.sb.from("appreciation_budgets").insert({ account_id: this.accountId, ...this.budgetRow(b) }).select("*").single()) as Row);
  }

  async updateBudget(id: string, b: BudgetInput): Promise<Budget | null> {
    const row = check(await this.sb.from("appreciation_budgets").update(this.budgetRow(b)).eq("id", id).eq("account_id", this.accountId).select("*").maybeSingle());
    return row ? mapBudget(row as Row) : null;
  }

  async deleteBudget(id: string): Promise<boolean> {
    return (check(await this.sb.from("appreciation_budgets").delete().eq("id", id).eq("account_id", this.accountId).select("id")) as Row[]).length > 0;
  }

  // ---------------------------------------------------------------- policies

  private policyRow(p: PolicyInput) {
    return {
      name: p.name,
      applies_to: p.appliesTo,
      organization_id: p.organizationId ?? null,
      person_id: p.personId ?? null,
      max_per_gesture: fromCents(p.maxPerGestureCents),
      max_per_recipient_per_year: fromCents(p.maxPerRecipientPerYearCents),
      disallowed_kinds: p.disallowedKinds,
      disallowed_keywords: p.disallowedKeywords,
      enforcement: p.enforcement,
      notes: p.notes ?? null,
      active: p.active,
    };
  }

  async listPolicies(activeOnly = false): Promise<Policy[]> {
    let q = this.sb.from("gift_policies").select("*").eq("account_id", this.accountId);
    if (activeOnly) q = q.eq("active", true);
    return (check(await q.order("created_at")) as Row[]).map(mapPolicy);
  }

  async insertPolicy(p: PolicyInput): Promise<Policy> {
    return mapPolicy(check(await this.sb.from("gift_policies").insert({ account_id: this.accountId, ...this.policyRow(p) }).select("*").single()) as Row);
  }

  async updatePolicy(id: string, p: PolicyInput): Promise<Policy | null> {
    const row = check(await this.sb.from("gift_policies").update(this.policyRow(p)).eq("id", id).eq("account_id", this.accountId).select("*").maybeSingle());
    return row ? mapPolicy(row as Row) : null;
  }

  async deletePolicy(id: string): Promise<boolean> {
    return (check(await this.sb.from("gift_policies").delete().eq("id", id).eq("account_id", this.accountId).select("id")) as Row[]).length > 0;
  }

  // ------------------------------------------------------------------- plans

  async insertPlan(p: { title: string; plannedFor?: string; budgetCents?: number; currency: string; notes?: string }): Promise<string> {
    const row = check(
      await this.sb
        .from("appreciation_plans")
        .insert({ account_id: this.accountId, title: p.title, planned_for: p.plannedFor ?? null, budget: fromCents(p.budgetCents), currency: p.currency, notes: p.notes ?? null })
        .select("id")
        .single(),
    ) as Row;
    return row.id;
  }

  async listPlans(): Promise<Omit<Plan, "items" | "totals">[]> {
    const rows = check(await this.sb.from("appreciation_plans").select("*").eq("account_id", this.accountId).order("planned_for", { ascending: false, nullsFirst: true }).order("created_at", { ascending: false }));
    return (rows as Row[]).map(mapPlanRow);
  }

  async getPlanRow(id: string): Promise<Omit<Plan, "items" | "totals"> | null> {
    const row = check(await this.sb.from("appreciation_plans").select("*").eq("id", id).eq("account_id", this.accountId).maybeSingle());
    return row ? mapPlanRow(row as Row) : null;
  }

  async updatePlan(id: string, p: { title?: string; plannedFor?: string | null; budgetCents?: number | null; notes?: string | null; status?: Plan["status"] }): Promise<boolean> {
    const fields = defined({ title: p.title, planned_for: p.plannedFor, budget: p.budgetCents === undefined ? undefined : fromCents(p.budgetCents), notes: p.notes, status: p.status });
    if (!Object.keys(fields).length) return Boolean(await this.getPlanRow(id));
    return (check(await this.sb.from("appreciation_plans").update(fields).eq("id", id).eq("account_id", this.accountId).select("id")) as Row[]).length > 0;
  }

  async deletePlan(id: string): Promise<boolean> {
    // Planned items go with the plan; anything already done stays in history.
    check(await this.sb.from("gestures").update({ deleted_at: new Date().toISOString() }).eq("plan_id", id).eq("account_id", this.accountId).eq("status", "planned"));
    return (check(await this.sb.from("appreciation_plans").delete().eq("id", id).eq("account_id", this.accountId).select("id")) as Row[]).length > 0;
  }
}
