import {
  type BudgetInput,
  type BudgetStatus,
  type ExpenseReport,
  type Gesture,
  type GestureInput,
  GestureInput as GestureInputSchema,
  type GesturePatch,
  type GiftIdea,
  type GiftIdeaInput,
  type Plan,
  type PlanInput,
  type PlanItemInput,
  type Policy,
  type PolicyFinding,
  type Recipient,
  type RepeatMatch,
} from "@/lib/appreciation/types";
import type { SupabaseClient } from "@supabase/supabase-js";
import { budgetStatus, checkPolicies, gestureMatchesBudget, expenseCsv, expenseReport, findRepeats, hasBlocking, itemTags, policiesFor } from "./logic";
import {
  type Directory,
  type PhotoStorage,
  type ReminderSink,
  notConnectedDirectory,
  notConnectedReminders,
  notConnectedStorage,
} from "./ports";
import { AppreciationRepository, NotFoundError } from "./repository";

export class PolicyBlockedError extends Error {
  constructor(public readonly findings: PolicyFinding[]) {
    super("A gift policy blocks this gesture. Adjust it, or save with overridePolicy: true.");
  }
}

export class ValidationError extends Error {}

export interface AppreciationDeps {
  /** The signed-in user's Supabase client (c.var.supabase), so RLS applies. */
  supabase: SupabaseClient;
  accountId: string;
  directory?: Directory;
  reminders?: ReminderSink;
  storage?: PhotoStorage;
  /** Today's date in the user's time zone, YYYY-MM-DD. */
  today?: () => string;
}

export interface SaveResult {
  gesture: Gesture;
  repeats: RepeatMatch[];
  policyFindings: PolicyFinding[];
}

const PHOTO_TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic", "image/heif": "heif" };

export class AppreciationService {
  readonly repo: AppreciationRepository;
  readonly directory: Directory;
  readonly reminders: ReminderSink;
  readonly storage: PhotoStorage;
  readonly today: () => string;

  constructor(private readonly deps: AppreciationDeps) {
    this.repo = new AppreciationRepository(deps.supabase, deps.accountId);
    this.directory = deps.directory ?? notConnectedDirectory;
    this.reminders = deps.reminders ?? notConnectedReminders;
    this.storage = deps.storage ?? notConnectedStorage;
    this.today = deps.today ?? (() => new Date().toISOString().slice(0, 10));
  }

  // ------------------------------------------------------------ gestures

  /** Preview repeat and policy notes without saving (used while the form is open). */
  async check(input: Pick<GestureInput, "kind" | "title" | "description" | "costCents" | "recipients" | "occasionLabel" | "occurredOn" | "plannedFor">, excludeId?: string) {
    const history = await this.historyFor(input.recipients);
    const repeats = findRepeats({ ...input, description: input.description ?? null }, history, { excludeId });
    const policyFindings = await this.policyFindings(input, excludeId);
    return { repeats, policyFindings };
  }

  async createGesture(raw: GestureInput): Promise<SaveResult> {
    const input = normalizeDates(raw, this.today());
    const { repeats, policyFindings } = await this.check(input);
    const findings = this.applyOverride(policyFindings, input.overridePolicy);
    const tags = itemTags(input.title, input.description);

    const id = await this.repo.insertGesture(input, { itemTags: tags, policyNotes: findings });
    if (input.giftIdeaId && input.status !== "cancelled") {
      await this.repo.updateIdea(input.giftIdeaId, { status: input.status === "done" ? "given" : "planned", givenGestureId: id });
    }
    const gesture = (await this.repo.getGesture(id))!;
    await this.syncReminders(gesture);
    return { gesture, repeats, policyFindings: findings };
  }

  async updateGesture(id: string, patch: GesturePatch): Promise<SaveResult> {
    const current = await this.repo.getGesture(id);
    if (!current) throw new NotFoundError("gesture");
    const merged = {
      kind: patch.kind ?? current.kind,
      title: patch.title ?? current.title,
      description: patch.description ?? current.description,
      costCents: patch.costCents ?? current.costCents,
      recipients: patch.recipients ?? current.recipients,
      occasionLabel: patch.occasionLabel ?? current.occasionLabel,
      occurredOn: patch.occurredOn ?? current.occurredOn,
      plannedFor: patch.plannedFor ?? current.plannedFor,
    };
    const status = patch.status ?? current.status;
    if (status === "done" && !merged.occurredOn) merged.occurredOn = this.today();

    const touchesChecks = ["kind", "title", "description", "costCents", "recipients"].some((k) => k in patch);
    let repeats: RepeatMatch[] = [];
    let findings = current.policyNotes;
    if (touchesChecks) {
      const res = await this.check({ ...merged, description: merged.description ?? undefined, costCents: merged.costCents ?? undefined, occasionLabel: merged.occasionLabel ?? undefined, occurredOn: merged.occurredOn ?? undefined, plannedFor: merged.plannedFor ?? undefined }, id);
      repeats = res.repeats;
      findings = this.applyOverride(res.policyFindings, patch.overridePolicy ?? false);
    }

    {
      const ok = await this.repo.updateGesture(
        id,
        {
          ...patch,
          occurredOn: merged.occurredOn ?? undefined,
          ...(touchesChecks ? { itemTags: itemTags(merged.title, merged.description), policyNotes: findings } : {}),
        },
      );
      if (!ok) throw new NotFoundError("gesture");
      const ideaId = patch.giftIdeaId ?? current.giftIdeaId;
      if (ideaId && patch.status && patch.status !== current.status) {
        await this.repo.updateIdea(ideaId, { status: patch.status === "done" ? "given" : patch.status === "planned" ? "planned" : "idea", givenGestureId: patch.status === "cancelled" ? null : id });
      }
    }
    const gesture = (await this.repo.getGesture(id))!;
    await this.syncReminders(gesture);
    return { gesture, repeats, policyFindings: findings };
  }

  /** Mark a planned gesture as done, optionally recording the actual cost and how it landed. */
  completeGesture(id: string, p: { occurredOn?: string; costCents?: number; recipientResponse?: string; notes?: string } = {}) {
    return this.updateGesture(id, { status: "done", occurredOn: p.occurredOn ?? this.today(), costCents: p.costCents, recipientResponse: p.recipientResponse, notes: p.notes });
  }

  async deleteGesture(id: string): Promise<void> {
    const g = await this.repo.getGesture(id);
    if (!g) throw new NotFoundError("gesture");
    await this.repo.deleteGesture(id);
    await this.reminders.resolveSourcedReminder(this.deps.accountId, { source: "appreciation", sourceId: id, kind: "planned_gift" });
    await this.reminders.resolveSourcedReminder(this.deps.accountId, { source: "appreciation", sourceId: id, kind: "thank_you" });
  }

  async getGesture(id: string, withPhotoUrls = true): Promise<Gesture> {
    const g = await this.repo.getGesture(id);
    if (!g) throw new NotFoundError("gesture");
    return withPhotoUrls ? this.signPhotos(g) : g;
  }

  // -------------------------------------------------------------- photos

  async attachPhoto(gestureId: string, path: string, contentType: string, caption?: string) {
    // Uploaded first via POST /api/v1/files/upload-url with bucket "photos", folder "gifts".
    if (!path.startsWith(`${this.deps.accountId}/gifts/`) || path.includes("..")) throw new ValidationError("Upload the photo with bucket \"photos\" and folder \"gifts\" first");
    if (!PHOTO_TYPES[contentType]) throw new ValidationError(`Unsupported photo type ${contentType}`);
    return this.repo.addPhoto(gestureId, path, contentType, caption);
  }

  async removePhoto(gestureId: string, photoId: string) {
    const path = await this.repo.deletePhoto(gestureId, photoId);
    if (!path) throw new NotFoundError("photo");
    await this.storage.remove(path);
  }

  private async signPhotos(g: Gesture): Promise<Gesture> {
    if (!this.storage.connected || g.photos.length === 0) return g;
    const photos = await Promise.all(g.photos.map(async (p) => ({ ...p, url: await this.storage.signedUrl(p.storageKey, 600) })));
    return { ...g, photos };
  }

  // ---------------------------------------------------------- gift ideas

  async createIdea(input: GiftIdeaInput) {
    const idea = await this.repo.insertIdea(input, itemTags(input.title, input.description));
    const recipients = recipientOf(idea);
    const repeats = recipients.length ? findRepeats({ kind: "other", title: idea.title, description: idea.description, recipients }, await this.historyFor(recipients), { threshold: 0.5 }) : [];
    return { idea, repeats };
  }

  async updateIdea(id: string, patch: Partial<GiftIdeaInput>) {
    const current = await this.repo.getIdea(id);
    if (!current) throw new NotFoundError("gift idea");
    if (patch.personId && (patch.organizationId ?? current.organizationId)) throw new ValidationError("A gift idea is for one contact or one office");
    const tags = patch.title || patch.description ? itemTags(patch.title ?? current.title, patch.description ?? current.description) : undefined;
    return (await this.repo.updateIdea(id, { ...patch, itemTags: tags }))!;
  }

  /** Turn a saved idea into a gesture (planned or done). */
  async useIdea(id: string, p: { kind: GestureInput["kind"]; status?: "planned" | "done"; occurredOn?: string; plannedFor?: string; costCents?: number; recipients?: Recipient[]; overridePolicy?: boolean }) {
    const idea = await this.repo.getIdea(id);
    if (!idea) throw new NotFoundError("gift idea");
    const recipients = p.recipients ?? recipientOf(idea);
    const input = GestureInputSchema.parse({
      kind: p.kind,
      status: p.status ?? "done",
      title: idea.title,
      description: idea.description ?? undefined,
      costCents: p.costCents ?? idea.estCostCents ?? undefined,
      currency: idea.currency,
      occasionLabel: idea.occasionLabel ?? undefined,
      occurredOn: p.occurredOn,
      plannedFor: p.plannedFor,
      recipients,
      giftIdeaId: idea.id,
      overridePolicy: p.overridePolicy ?? false,
    });
    return this.createGesture(input);
  }

  // ------------------------------------------------------------- budgets

  async budgetStatuses(): Promise<BudgetStatus[]> {
    const budgets = await this.repo.listBudgets(true);
    if (budgets.length === 0) return [];
    const today = this.today();
    const year = today.slice(0, 4);
    // Widest window any budget can need: custom ranges, or this calendar year.
    const from = budgets.reduce((m, b) => (b.period === "custom" && b.startsOn! < m ? b.startsOn! : m), `${year}-01-01`);
    const to = budgets.reduce((m, b) => (b.period === "custom" && b.endsOn! > m ? b.endsOn! : m), `${year}-12-31`);
    const gestures = await this.repo.listGestures({ from, to, direction: "given", limit: 1000 });
    return budgets.map((b) => budgetStatus(b, gestures, today));
  }

  /** Budgets this candidate would count against, with the cost added, for a pre-save check. */
  async budgetImpact(input: Pick<GestureInput, "kind" | "costCents" | "recipients" | "currency">): Promise<BudgetStatus[]> {
    const statuses = await this.budgetStatuses();
    const fake = { kind: input.kind, recipients: input.recipients, currency: input.currency, direction: "given", status: "planned" } as Gesture;
    return statuses
      .filter((s) => gestureMatchesBudget(fake, s.budget))
      .map((s) => {
        const remaining = s.remainingCents - (input.costCents ?? 0);
        return { ...s, plannedCents: s.plannedCents + (input.costCents ?? 0), remainingCents: remaining, overBudget: remaining < 0 };
      });
  }

  // -------------------------------------------------------------- report

  async report(from: string, to: string, currency = "USD"): Promise<ExpenseReport> {
    const gestures = await this.repo.listGestures({ from, to, direction: "given", status: "done", limit: 1000 });
    const names = await this.directory.names(gestures.flatMap((g) => g.recipients));
    return expenseReport(gestures, { from, to, currency, names, budgets: await this.budgetStatuses() });
  }

  async reportCsv(from: string, to: string): Promise<string> {
    const gestures = await this.repo.listGestures({ from, to, direction: "given", status: "done", limit: 1000 });
    const names = await this.directory.names(gestures.flatMap((g) => g.recipients));
    return expenseCsv(gestures, names, from, to);
  }

  // --------------------------------------------------------------- plans

  /** One plan, many contacts/offices: each item becomes a planned gesture linked to the plan. */
  async createPlan(input: PlanInput): Promise<Plan & { itemNotes: { title: string; repeats: RepeatMatch[]; policyFindings: PolicyFinding[] }[] }> {
    const itemNotes: { title: string; repeats: RepeatMatch[]; policyFindings: PolicyFinding[] }[] = [];
    const planId = await this.repo.insertPlan(input);
    try {
      for (const item of input.items) {
        const gi = GestureInputSchema.parse({
          ...item,
          status: "planned",
          plannedFor: item.plannedFor ?? input.plannedFor,
          currency: input.currency,
          planId,
          overridePolicy: true, // a plan is a draft: record notes, don't block
        });
        const res = await this.createGesture(gi);
        itemNotes.push({ title: item.title, repeats: res.repeats, policyFindings: res.policyFindings });
      }
    } catch (e) {
      await this.repo.deletePlan(planId); // compensate: don't leave a half-made plan behind
      throw e;
    }
    return { ...(await this.getPlan(planId)), itemNotes };
  }

  async getPlan(id: string): Promise<Plan> {
    const row = await this.repo.getPlanRow(id);
    if (!row) throw new NotFoundError("plan");
    const items = await this.repo.listGestures({ planId: id, limit: 1000 });
    const live = items.filter((g) => g.status !== "cancelled");
    return {
      ...row,
      items,
      totals: {
        plannedCents: live.reduce((s, g) => s + (g.costCents ?? 0), 0),
        doneCents: live.filter((g) => g.status === "done").reduce((s, g) => s + (g.costCents ?? 0), 0),
        itemCount: live.length,
        doneCount: live.filter((g) => g.status === "done").length,
      },
    };
  }

  async addPlanItem(planId: string, item: PlanItemInput) {
    const plan = await this.repo.getPlanRow(planId);
    if (!plan) throw new NotFoundError("plan");
    return this.createGesture(GestureInputSchema.parse({ ...item, status: "planned", plannedFor: item.plannedFor ?? plan.plannedFor ?? undefined, currency: plan.currency, planId, overridePolicy: true }));
  }

  // ------------------------------------------------------------ summaries

  /** Recent gestures and open ideas for one contact or office, for briefings and profile pages. */
  async summary(subject: { personId: string } | { organizationId: string }) {
    const filter = "personId" in subject ? { personId: subject.personId } : { organizationId: subject.organizationId };
    const [recent, planned, ideas] = await Promise.all([
      this.repo.listGestures({ ...filter, status: "done", limit: 10 }),
      this.repo.listGestures({ ...filter, status: "planned", limit: 10 }),
      this.repo.listIdeas({ ...filter }),
    ]);
    const names = await this.directory.names([...recent, ...planned].flatMap((g) => g.recipients));
    const item = (g: Gesture) => ({
      id: g.id,
      kind: g.kind,
      title: g.title,
      date: g.occurredOn ?? g.plannedFor,
      description: g.description,
      occasion: g.occasionLabel,
      recipientResponse: g.recipientResponse,
      recipients: g.recipients.map((r) => ({ ...r, name: names.get((r.personId ?? r.organizationId)!) ?? null })),
    });
    const lastThankYou = recent.find((g) => g.kind === "thank_you_card");
    return {
      subject,
      recentGestures: recent.map(item),
      plannedGestures: planned.map(item),
      openGiftIdeas: ideas.filter((i) => i.status === "idea" || i.status === "planned").map((i) => ({ id: i.id, title: i.title, estCostCents: i.estCostCents, occasion: i.occasionLabel, createdAt: i.createdAt })),
      lastThankYouOn: lastThankYou?.occurredOn ?? null,
    };
  }

  // ------------------------------------------------------------ internals

  async historyFor(recipients: Recipient[]): Promise<Gesture[]> {
    if (recipients.length === 0) return [];
    const lists = await Promise.all(
      recipients.map((r) => this.repo.listGestures({ ...(r.personId ? { personId: r.personId } : { organizationId: r.organizationId }), limit: 300 })),
    );
    const byId = new Map<string, Gesture>();
    for (const g of lists.flat()) byId.set(g.id, g);
    return [...byId.values()];
  }

  private async policyFindings(input: Pick<GestureInput, "kind" | "title" | "description" | "costCents" | "recipients" | "occurredOn" | "plannedFor">, excludeId?: string): Promise<PolicyFinding[]> {
    const policies = policiesFor(input.recipients, await this.repo.listPolicies(true));
    if (policies.length === 0) return [];
    const year = Number((input.occurredOn ?? input.plannedFor ?? this.today()).slice(0, 4));
    const spend: Record<string, number> = {};
    for (const p of policies) if (p.maxPerRecipientPerYearCents != null) spend[p.id] = await this.yearSpend(p, input.recipients, year, excludeId);
    return checkPolicies(input, policies, spend);
  }

  /**
   * Spend so far this year that counts toward a policy's yearly per-recipient limit (excluding one
   * gesture). Office policies count whole gestures; person and "all" policies count each person's share.
   * For "all", the highest-spend recipient of this gesture is what gets checked.
   */
  private async yearSpend(p: Policy, recipients: Recipient[], year: number, excludeId?: string): Promise<number> {
    const targets: Recipient[] =
      p.appliesTo === "organization" ? [{ organizationId: p.organizationId! }] : p.appliesTo === "person" ? [{ personId: p.personId! }] : recipients;
    let max = 0;
    for (const t of targets) {
      const list = await this.repo.listGestures({ ...(t.personId ? { personId: t.personId } : { organizationId: t.organizationId }), direction: "given", from: `${year}-01-01`, to: `${year}-12-31`, limit: 1000 });
      const total = list
        .filter((g) => g.id !== excludeId && g.status !== "cancelled")
        .reduce((sum, g) => sum + (p.appliesTo === "organization" ? (g.costCents ?? 0) : Math.round((g.costCents ?? 0) / Math.max(1, g.recipients.length))), 0);
      max = Math.max(max, total);
    }
    return max;
  }

  private applyOverride(findings: PolicyFinding[], override: boolean): PolicyFinding[] {
    if (!hasBlocking(findings)) return findings;
    if (!override) throw new PolicyBlockedError(findings);
    return findings.map((f) => (f.severity === "block" ? { ...f, overridden: true } : f));
  }

  /** Keep the reminders feature in step: planned gifts and thank-yous owed (first recipient). */
  private async syncReminders(g: Gesture): Promise<void> {
    if (!this.reminders.connected) return;
    const acct = this.deps.accountId;
    const first = g.recipients[0];
    const who = first?.personId ? { contactId: first.personId } : first?.organizationId ? { officeId: first.organizationId } : null;

    if (g.direction === "given") {
      if (g.status === "planned" && g.plannedFor && who) {
        await this.reminders.upsertSourcedReminder(acct, { kind: "planned_gift", title: g.title, dueOn: g.plannedFor, dueTime: "09:00", ...who, source: "appreciation", sourceId: g.id, notes: g.description ?? undefined });
      } else {
        await this.reminders.resolveSourcedReminder(acct, { source: "appreciation", sourceId: g.id, kind: "planned_gift" });
      }
    } else if (who) {
      if (g.thankYouSentAt || g.status === "cancelled") {
        await this.reminders.resolveSourcedReminder(acct, { source: "appreciation", sourceId: g.id, kind: "thank_you" });
      } else {
        const received = g.occurredOn ?? this.today();
        await this.reminders.upsertSourcedReminder(acct, { kind: "thank_you", title: `Thank-you for: ${g.title}`, dueOn: addDays(received, 2), dueTime: "09:00", ...who, source: "appreciation", sourceId: g.id });
      }
    }
  }
}

function recipientOf(i: Pick<GiftIdea, "personId" | "organizationId">): Recipient[] {
  return i.personId ? [{ personId: i.personId }] : i.organizationId ? [{ organizationId: i.organizationId }] : [];
}

function normalizeDates(input: GestureInput, today: string): GestureInput {
  if (input.status === "done" && !input.occurredOn) return { ...input, occurredOn: input.plannedFor ?? today };
  return input;
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
