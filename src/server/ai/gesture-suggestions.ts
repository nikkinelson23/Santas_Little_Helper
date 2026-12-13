import "server-only";
/**
 * Thoughtful gesture suggestions, grounded only in stored data: saved preferences, upcoming
 * occasions, past gestures, open gift ideas, the chosen budget and any gift policies.
 *
 * Every suggestion must cite the stored records it's based on; suggestions that cite nothing
 * real are dropped. Results are then checked for repeats, policy limits and budget in code,
 * not trusted from the model. When no AI client is configured, a rules-based fallback suggests
 * from saved ideas and preferences and says so (source: "rules").
 */
import { z } from "zod";
import {
  GESTURE_KINDS,
  GESTURE_KIND_LABELS,
  type Gesture,
  type GestureKind,
  type GestureSuggestion,
  type GiftIdea,
  type Policy,
  type SuggestionRequest,
  type SuggestionResponse,
} from "@/lib/appreciation/types";
import { checkPolicies, findRepeats, fmt, policiesFor } from "@/server/appreciation/logic";
import type { Occasion, Preference, Subject } from "@/server/appreciation/ports";
import type { AppreciationService } from "@/server/appreciation/service";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { HTTPException } from "hono/http-exception";
import { assertAiQuota, getAnthropic, recordAiUsage } from "./client";

/**
 * The one capability suggestions need. Structurally matches the shared LlmClient
 * (src/server/ai/llm.ts from the voice notes feature), so that client can be passed in directly.
 */
export interface JsonLlm {
  generateJson<S extends z.ZodType>(opts: { system: string; prompt: string; schema: S; task?: "suggestions"; maxTokens?: number }): Promise<z.infer<S>>;
}
export class LlmRefusalError extends Error {}
export class LlmOutputError extends Error {}

const MODEL = process.env.SLH_MODEL_SUGGESTIONS ?? "claude-opus-5-5";

/** Claude-backed JsonLlm for one signed-in user: checks the AI quota first and records usage after. */
export function claudeSuggestionsLlm(supabase: SupabaseClient, accountId: string, userId: string): JsonLlm {
  return {
    async generateJson(opts) {
      await assertAiQuota(supabase, accountId, userId);
      const response = await getAnthropic().beta.messages.parse({
        model: MODEL,
        max_tokens: opts.maxTokens ?? 8000,
        system: opts.system,
        thinking: { type: "adaptive" },
        messages: [{ role: "user", content: opts.prompt }],
        output_config: { effort: "medium", format: betaZodOutputFormat(opts.schema) },
        // On a safety decline the API re-runs the request on a fallback model.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      } as Parameters<Anthropic["beta"]["messages"]["parse"]>[0]);
      await recordAiUsage(supabase, { accountId, userId, task: "gesture_suggestions", model: response.model ?? MODEL, usage: response.usage });
      if (response.stop_reason === "refusal") throw new LlmRefusalError("Request declined");
      if (response.stop_reason === "max_tokens") throw new LlmOutputError("Output hit max_tokens");
      const parsed = (response as { parsed_output?: unknown }).parsed_output;
      if (parsed == null) throw new LlmOutputError("Model output did not match the schema");
      return parsed as never;
    },
  };
}

export const SuggestionOutput = z.object({
  suggestions: z
    .array(
      z.object({
        kind: z.enum(GESTURE_KINDS),
        title: z.string().describe("Short, specific: 'Oat-milk latte delivery for Priya', not 'Coffee'"),
        why: z.string().describe("One or two sentences tying it to the cited facts"),
        estCostCents: z.number().int().nullable(),
        basedOnIds: z.array(z.string()).describe("Ids from the context list that this suggestion relies on"),
      }),
    )
    .max(8),
  notes: z.array(z.string()).describe("Anything NIKKI should know, e.g. missing preferences. Empty if none."),
});

export const SYSTEM_PROMPT = `You help a thoughtful person plan small acts of appreciation for people and offices in their life.

Principles:
- Genuine thoughtfulness over transactions. Never frame gestures as a way to earn, score, or balance a relationship. No ratings, points or ROI language.
- Use only the facts in the context. Do not invent preferences, names, allergies or occasions. If the context is thin, suggest simple, low-risk gestures (a handwritten note, a personal check-in) and say what information would help in notes.
- Respect every "avoid", "dislikes", dietary and allergy fact. Never suggest something that conflicts with them.
- Do not repeat a past gesture closely. Vary the kind and the item.
- Stay within the budget and the gift policy limits when given. Free gestures (notes, check-ins) are welcome.
- Favor upcoming occasions when there are any.
- Each suggestion must list in basedOnIds the context ids it relies on (preferences, occasions, past gestures, gift ideas, policy, budget).
- Write titles and reasons in plain, warm language. Keep each "why" under 40 words.`;

type ContextRef = GestureSuggestion["basedOn"][number];

export interface SuggestionContext {
  subjectName: string | null;
  subjectType: "person" | "organization";
  preferences: Preference[];
  occasions: Occasion[];
  pastGestures: Gesture[];
  ideas: GiftIdea[];
  policies: Policy[];
  budgetCents: number | null;
  budgetSource: string | null;
  occasionLabel: string | null;
  today: string;
}

export async function gatherContext(svc: AppreciationService, req: SuggestionRequest): Promise<SuggestionContext> {
  const subject: Subject = req.personId ? { personId: req.personId } : { organizationId: req.organizationId! };
  const recipients = [subject];
  const today = svc.today();
  const [names, preferences, occasions, history, ideas, policies, impact] = await Promise.all([
    svc.directory.names(recipients),
    svc.directory.preferences(subject),
    svc.directory.upcomingOccasions(subject, today, 60),
    svc.historyFor(recipients),
    svc.repo.listIdeas(req.personId ? { personId: req.personId } : { organizationId: req.organizationId }),
    svc.repo.listPolicies(true),
    svc.budgetImpact({ kind: "other", costCents: 0, recipients, currency: "USD" }),
  ]);

  // Budget: what NIKKI asked for, else the tightest remaining matching budget.
  let budgetCents = req.budgetCents ?? null;
  let budgetSource: string | null = req.budgetCents != null ? "Chosen for this request" : null;
  if (budgetCents == null && impact.length) {
    const tight = impact.reduce((a, b) => (b.remainingCents < a.remainingCents ? b : a));
    budgetCents = Math.max(0, tight.remainingCents);
    budgetSource = `Remaining in "${tight.budget.name}"`;
  }
  const twoYearsAgo = `${Number(today.slice(0, 4)) - 2}${today.slice(4)}`;
  return {
    subjectName: names.get((req.personId ?? req.organizationId)!) ?? null,
    subjectType: req.personId ? "person" : "organization",
    preferences,
    occasions,
    pastGestures: history.filter((g) => g.direction === "given" && (g.occurredOn ?? g.plannedFor ?? "") >= twoYearsAgo).slice(0, 30),
    ideas: ideas.filter((i) => i.status === "idea" || i.status === "planned"),
    policies: policiesFor(recipients, policies),
    budgetCents,
    budgetSource,
    occasionLabel: req.occasionLabel ?? null,
    today,
  };
}

/** Renders the context as a list of id-tagged facts for the model to cite. */
export function renderContext(ctx: SuggestionContext): { text: string; refs: Map<string, ContextRef> } {
  const refs = new Map<string, ContextRef>();
  const lines: string[] = [];
  const add = (ref: ContextRef, line: string) => {
    refs.set(ref.id, ref);
    lines.push(`- [${ref.id}] ${line}`);
  };
  lines.push(`Today: ${ctx.today}`);
  lines.push(`Recipient: ${ctx.subjectName ?? "(name not available)"} (${ctx.subjectType === "person" ? "a person" : "an office or organization"})`);
  if (ctx.occasionLabel) lines.push(`Requested occasion: ${ctx.occasionLabel}`);

  lines.push("\nPreferences:");
  if (!ctx.preferences.length) lines.push("- none saved");
  for (const p of ctx.preferences) add({ type: "preference", id: p.id, label: `${p.category}: ${p.value}` }, `${p.sentiment.toUpperCase()} ${p.category}: ${p.value}${p.note ? ` (${p.note})` : ""}`);

  lines.push("\nUpcoming occasions (next 60 days):");
  if (!ctx.occasions.length) lines.push("- none saved");
  for (const o of ctx.occasions) add({ type: "occasion", id: o.id, label: `${o.label} on ${o.date}` }, `${o.label} on ${o.date}`);

  lines.push("\nPast gestures (most recent first; avoid repeating):");
  if (!ctx.pastGestures.length) lines.push("- none recorded");
  for (const g of ctx.pastGestures) {
    const cost = g.costCents != null ? `, ${fmt(g.costCents, g.currency)}` : "";
    const resp = g.recipientResponse ? `; response: ${g.recipientResponse}` : "";
    add({ type: "gesture", id: g.id, label: `${g.title} (${g.occurredOn ?? g.plannedFor ?? "undated"})` }, `${g.occurredOn ?? g.plannedFor ?? "undated"} ${GESTURE_KIND_LABELS[g.kind]}: ${g.title}${cost}${g.occasionLabel ? ` for ${g.occasionLabel}` : ""}${resp}`);
  }

  lines.push("\nSaved gift ideas:");
  if (!ctx.ideas.length) lines.push("- none saved");
  for (const i of ctx.ideas) add({ type: "gift_idea", id: i.id, label: i.title }, `${i.title}${i.estCostCents != null ? ` (~${fmt(i.estCostCents, i.currency)})` : ""}${i.occasionLabel ? ` for ${i.occasionLabel}` : ""}${i.notes ? ` - ${i.notes}` : ""}`);

  lines.push("\nGift policies:");
  if (!ctx.policies.length) lines.push("- none");
  for (const p of ctx.policies) {
    const parts = [
      p.maxPerGestureCents != null ? `max ${fmt(p.maxPerGestureCents)} per gesture` : null,
      p.maxPerRecipientPerYearCents != null ? `max ${fmt(p.maxPerRecipientPerYearCents)} per year` : null,
      p.disallowedKinds.length ? `not allowed: ${p.disallowedKinds.map((k) => GESTURE_KIND_LABELS[k]).join(", ")}` : null,
      p.disallowedKeywords.length ? `not allowed: ${p.disallowedKeywords.join(", ")}` : null,
      p.notes ?? null,
    ].filter(Boolean);
    add({ type: "policy", id: p.id, label: p.name }, `${p.name}: ${parts.join("; ")}`);
  }

  if (ctx.budgetCents != null) add({ type: "budget", id: "budget", label: ctx.budgetSource ?? "Budget" }, `Budget: ${fmt(ctx.budgetCents)} (${ctx.budgetSource})`);
  else lines.push("\nBudget: none set");

  return { text: lines.join("\n"), refs };
}

export async function suggestGestures(svc: AppreciationService, llm: JsonLlm | null, req: SuggestionRequest): Promise<SuggestionResponse> {
  const ctx = await gatherContext(svc, req);
  const notes: string[] = [];
  if (!svc.directory.connected) notes.push("Contact profiles aren't connected yet, so saved preferences and occasions weren't used.");

  if (llm) {
    const { text, refs } = renderContext(ctx);
    try {
      const out = await llm.generateJson({
        task: "suggestions",
        system: SYSTEM_PROMPT,
        prompt: `Suggest up to ${req.count} thoughtful gestures for this recipient.\n\n${text}`,
        schema: SuggestionOutput,
        maxTokens: 8000,
      });
      const suggestions = out.suggestions
        .map((s) => ({ ...s, basedOn: s.basedOnIds.map((id) => refs.get(id)).filter((r): r is ContextRef => Boolean(r)) }))
        .filter((s) => s.basedOn.length > 0) // ungrounded suggestions are dropped
        .slice(0, req.count)
        .map((s) => finalize(s, ctx, req));
      return { source: "ai", aiAvailable: true, suggestions, budgetCents: ctx.budgetCents, notes: [...notes, ...out.notes] };
    } catch (e) {
      if (e instanceof HTTPException && (e.status === 403 || e.status === 429)) {
        notes.push(`${e.message} These come from your saved ideas and preferences.`);
      } else if (e instanceof LlmRefusalError || e instanceof LlmOutputError) {
        notes.push("AI suggestions weren't available for this request, so these come from your saved ideas and preferences.");
      } else {
        throw e;
      }
    }
  } else {
    notes.push("AI isn't configured yet, so these come from your saved ideas and preferences.");
  }
  return { source: "rules", aiAvailable: Boolean(llm), suggestions: ruleSuggestions(ctx, req), budgetCents: ctx.budgetCents, notes };
}

function finalize(
  s: { kind: GestureKind; title: string; why: string; estCostCents: number | null; basedOn: ContextRef[] },
  ctx: SuggestionContext,
  req: SuggestionRequest,
): GestureSuggestion {
  const recipients = [req.personId ? { personId: req.personId } : { organizationId: req.organizationId! }];
  const repeat = findRepeats({ kind: s.kind, title: s.title, description: s.why, occasionLabel: ctx.occasionLabel, recipients }, ctx.pastGestures, { limit: 1 })[0] ?? null;
  const policyNotes = checkPolicies({ kind: s.kind, title: s.title, description: s.why, costCents: s.estCostCents, recipients }, ctx.policies);
  return {
    kind: s.kind,
    title: s.title,
    why: s.why,
    estCostCents: s.estCostCents,
    basedOn: s.basedOn,
    repeatWarning: repeat,
    policyNotes,
    withinBudget: ctx.budgetCents == null || s.estCostCents == null ? null : s.estCostCents <= ctx.budgetCents,
  };
}

const PREF_TO_KIND: Record<string, GestureKind> = {
  coffee_drinks: "coffee_delivery",
  flowers: "flowers",
  snacks_desserts: "office_treats",
  office_treats: "office_treats",
  foods: "lunch_delivery",
  restaurants: "lunch_delivery",
};

/** Deterministic fallback: saved ideas first, then "likes" that map to a gesture, then a note. */
export function ruleSuggestions(ctx: SuggestionContext, req: SuggestionRequest): GestureSuggestion[] {
  const out: GestureSuggestion[] = [];
  const occasion = ctx.occasions[0];
  const occRef: ContextRef[] = occasion ? [{ type: "occasion", id: occasion.id, label: `${occasion.label} on ${occasion.date}` }] : [];
  const name = ctx.subjectName ?? (ctx.subjectType === "person" ? "them" : "the office");

  for (const idea of ctx.ideas) {
    if (ctx.budgetCents != null && idea.estCostCents != null && idea.estCostCents > ctx.budgetCents) continue;
    out.push(finalize({ kind: occasion?.label.toLowerCase().includes("birthday") ? "birthday_gift" : "other", title: idea.title, why: `You saved this idea${idea.occasionLabel ? ` for ${idea.occasionLabel}` : ""}.`, estCostCents: idea.estCostCents, basedOn: [{ type: "gift_idea", id: idea.id, label: idea.title }, ...occRef] }, ctx, req));
  }
  for (const p of ctx.preferences) {
    const kind = PREF_TO_KIND[p.category];
    if (!kind || p.sentiment !== "likes") continue;
    const title = `${GESTURE_KIND_LABELS[kind]}: ${p.value}`;
    const s = finalize({ kind, title, why: `${name} likes ${p.value}.`, estCostCents: null, basedOn: [{ type: "preference", id: p.id, label: `${p.category}: ${p.value}` }, ...occRef] }, ctx, req);
    if (!s.repeatWarning && s.policyNotes.every((f) => f.rule !== "disallowed_kind")) out.push(s);
  }
  if (occasion) {
    out.push(finalize({ kind: "other", title: `Handwritten card for ${occasion.label}`, why: `${occasion.label} is on ${occasion.date}. A personal note costs little and means a lot.`, estCostCents: 600, basedOn: occRef }, ctx, req));
  }
  return out.slice(0, req.count);
}
