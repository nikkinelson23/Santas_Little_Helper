import { describe, expect, it } from "vitest";
import { InMemoryReader, seedData, SEED_TODAY } from "../../src/server/ai/memory-store";
import { extractWithRules } from "../../src/server/ai/voice/rules-extract";
import { buildReview } from "../../src/server/ai/voice/review";
import { processVoiceNote, type VoiceNoteRecord, type VoiceNoteRepo } from "../../src/server/ai/voice/pipeline";
import { search } from "../../src/server/ai/search";
import { planQueryWithRules } from "../../src/server/ai/search-rules";
import { generateBriefing } from "../../src/server/ai/briefing";
import { resolveDatePhrase } from "../../src/server/ai/dates";
import { OAKWOOD_EXTRACTION, OAKWOOD_TRANSCRIPT } from "./oakwood.fixture";
import { FakeLlm } from "./fake-llm";

const reader = () => new InMemoryReader(seedData());

class MemoryRepo implements VoiceNoteRepo {
  rows = new Map<string, VoiceNoteRecord>();
  async create(input: { startedFrom: VoiceNoteRecord["startedFrom"]; transcript: string }) {
    const r: VoiceNoteRecord = { id: `vn${this.rows.size + 1}`, status: "extracting", transcript: input.transcript, extraction: null, review: null, result: null, error: null, startedFrom: input.startedFrom };
    this.rows.set(r.id, r);
    return r;
  }
  async get(id: string) { return this.rows.get(id) ?? null; }
  async update(id: string, patch: Partial<VoiceNoteRecord>) { const r = { ...this.rows.get(id)!, ...patch }; this.rows.set(id, r); return r; }
}

describe("free organizer (no AI key)", () => {
  it("organizes the Oakwood note into the same review as the AI would", async () => {
    const x = await extractWithRules(reader(), OAKWOOD_TRANSCRIPT, { todayIso: SEED_TODAY });
    expect(x.entities.map((e) => [e.spoken_name, e.matched_id, e.match_confidence])).toEqual([
      ["Oakwood Insurance", "org_oakwood", "high"],
      ["Sarah", "p_sarah_kim", "high"], // the Sarah who works at Oakwood, not Sarah Bell
    ]);
    const r = await buildReview(x, OAKWOOD_TRANSCRIPT, reader(), { todayIso: SEED_TODAY });
    const got = r.items.map((i) => [i.type, i.title, i.status]);
    expect(got).toEqual([
      ["visit", "Visit to Oakwood Insurance", "new"],
      ["important_date", "Sarah's birthday", "new"],
      ["preference", "Loves iced caramel coffee", "conflict"], // Sarah Kim already has a hot vanilla latte saved
      ["important_date", "Daughter's dance recital", "new"],
      ["conversation_note", "Her daughter has a dance recital next weekend", "new"],
      ["preference", "Office enjoys muffins", "new"],
      ["appreciation", "Brought muffins", "new"],
      ["follow_up", "Stop by again", "new"],
      ["gesture_idea", "Bring Sarah an iced caramel coffee", "new"],
      ["gesture_idea", "Ask how the dance recital went", "new"],
    ]);
    expect(r.items.every((i) => i.evidenceVerified)).toBe(true);
    expect(r.items.find((i) => i.type === "follow_up")!.proposal.dateIso).toBe("2026-12-26");
    expect(r.items.find((i) => i.title === "Sarah's birthday")!.proposal).toMatchObject({ month: 1, day: 15 });
  });

  it("asks which person when a first name is shared and no office narrows it", async () => {
    const t = "Ran into Sarah at the coffee shop. She loves orchids.";
    const x = await extractWithRules(reader(), t, { todayIso: SEED_TODAY });
    const r = await buildReview(x, t, reader(), { todayIso: SEED_TODAY });
    expect(r.entities[0].status).toBe("ambiguous");
    expect(r.items.find((i) => i.type === "preference")!.needsDecision).toMatch(/Confirm which Sarah/);
  });

  it("picks up allergies as things to avoid", async () => {
    const t = "Called Dana Okafor. She is allergic to shellfish.";
    const x = await extractWithRules(reader(), t, { todayIso: SEED_TODAY });
    expect(x.items[0]).toMatchObject({ type: "preference", category: "allergies", sentiment: "avoid", value: "Shellfish" });
  });

  it("resolves spoken dates", () => {
    expect(resolveDatePhrase("next weekend", SEED_TODAY)).toBe("2026-12-19"); // Saturday of next week
    expect(resolveDatePhrase("on Friday", SEED_TODAY)).toBe("2026-12-18");
    expect(resolveDatePhrase("next Tuesday", SEED_TODAY)).toBe("2026-12-15");
    expect(resolveDatePhrase("in a few days", SEED_TODAY)).toBe("2026-12-15");
  });
});

describe("pipeline", () => {
  it("uses the free organizer with no AI client", async () => {
    const repo = new MemoryRepo();
    const note = await processVoiceNote({ llm: null, reader: reader(), repo, todayIso: SEED_TODAY, timeZone: "America/Chicago" }, { transcript: OAKWOOD_TRANSCRIPT });
    expect(note.status).toBe("review_ready");
    expect(note.review!.organizedBy).toBe("rules");
  });

  it("uses Claude when available, and falls back to the free organizer if the call fails", async () => {
    const repo = new MemoryRepo();
    const ok = await processVoiceNote({ llm: new FakeLlm({ extraction: OAKWOOD_EXTRACTION }), reader: reader(), repo, todayIso: SEED_TODAY, timeZone: "UTC" }, { transcript: OAKWOOD_TRANSCRIPT });
    expect(ok.review!.organizedBy).toBe("ai");
    const failing = { generateJson: async () => { throw new Error("Daily AI limit reached"); }, generateText: async () => "" };
    const fb = await processVoiceNote({ llm: failing, reader: reader(), repo, todayIso: SEED_TODAY, timeZone: "UTC" }, { transcript: OAKWOOD_TRANSCRIPT });
    expect(fb.status).toBe("review_ready");
    expect(fb.review!.organizedBy).toBe("rules");
  });
});

describe("free search (no AI key)", () => {
  const ask = (q: string) => search(null, reader(), q, SEED_TODAY);
  it("answers the five example questions from stored records", async () => {
    expect((await ask("Who likes caramel coffee?")).results.map((r) => r.title)).toEqual(["Priya Raman"]);
    expect((await ask("Which offices haven't I visited in the last 30 days?")).results.map((r) => r.title)).toEqual(["Juniper Lane Studio", "Harbor & Pine Realty"]);
    expect((await ask("Who has a birthday next week?")).results.map((r) => r.title)).toEqual(["Tom Reyes"]);
    expect((await ask("What did I bring to Oakwood Insurance last time?")).results.map((r) => r.title)).toEqual(["Box of cinnamon rolls"]);
    expect((await ask("Which contacts am I overdue to follow up with?")).results.map((r) => r.title)).toEqual(["Marcus Lee", "Tom Reyes"]);
  });
  it("falls back to searching visit notes for other questions", async () => {
    expect(planQueryWithRules("soccer").intent).toBe("interactions_about");
    expect((await ask("soccer")).results[0].detail).toContain("travel soccer team");
  });
});

describe("free briefing (no AI key)", () => {
  it("gives facts plus simple ideas that cite them", async () => {
    const b = await generateBriefing(reader(), { type: "organization", id: "org_oakwood" }, { todayIso: SEED_TODAY });
    expect(b.model).toBe("rules");
    expect(b.suggestions.status).toBe("ok");
    const all = [...b.suggestions.conversationStarters, ...b.suggestions.gestures];
    expect(all.length).toBeGreaterThan(0);
    expect(all.every((x) => x.factIds.length > 0 && x.basedOn.length > 0)).toBe(true);
    expect(all.map((x) => x.text)).toContain("Bring Sarah a hot vanilla latte.");
  });
});
