/**
 * Making Spirits Bright (gesture log) and Little Surprises (gift ideas) shared types.
 *
 * Deliberately no relationship "scores": the model records what was done, for whom,
 * and how it landed, so NIKKI can remember and stay thoughtful. Nothing here ranks people.
 */
import { z } from "zod";

export const GESTURE_KINDS = [
  "coffee_delivery",
  "breakfast_delivery",
  "lunch_delivery",
  "office_treats",
  "birthday_gift",
  "thank_you_card",
  "flowers",
  "holiday_gift",
  "congratulations",
  "personal_check_in",
  "other",
] as const;
export type GestureKind = (typeof GESTURE_KINDS)[number];

export const GESTURE_KIND_LABELS: Record<GestureKind, string> = {
  coffee_delivery: "Coffee delivery",
  breakfast_delivery: "Breakfast delivery",
  lunch_delivery: "Lunch delivery",
  office_treats: "Office treats",
  birthday_gift: "Birthday gift",
  thank_you_card: "Thank-you card",
  flowers: "Flowers",
  holiday_gift: "Holiday gift",
  congratulations: "Congratulations",
  personal_check_in: "Personal check-in",
  other: "Other appreciation",
};

export const GestureStatus = z.enum(["planned", "done", "cancelled"]);
/** "received" lets NIKKI log a gift someone gave them, so a thank-you can be tracked. */
export const GestureDirection = z.enum(["given", "received"]);

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const money = z.number().int().nonnegative(); // cents
const currency = z.string().length(3).toUpperCase();

/** A recipient is one contact or one office. A gesture can have many. */
export const Recipient = z
  .object({
    personId: z.string().uuid().optional(),
    organizationId: z.string().uuid().optional(),
  })
  .refine((r) => Boolean(r.personId) !== Boolean(r.organizationId), {
    message: "Each recipient is exactly one of personId or organizationId",
  });
export type Recipient = z.infer<typeof Recipient>;

/** Gesture fields without defaults, so partial updates never reset anything. */
const GestureFields = z.object({
  kind: z.enum(GESTURE_KINDS),
  status: GestureStatus,
  direction: GestureDirection,
  title: z.string().trim().min(1).max(200),
  recipients: z.array(Recipient).max(50),
  occurredOn: isoDate.optional(),
  plannedFor: isoDate.optional(),
  description: z.string().max(4000).optional(),
  costCents: money.optional(),
  currency: currency,
  notes: z.string().max(8000).optional(),
  recipientResponse: z.string().max(4000).optional(),
  occasionLabel: z.string().max(200).optional(),
  occasionId: z.string().uuid().optional(),
  /** A visit or delivery interaction this gesture happened during. */
  interactionId: z.string().uuid().optional(),
  planId: z.string().uuid().optional(),
  giftIdeaId: z.string().uuid().optional(),
  /** Set true to save even if a "block" policy says no. Recorded on the gesture. */
  overridePolicy: z.boolean(),
});

export const GestureInput = GestureFields.extend({
  status: GestureStatus.default("done"),
  direction: GestureDirection.default("given"),
  recipients: z.array(Recipient).max(50).default([]),
  currency: currency.default("USD"),
  overridePolicy: z.boolean().default(false),
});
export type GestureInput = z.infer<typeof GestureInput>;
export const GesturePatch = GestureFields.partial().extend({
  thankYouSentAt: z.string().datetime().nullable().optional(),
});
export type GesturePatch = z.infer<typeof GesturePatch>;

export interface GesturePhoto {
  id: string;
  storageKey: string;
  contentType: string;
  caption: string | null;
  url: string | null;
}

export interface Gesture {
  id: string;
  kind: GestureKind;
  status: z.infer<typeof GestureStatus>;
  direction: z.infer<typeof GestureDirection>;
  title: string;
  recipients: Recipient[];
  occurredOn: string | null;
  plannedFor: string | null;
  description: string | null;
  costCents: number | null;
  currency: string;
  notes: string | null;
  recipientResponse: string | null;
  occasionLabel: string | null;
  occasionId: string | null;
  interactionId: string | null;
  planId: string | null;
  giftIdeaId: string | null;
  itemTags: string[];
  thankYouSentAt: string | null;
  policyNotes: PolicyFinding[];
  photos: GesturePhoto[];
  createdAt: string;
  updatedAt: string;
}

export const GiftIdeaStatus = z.enum(["idea", "planned", "given", "archived"]);
export const GiftIdeaInput = z
  .object({
    personId: z.string().uuid().optional(),
    organizationId: z.string().uuid().optional(),
    title: z.string().trim().min(1).max(200),
    description: z.string().max(4000).optional(),
    url: z.string().url().max(2000).optional(),
    estCostCents: money.optional(),
    currency: currency.default("USD"),
    occasionLabel: z.string().max(200).optional(),
    notes: z.string().max(8000).optional(),
    status: GiftIdeaStatus.default("idea"),
    source: z.enum(["manual", "ai_suggestion", "voice_note"]).default("manual"),
  })
  .refine((g) => !(g.personId && g.organizationId), {
    message: "A gift idea is for one contact or one office (or neither, as a general idea)",
  });
export type GiftIdeaInput = z.infer<typeof GiftIdeaInput>;

export interface GiftIdea {
  id: string;
  personId: string | null;
  organizationId: string | null;
  title: string;
  description: string | null;
  url: string | null;
  estCostCents: number | null;
  currency: string;
  occasionLabel: string | null;
  notes: string | null;
  status: z.infer<typeof GiftIdeaStatus>;
  source: "manual" | "ai_suggestion" | "voice_note";
  givenGestureId: string | null;
  itemTags: string[];
  createdAt: string;
  updatedAt: string;
}

export const BudgetInput = z
  .object({
    name: z.string().trim().min(1).max(120),
    scope: z.enum(["overall", "person", "organization", "kind"]),
    personId: z.string().uuid().optional(),
    organizationId: z.string().uuid().optional(),
    kind: z.enum(GESTURE_KINDS).optional(),
    period: z.enum(["month", "quarter", "year", "custom"]),
    startsOn: isoDate.optional(),
    endsOn: isoDate.optional(),
    amountCents: money,
    currency: currency.default("USD"),
    active: z.boolean().default(true),
  })
  .refine((b) => b.scope !== "person" || b.personId, { message: "personId required", path: ["personId"] })
  .refine((b) => b.scope !== "organization" || b.organizationId, { message: "organizationId required", path: ["organizationId"] })
  .refine((b) => b.scope !== "kind" || b.kind, { message: "kind required", path: ["kind"] })
  .refine((b) => b.period !== "custom" || (b.startsOn && b.endsOn), {
    message: "Custom budgets need startsOn and endsOn",
  });
export type BudgetInput = z.infer<typeof BudgetInput>;
export type Budget = BudgetInput & { id: string };

export interface BudgetStatus {
  budget: Budget;
  window: { from: string; to: string };
  spentCents: number;
  plannedCents: number;
  remainingCents: number;
  overBudget: boolean;
}

/**
 * Gift policy: e.g. an office that caps gifts at $25 or bans gift cards.
 * enforcement "warn" shows a note; "block" refuses to save unless overridePolicy is set.
 */
export const PolicyInput = z
  .object({
    name: z.string().trim().min(1).max(120),
    appliesTo: z.enum(["all", "organization", "person"]),
    organizationId: z.string().uuid().optional(),
    personId: z.string().uuid().optional(),
    maxPerGestureCents: money.optional(),
    maxPerRecipientPerYearCents: money.optional(),
    disallowedKinds: z.array(z.enum(GESTURE_KINDS)).default([]),
    disallowedKeywords: z.array(z.string().trim().min(1).max(60)).default([]),
    enforcement: z.enum(["warn", "block"]).default("warn"),
    notes: z.string().max(4000).optional(),
    active: z.boolean().default(true),
  })
  .refine((p) => p.appliesTo !== "organization" || p.organizationId, { message: "organizationId required", path: ["organizationId"] })
  .refine((p) => p.appliesTo !== "person" || p.personId, { message: "personId required", path: ["personId"] });
export type PolicyInput = z.infer<typeof PolicyInput>;
export type Policy = PolicyInput & { id: string };

export interface PolicyFinding {
  policyId: string;
  policyName: string;
  severity: "warn" | "block";
  rule: "max_per_gesture" | "max_per_recipient_per_year" | "disallowed_kind" | "disallowed_keyword";
  message: string;
  overridden?: boolean;
}

export interface RepeatMatch {
  gestureId: string;
  title: string;
  kind: GestureKind;
  date: string | null;
  similarity: number;
  reason: string;
}

export const PlanItemInput = z.object({
  kind: z.enum(GESTURE_KINDS),
  title: z.string().trim().min(1).max(200),
  recipients: z.array(Recipient).min(1).max(50),
  plannedFor: isoDate.optional(),
  costCents: money.optional(),
  description: z.string().max(4000).optional(),
  occasionLabel: z.string().max(200).optional(),
  giftIdeaId: z.string().uuid().optional(),
});
export type PlanItemInput = z.infer<typeof PlanItemInput>;

/** Plan appreciation for many contacts/offices at once. Each item becomes a planned gesture. */
export const PlanInput = z.object({
  title: z.string().trim().min(1).max(200),
  plannedFor: isoDate.optional(),
  budgetCents: money.optional(),
  currency: currency.default("USD"),
  notes: z.string().max(8000).optional(),
  items: z.array(PlanItemInput).max(200).default([]),
});
export type PlanInput = z.infer<typeof PlanInput>;

export interface Plan {
  id: string;
  title: string;
  plannedFor: string | null;
  budgetCents: number | null;
  currency: string;
  notes: string | null;
  status: "draft" | "active" | "completed" | "cancelled";
  items: Gesture[];
  totals: { plannedCents: number; doneCents: number; itemCount: number; doneCount: number };
}

export const SuggestionRequest = z
  .object({
    personId: z.string().uuid().optional(),
    organizationId: z.string().uuid().optional(),
    budgetCents: money.optional(),
    occasionLabel: z.string().max(200).optional(),
    count: z.number().int().min(1).max(8).default(4),
  })
  .refine((r) => Boolean(r.personId) !== Boolean(r.organizationId), {
    message: "Ask for suggestions for one contact or one office",
  });
export type SuggestionRequest = z.infer<typeof SuggestionRequest>;

export interface GestureSuggestion {
  kind: GestureKind;
  title: string;
  why: string;
  estCostCents: number | null;
  /** Ids of the stored records the suggestion is based on (preferences, occasions, past gestures, ideas). */
  basedOn: { type: "preference" | "occasion" | "gesture" | "gift_idea" | "policy" | "budget"; id: string; label: string }[];
  repeatWarning: RepeatMatch | null;
  policyNotes: PolicyFinding[];
  withinBudget: boolean | null;
}

export interface SuggestionResponse {
  /** "ai" when Claude produced them; "rules" when AI isn't configured and we fell back to stored ideas. */
  source: "ai" | "rules";
  aiAvailable: boolean;
  suggestions: GestureSuggestion[];
  budgetCents: number | null;
  notes: string[];
}

export interface ExpenseReport {
  from: string;
  to: string;
  currency: string;
  totalCents: number;
  gestureCount: number;
  byMonth: { month: string; totalCents: number; count: number }[];
  byKind: { kind: GestureKind; totalCents: number; count: number }[];
  byRecipient: { personId: string | null; organizationId: string | null; name: string; totalCents: number; count: number }[];
  budgets: BudgetStatus[];
  /** Gestures in multiple currencies are reported separately; this lists any skipped. */
  otherCurrencies: { currency: string; totalCents: number; count: number }[];
}
