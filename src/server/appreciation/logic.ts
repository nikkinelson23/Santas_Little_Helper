/**
 * Pure logic for appreciation tracking: repeat detection, gift policies, budgets and
 * expense reporting. No I/O here, so it is easy to test and reuse in the UI.
 */
import type {
  Budget,
  BudgetStatus,
  ExpenseReport,
  Gesture,
  GestureKind,
  Policy,
  PolicyFinding,
  Recipient,
  RepeatMatch,
} from "@/lib/appreciation/types";

// ---------------------------------------------------------------------------
// Item tags: a small, normalized keyword set used to spot repeated gifts.
// ---------------------------------------------------------------------------

const STOPWORDS = new Set(
  (
    "a an and the of for to from with in on at by my our your their her his its this that these those " +
    "some set box bag pack little big small large nice new fresh gift gifts delivered delivery brought " +
    "sent got gave give dropped off order ordered office team staff everyone them him she he they we i " +
    "dozen assorted bunch couple few one two three four five six"
  ).split(" "),
);

function singular(word: string): string {
  if (word.length > 4 && word.endsWith("ies")) return word.slice(0, -3) + "y";
  if (word.length > 3 && word.endsWith("es") && /(ch|sh|x|ss)es$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

export function itemTags(...texts: (string | null | undefined)[]): string[] {
  const out = new Set<string>();
  for (const text of texts) {
    if (!text) continue;
    for (const raw of text.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}\s-]/gu, " ").split(/[\s-]+/)) {
      if (raw.length < 3 || STOPWORDS.has(raw) || /^\d+$/.test(raw)) continue;
      out.add(singular(raw));
    }
  }
  return [...out].sort();
}

function jaccard(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const sb = new Set(b);
  const inter = a.filter((x) => sb.has(x)).length;
  return inter / (a.length + b.length - inter);
}

function sharesRecipient(a: Recipient[], b: Recipient[]): boolean {
  return a.some((ra) =>
    b.some((rb) => (ra.personId && ra.personId === rb.personId) || (ra.organizationId && ra.organizationId === rb.organizationId)),
  );
}

/** Kinds where repeating the exact same thing is normal and not worth flagging. */
const ROUTINE_KINDS = new Set<GestureKind>(["personal_check_in", "thank_you_card", "congratulations"]);

export interface RepeatCandidate {
  kind: GestureKind;
  title: string;
  description?: string | null;
  occasionLabel?: string | null;
  recipients: Recipient[];
}

/**
 * Finds past gestures for the same people/offices that look like the same gift.
 * Gentle by design: it informs ("you gave Priya a candle last December"), never blocks.
 */
export function findRepeats(
  candidate: RepeatCandidate,
  history: Gesture[],
  opts: { excludeId?: string; threshold?: number; limit?: number } = {},
): RepeatMatch[] {
  if (candidate.recipients.length === 0) return [];
  const threshold = opts.threshold ?? 0.5;
  const tags = itemTags(candidate.title, candidate.description);
  const title = candidate.title.trim().toLowerCase();
  const matches: RepeatMatch[] = [];

  for (const g of history) {
    if (g.id === opts.excludeId || g.status === "cancelled" || g.direction !== "given") continue;
    if (!sharesRecipient(candidate.recipients, g.recipients)) continue;

    const date = g.occurredOn ?? g.plannedFor;
    if (g.title.trim().toLowerCase() === title) {
      matches.push({ gestureId: g.id, title: g.title, kind: g.kind, date, similarity: 1, reason: "Same title as an earlier gesture" });
      continue;
    }
    const sim = jaccard(tags, g.itemTags.length ? g.itemTags : itemTags(g.title, g.description));
    if (sim >= threshold && !ROUTINE_KINDS.has(candidate.kind)) {
      matches.push({ gestureId: g.id, title: g.title, kind: g.kind, date, similarity: round2(sim), reason: "Very similar to an earlier gift" });
      continue;
    }
    // Same kind for the same occasion (e.g. flowers for her birthday two years running).
    if (
      g.kind === candidate.kind &&
      !ROUTINE_KINDS.has(candidate.kind) &&
      candidate.occasionLabel &&
      g.occasionLabel &&
      normalizeOccasion(candidate.occasionLabel) === normalizeOccasion(g.occasionLabel)
    ) {
      matches.push({ gestureId: g.id, title: g.title, kind: g.kind, date, similarity: round2(Math.max(sim, 0.5)), reason: `Same kind of gesture for the same occasion (${g.occasionLabel})` });
    }
  }
  return matches
    .sort((a, b) => b.similarity - a.similarity || (b.date ?? "").localeCompare(a.date ?? ""))
    .slice(0, opts.limit ?? 5);
}

function normalizeOccasion(s: string): string {
  return s.toLowerCase().replace(/\b(19|20)\d{2}\b/g, "").replace(/[^a-z]/g, "");
}

const round2 = (n: number) => Math.round(n * 100) / 100;

// ---------------------------------------------------------------------------
// Gift policies
// ---------------------------------------------------------------------------

export function policiesFor(recipients: Recipient[], policies: Policy[]): Policy[] {
  return policies.filter(
    (p) =>
      p.active &&
      (p.appliesTo === "all" ||
        (p.appliesTo === "organization" && recipients.some((r) => r.organizationId === p.organizationId)) ||
        (p.appliesTo === "person" && recipients.some((r) => r.personId === p.personId))),
  );
}

export interface PolicyCheckInput {
  kind: GestureKind;
  title: string;
  description?: string | null;
  costCents?: number | null;
  recipients: Recipient[];
}

/**
 * @param yearSpendByPolicy spend so far this calendar year (cents, excluding this gesture)
 *   for the recipients each policy covers, keyed by policy id.
 */
export function checkPolicies(
  input: PolicyCheckInput,
  policies: Policy[],
  yearSpendByPolicy: Record<string, number> = {},
): PolicyFinding[] {
  const findings: PolicyFinding[] = [];
  const text = `${input.title} ${input.description ?? ""}`.toLowerCase();
  for (const p of policiesFor(input.recipients, policies)) {
    const base = { policyId: p.id, policyName: p.name, severity: p.enforcement } as const;
    const perRecipient = perRecipientCost(input, p);
    if (p.maxPerGestureCents != null && perRecipient != null && perRecipient > p.maxPerGestureCents) {
      findings.push({ ...base, rule: "max_per_gesture", message: `${fmt(perRecipient)} is over the ${fmt(p.maxPerGestureCents)} limit in "${p.name}"` });
    }
    if (p.maxPerRecipientPerYearCents != null && perRecipient != null) {
      const total = (yearSpendByPolicy[p.id] ?? 0) + perRecipient;
      if (total > p.maxPerRecipientPerYearCents) {
        findings.push({ ...base, rule: "max_per_recipient_per_year", message: `This brings the year to ${fmt(total)}, over the ${fmt(p.maxPerRecipientPerYearCents)} yearly limit in "${p.name}"` });
      }
    }
    if (p.disallowedKinds.includes(input.kind)) {
      findings.push({ ...base, rule: "disallowed_kind", message: `"${p.name}" doesn't allow this kind of gesture` });
    }
    for (const kw of p.disallowedKeywords) {
      if (text.includes(kw.toLowerCase())) {
        findings.push({ ...base, rule: "disallowed_keyword", message: `"${p.name}" doesn't allow "${kw}"` });
      }
    }
  }
  return findings;
}

/**
 * Office-scoped policies apply to the whole gesture cost (a shared tray of treats);
 * contact and "all" policies divide the cost across recipients.
 */
function perRecipientCost(input: PolicyCheckInput, p: Policy): number | null {
  if (input.costCents == null) return null;
  if (p.appliesTo === "organization") return input.costCents;
  return Math.round(input.costCents / Math.max(1, input.recipients.length));
}

export const hasBlocking = (f: PolicyFinding[]) => f.some((x) => x.severity === "block" && !x.overridden);

export function fmt(cents: number, currency = "USD"): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(cents / 100);
}

// ---------------------------------------------------------------------------
// Budgets
// ---------------------------------------------------------------------------

export function budgetWindow(b: Pick<Budget, "period" | "startsOn" | "endsOn">, today: string): { from: string; to: string } {
  if (b.period === "custom") return { from: b.startsOn!, to: b.endsOn! };
  const [y, m] = today.split("-").map(Number) as [number, number];
  if (b.period === "month") return { from: iso(y, m, 1), to: iso(y, m, daysIn(y, m)) };
  if (b.period === "quarter") {
    const qs = Math.floor((m - 1) / 3) * 3 + 1;
    return { from: iso(y, qs, 1), to: iso(y, qs + 2, daysIn(y, qs + 2)) };
  }
  return { from: iso(y, 1, 1), to: iso(y, 12, 31) };
}

const iso = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** The date a gesture counts against: when it happened, or when it's planned for. */
export const gestureDate = (g: Pick<Gesture, "occurredOn" | "plannedFor" | "createdAt">) =>
  g.occurredOn ?? g.plannedFor ?? g.createdAt.slice(0, 10);

export function gestureMatchesBudget(g: Gesture, b: Budget): boolean {
  if (g.direction !== "given" || g.status === "cancelled" || g.currency !== b.currency) return false;
  switch (b.scope) {
    case "overall":
      return true;
    case "person":
      return g.recipients.some((r) => r.personId === b.personId);
    case "organization":
      return g.recipients.some((r) => r.organizationId === b.organizationId);
    case "kind":
      return g.kind === b.kind;
  }
}

export function budgetStatus(b: Budget, gestures: Gesture[], today: string): BudgetStatus {
  const window = budgetWindow(b, today);
  let spent = 0;
  let planned = 0;
  for (const g of gestures) {
    if (!gestureMatchesBudget(g, b)) continue;
    const d = gestureDate(g);
    if (d < window.from || d > window.to) continue;
    if (g.status === "done") spent += g.costCents ?? 0;
    else planned += g.costCents ?? 0;
  }
  const remaining = b.amountCents - spent - planned;
  return { budget: b, window, spentCents: spent, plannedCents: planned, remainingCents: remaining, overBudget: remaining < 0 };
}

// ---------------------------------------------------------------------------
// Expense report
// ---------------------------------------------------------------------------

export function expenseReport(
  gestures: Gesture[],
  opts: { from: string; to: string; currency?: string; names?: Map<string, string>; budgets?: BudgetStatus[] },
): ExpenseReport {
  const currency = opts.currency ?? "USD";
  const inRange = gestures.filter((g) => {
    const d = gestureDate(g);
    return g.direction === "given" && g.status === "done" && d >= opts.from && d <= opts.to;
  });

  const byMonth = new Map<string, { totalCents: number; count: number }>();
  const byKind = new Map<GestureKind, { totalCents: number; count: number }>();
  const byRecipient = new Map<string, { personId: string | null; organizationId: string | null; name: string; totalCents: number; count: number }>();
  const other = new Map<string, { totalCents: number; count: number }>();
  let total = 0;
  let count = 0;

  const bump = <K>(m: Map<K, { totalCents: number; count: number }>, k: K, cents: number) => {
    const cur = m.get(k) ?? { totalCents: 0, count: 0 };
    cur.totalCents += cents;
    cur.count += 1;
    m.set(k, cur);
  };

  for (const g of inRange) {
    const cents = g.costCents ?? 0;
    if (g.currency !== currency) {
      bump(other, g.currency, cents);
      continue;
    }
    total += cents;
    count += 1;
    bump(byMonth, gestureDate(g).slice(0, 7), cents);
    bump(byKind, g.kind, cents);
    // Split shared costs evenly so per-recipient totals add up to the overall total.
    const n = Math.max(1, g.recipients.length);
    const shares = splitCents(cents, n);
    if (g.recipients.length === 0) {
      const cur = byRecipient.get("none") ?? { personId: null, organizationId: null, name: "No recipient", totalCents: 0, count: 0 };
      cur.totalCents += cents;
      cur.count += 1;
      byRecipient.set("none", cur);
    }
    g.recipients.forEach((r, i) => {
      const key = r.personId ? `c:${r.personId}` : `o:${r.organizationId}`;
      const id = (r.personId ?? r.organizationId)!;
      const cur = byRecipient.get(key) ?? {
        personId: r.personId ?? null,
        organizationId: r.organizationId ?? null,
        name: opts.names?.get(id) ?? "Unknown",
        totalCents: 0,
        count: 0,
      };
      cur.totalCents += shares[i]!;
      cur.count += 1;
      byRecipient.set(key, cur);
    });
  }

  return {
    from: opts.from,
    to: opts.to,
    currency,
    totalCents: total,
    gestureCount: count,
    byMonth: [...byMonth].map(([month, v]) => ({ month, ...v })).sort((a, b) => a.month.localeCompare(b.month)),
    byKind: [...byKind].map(([kind, v]) => ({ kind, ...v })).sort((a, b) => b.totalCents - a.totalCents),
    byRecipient: [...byRecipient.values()].sort((a, b) => b.totalCents - a.totalCents),
    budgets: opts.budgets ?? [],
    otherCurrencies: [...other].map(([c, v]) => ({ currency: c, ...v })),
  };
}

export function splitCents(cents: number, n: number): number[] {
  const base = Math.floor(cents / n);
  const rem = cents - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < rem ? 1 : 0));
}

export function expenseCsv(gestures: Gesture[], names: Map<string, string>, from: string, to: string): string {
  const rows = [["date", "kind", "title", "recipients", "occasion", "cost", "currency", "notes"]];
  for (const g of gestures) {
    const d = gestureDate(g);
    if (g.direction !== "given" || g.status !== "done" || d < from || d > to) continue;
    rows.push([
      d,
      g.kind,
      g.title,
      g.recipients.map((r) => names.get((r.personId ?? r.organizationId)!) ?? "Unknown").join("; "),
      g.occasionLabel ?? "",
      g.costCents != null ? (g.costCents / 100).toFixed(2) : "",
      g.currency,
      g.notes ?? "",
    ]);
  }
  return rows.map((r) => r.map(csvCell).join(",")).join("\n") + "\n";
}

function csvCell(v: string): string {
  // Neutralize spreadsheet formula injection, then quote.
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\n\r]/.test(safe) || safe !== v ? `"${safe.replace(/"/g, '""')}"` : safe;
}
