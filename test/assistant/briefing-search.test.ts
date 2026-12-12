import { describe, expect, it } from "vitest";
import { InMemoryReader, seedData, SEED_TODAY } from "../../src/server/ai/memory-store";
import { generateBriefing } from "../../src/server/ai/briefing";
import { buildFactsPacket } from "../../src/server/ai/facts";
import { runPlan, search, type QueryPlan } from "../../src/server/ai/search";
import { resolveRange } from "../../src/server/ai/dates";
import { FakeLlm } from "./fake-llm";

const reader = () => new InMemoryReader(seedData());
const oakwood = { type: "organization" as const, id: "org_oakwood" };

describe("facts packet", () => {
  it("covers team, last visit, favorites, dates, gifts and promises for an office", async () => {
    const p = await buildFactsPacket(reader(), oakwood, { todayIso: SEED_TODAY });
    const kinds = new Set(p.facts.map((f) => f.kind));
    for (const k of ["team_member", "last_visit", "discussed", "favorite_drink", "keep_in_mind", "upcoming_date", "past_gift", "gift_idea", "overdue_follow_up"]) expect(kinds).toContain(k);
    expect(p.facts.find((f) => f.kind === "last_visit")!.text).toContain("22 days ago");
    expect(p.facts.find((f) => f.kind === "upcoming_date")!.text).toBe("Tom Reyes: birthday on December 18 (in 6 days)");
    expect(p.facts.find((f) => f.kind === "keep_in_mind")!.text).toBe("Lena Ortiz: avoids Tree nuts");
    expect(p.facts.every((f) => f.sourceId)).toBe(true);
  });
});

describe("briefing", () => {
  it("keeps only suggestions that cite real facts", async () => {
    const llm = new FakeLlm({
      briefing: {
        conversation_starters: [
          { text: "Ask Tom how his son's travel soccer season is going.", fact_ids: ["f6"] },
          { text: "Ask about their new office dog.", fact_ids: [] },
          { text: "Ask about the ski trip.", fact_ids: ["f99"] },
        ],
        gestures: [{ text: "Bring a nut-free treat for Tom's birthday.", fact_ids: ["f10", "f11"] }],
      },
    });
    const b = await generateBriefing(reader(), oakwood, { todayIso: SEED_TODAY, llm });
    expect(b.suggestions.status).toBe("ok");
    expect(b.suggestions.conversationStarters).toHaveLength(1);
    expect(b.suggestions.conversationStarters[0].basedOn[0]).toBeTruthy();
    expect(b.suggestions.gestures).toHaveLength(1);
    expect(b.sections.map((s) => s.title)).toEqual(expect.arrayContaining(["Who works there", "Last visit", "Favorite drinks and snacks", "Upcoming birthdays and occasions", "Previous gifts and treats", "Promises and follow-ups"]));
    // Only facts go to the model: the prompt holds the packet, nothing else from the database.
    expect(llm.calls[0].prompt).toContain("[f1] (team_member) Sarah Kim, Office Manager");
  });

  it("still returns facts, with simple ideas, when the AI is unavailable", async () => {
    const llm = { generateJson: async () => { throw new Error("down"); }, generateText: async () => "" };
    const b = await generateBriefing(reader(), oakwood, { todayIso: SEED_TODAY, llm });
    expect(b.model).toBe("rules");
    expect(b.sections.find((s) => s.key === "who")!.facts).toHaveLength(3);
  });
});

const plan = (p: Partial<QueryPlan>): QueryPlan => ({ intent: "unsupported", terms: [], category: null, sentiment: null, entity: "any", days: null, range: null, date_kind: null, subject_name: null, latest_only: false, ...p });

describe("search", () => {
  it("Who likes caramel coffee?", async () => {
    const llm = new FakeLlm({ search: plan({ intent: "preference_lookup", terms: ["caramel"], category: "coffee_drinks" }) });
    const a = await search(llm, reader(), "Who likes caramel coffee?", SEED_TODAY);
    expect(a.results.map((r) => r.title)).toEqual(["Priya Raman"]);
    expect(a.results[0].detail).toContain("Iced caramel macchiato");
    expect(a.results[0].sources[0]).toEqual({ table: "preferences", id: "pref_3" });
  });

  it("Which offices haven't I visited in the last 30 days?", async () => {
    const a = await runPlan(reader(), "q", plan({ intent: "not_visited_since", entity: "organization", days: 30 }), SEED_TODAY);
    expect(a.results.map((r) => r.title)).toEqual(["Juniper Lane Studio", "Harbor & Pine Realty"]);
  });

  it("Who has a birthday next week?", async () => {
    expect(resolveRange("next_week", SEED_TODAY)).toEqual({ start: "2026-12-14", end: "2026-12-20" });
    const a = await runPlan(reader(), "q", plan({ intent: "upcoming_dates", range: "next_week", date_kind: "birthday" }), SEED_TODAY);
    expect(a.results.map((r) => r.title)).toEqual(["Tom Reyes"]);
  });

  it("What did I bring to Oakwood Insurance last time?", async () => {
    const a = await runPlan(reader(), "q", plan({ intent: "gifts_to_subject", subject_name: "Oakwood", latest_only: true }), SEED_TODAY);
    expect(a.results).toHaveLength(1);
    expect(a.results[0].title).toBe("Box of cinnamon rolls");
  });

  it("Which contacts am I overdue to follow up with?", async () => {
    const a = await runPlan(reader(), "q", plan({ intent: "overdue_follow_ups" }), SEED_TODAY);
    expect(a.results.map((r) => r.title)).toEqual(["Marcus Lee", "Tom Reyes"]); // most overdue first
  });

  it("says so when nothing matches or the name is unknown", async () => {
    const none = await runPlan(reader(), "q", plan({ intent: "preference_lookup", terms: ["matcha"] }), SEED_TODAY);
    expect(none.results).toHaveLength(0);
    expect(none.emptyMessage).toContain("No one in your notes likes matcha");
    const unknown = await runPlan(reader(), "q", plan({ intent: "gifts_to_subject", subject_name: "Acme Widgets" }), SEED_TODAY);
    expect(unknown.emptyMessage).toContain("couldn't find");
  });
});
