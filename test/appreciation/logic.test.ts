import { describe, expect, it } from "vitest";
import type { Gesture, Policy } from "@/lib/appreciation/types";
import { budgetStatus, budgetWindow, checkPolicies, expenseCsv, expenseReport, findRepeats, itemTags, splitCents } from "@/server/appreciation/logic";

const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";
const O1 = "33333333-3333-4333-8333-333333333333";

function g(over: Partial<Gesture>): Gesture {
  return {
    id: crypto.randomUUID(), kind: "birthday_gift", status: "done", direction: "given", title: "Gift", recipients: [{ personId: P1 }],
    occurredOn: "2026-03-01", plannedFor: null, description: null, costCents: 2500, currency: "USD", notes: null, recipientResponse: null,
    occasionLabel: null, occasionId: null, interactionId: null, planId: null, giftIdeaId: null, itemTags: [], thankYouSentAt: null,
    policyNotes: [], photos: [], createdAt: "2026-03-01T00:00:00Z", updatedAt: "2026-03-01T00:00:00Z", ...over,
  };
}

describe("itemTags", () => {
  it("normalizes, drops filler words and singularizes", () => {
    expect(itemTags("A dozen assorted Cupcakes from Sweet Pea Bakery")).toEqual(["bakery", "cupcake", "pea", "sweet"]);
    expect(itemTags("Lavender candles", "soy candle")).toEqual(["candle", "lavender", "soy"]);
  });
});

describe("findRepeats", () => {
  const history = [
    g({ id: "a", title: "Lavender soy candle", itemTags: itemTags("Lavender soy candle"), occurredOn: "2025-12-15", occasionLabel: "Holidays 2025", kind: "holiday_gift" }),
    g({ id: "b", title: "Coffee for the front desk", kind: "coffee_delivery", recipients: [{ organizationId: O1 }], occurredOn: "2026-02-01" }),
    g({ id: "c", title: "Lavender soy candle", recipients: [{ personId: P2 }] }),
  ];
  it("flags a similar gift to the same person", () => {
    const m = findRepeats({ kind: "birthday_gift", title: "Soy candle, lavender scent", recipients: [{ personId: P1 }] }, history);
    expect(m.map((x) => x.gestureId)).toEqual(["a"]);
  });
  it("ignores other recipients", () => {
    expect(findRepeats({ kind: "birthday_gift", title: "Lavender soy candle", recipients: [{ personId: "44444444-4444-4444-8444-444444444444" }] }, history)).toEqual([]);
  });
  it("flags same kind for the same occasion across years", () => {
    const m = findRepeats({ kind: "holiday_gift", title: "Wool scarf", occasionLabel: "Holidays 2026", recipients: [{ personId: P1 }] }, history);
    expect(m[0]?.reason).toMatch(/same occasion/);
  });
  it("doesn't flag routine check-ins", () => {
    const h = [g({ id: "d", kind: "personal_check_in", title: "Called to check in after surgery", itemTags: itemTags("Called to check in after surgery") })];
    expect(findRepeats({ kind: "personal_check_in", title: "Called to check in on recovery", recipients: [{ personId: P1 }] }, h)).toEqual([]);
  });
  it("matches office recipients too", () => {
    expect(findRepeats({ kind: "coffee_delivery", title: "Coffee for the front desk", recipients: [{ organizationId: O1 }] }, history)).toHaveLength(1);
  });
});

describe("checkPolicies", () => {
  const office: Policy = { id: "p1", name: "Brightwater gift policy", appliesTo: "organization", organizationId: O1, maxPerGestureCents: 5000, maxPerRecipientPerYearCents: 10000, disallowedKinds: ["flowers"], disallowedKeywords: ["gift card"], enforcement: "block", active: true };
  const all: Policy = { id: "p2", name: "My limit", appliesTo: "all", maxPerGestureCents: 3000, disallowedKinds: [], disallowedKeywords: [], enforcement: "warn", active: true };
  it("checks per-gesture, yearly, kind and keyword rules", () => {
    const f = checkPolicies({ kind: "flowers", title: "$75 Gift card and roses", costCents: 7500, recipients: [{ organizationId: O1 }] }, [office], { p1: 5000 });
    expect(f.map((x) => x.rule).sort()).toEqual(["disallowed_keyword", "disallowed_kind", "max_per_gesture", "max_per_recipient_per_year"]);
    expect(f.every((x) => x.severity === "block")).toBe(true);
  });
  it("splits cost across people for person/all policies", () => {
    expect(checkPolicies({ kind: "lunch_delivery", title: "Lunch", costCents: 6000, recipients: [{ personId: P1 }, { personId: P2 }] }, [all])).toEqual([]);
    expect(checkPolicies({ kind: "lunch_delivery", title: "Lunch", costCents: 6002, recipients: [{ personId: P1 }, { personId: P2 }] }, [all])).toHaveLength(1);
  });
  it("skips inactive and unrelated policies", () => {
    expect(checkPolicies({ kind: "flowers", title: "x", costCents: 99999, recipients: [{ personId: P1 }] }, [office, { ...all, active: false }])).toEqual([]);
  });
});

describe("budgets", () => {
  it("computes windows", () => {
    expect(budgetWindow({ period: "month" }, "2026-02-14")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(budgetWindow({ period: "quarter" }, "2026-11-03")).toEqual({ from: "2026-10-01", to: "2026-12-31" });
    expect(budgetWindow({ period: "year" }, "2026-11-03")).toEqual({ from: "2026-01-01", to: "2026-12-31" });
  });
  it("separates spent and planned and respects scope", () => {
    const s = budgetStatus(
      { id: "b", name: "Q1 office", scope: "organization", organizationId: O1, period: "quarter", amountCents: 10000, currency: "USD", active: true },
      [
        g({ recipients: [{ organizationId: O1 }], costCents: 3000, occurredOn: "2026-01-10" }),
        g({ recipients: [{ organizationId: O1 }], costCents: 2000, status: "planned", occurredOn: null, plannedFor: "2026-03-10" }),
        g({ recipients: [{ organizationId: O1 }], costCents: 9999, occurredOn: "2026-04-10" }),
        g({ recipients: [{ personId: P1 }], costCents: 9999, occurredOn: "2026-01-10" }),
        g({ recipients: [{ organizationId: O1 }], costCents: 9999, direction: "received", occurredOn: "2026-01-10" }),
      ],
      "2026-02-01",
    );
    expect(s).toMatchObject({ spentCents: 3000, plannedCents: 2000, remainingCents: 5000, overBudget: false });
  });
});

describe("expense report", () => {
  const gestures = [
    g({ costCents: 1001, recipients: [{ personId: P1 }, { personId: P2 }], kind: "lunch_delivery", occurredOn: "2026-01-05" }),
    g({ costCents: 2000, occurredOn: "2026-02-05" }),
    g({ costCents: 500, status: "planned", occurredOn: null, plannedFor: "2026-02-06" }),
    g({ costCents: 700, currency: "CAD", occurredOn: "2026-02-07" }),
  ];
  it("totals by month, kind and recipient without losing cents", () => {
    const r = expenseReport(gestures, { from: "2026-01-01", to: "2026-12-31", names: new Map([[P1, "Priya Raman"]]) });
    expect(r.totalCents).toBe(3001);
    expect(r.byMonth).toEqual([{ month: "2026-01", totalCents: 1001, count: 1 }, { month: "2026-02", totalCents: 2000, count: 1 }]);
    expect(r.byRecipient.reduce((s, x) => s + x.totalCents, 0)).toBe(3001);
    expect(r.byRecipient[0]).toMatchObject({ name: "Priya Raman", totalCents: 2501 });
    expect(r.otherCurrencies).toEqual([{ currency: "CAD", totalCents: 700, count: 1 }]);
  });
  it("splits cents evenly", () => expect(splitCents(1001, 3)).toEqual([334, 334, 333]));
  it("neutralizes formula injection in CSV", () => {
    const csv = expenseCsv([g({ title: "=HYPERLINK(\"x\")", notes: "+1 note" })], new Map(), "2026-01-01", "2026-12-31");
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csv).toContain(`"'+1 note"`);
  });
});
