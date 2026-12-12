import { describe, expect, it } from "vitest";
import { InMemoryReader, seedData, SEED_TODAY } from "../../src/server/ai/memory-store";
import { buildReview } from "../../src/server/ai/voice/review";
import { applyReview, ApplyError, type RelationshipWriter } from "../../src/server/ai/voice/apply";
import { extractFromTranscript } from "../../src/server/ai/voice/extract";
import { OAKWOOD_EXTRACTION, OAKWOOD_TRANSCRIPT } from "./oakwood.fixture";
import { FakeLlm } from "./fake-llm";

const reader = () => new InMemoryReader(seedData());
const byId = (r: Awaited<ReturnType<typeof buildReview>>, id: string) => r.items.find((i) => i.id === id)!;

function recordingWriter() {
  const calls: { method: string; args: unknown[] }[] = [];
  let n = 0;
  const rec = (method: string) => async (...args: unknown[]) => {
    calls.push({ method, args });
    return `${method}_${++n}`;
  };
  const writer = new Proxy({} as RelationshipWriter, { get: (_t, prop: string) => rec(prop) });
  return { writer, calls };
}

describe("extraction prompt", () => {
  it("sends the candidate list and transcript, with the transcript marked as data", async () => {
    const llm = new FakeLlm({ extraction: OAKWOOD_EXTRACTION });
    await extractFromTranscript(llm, reader(), OAKWOOD_TRANSCRIPT, { todayIso: SEED_TODAY, timeZone: "America/Chicago" });
    const prompt = llm.calls[0].prompt;
    expect(llm.calls[0].task).toBe("extraction");
    expect(prompt).toContain("p_sarah_kim: Sarah Kim — Office Manager at Oakwood Insurance");
    expect(prompt).toContain("p_sarah_bell: Sarah Bell — Hygienist at Brightwater Dental");
    expect(prompt).toContain(OAKWOOD_TRANSCRIPT);
    expect(prompt).toContain("Today is 2026-12-12");
  });
});

describe("review checks", () => {
  it("flags an item that isn't in the note and leaves it unchecked", async () => {
    const r = await buildReview(OAKWOOD_EXTRACTION, OAKWOOD_TRANSCRIPT, reader(), { todayIso: SEED_TODAY });
    const orchids = byId(r, "i11");
    expect(orchids.status).toBe("unsupported");
    expect(orchids.defaultSelected).toBe(false);
    expect(orchids.evidenceVerified).toBe(false);
  });

  it("flags the coffee order as a conflict with the saved one instead of overwriting", async () => {
    const r = await buildReview(OAKWOOD_EXTRACTION, OAKWOOD_TRANSCRIPT, reader(), { todayIso: SEED_TODAY });
    const coffee = byId(r, "i3");
    expect(coffee.status).toBe("conflict");
    expect(coffee.existing[0].text).toBe("Hot vanilla latte");
    expect(coffee.needsDecision).toMatch(/Add this as another favorite, or replace it/);
  });

  it("treats a new birthday as new, and a matching one as already saved", async () => {
    const r = await buildReview(OAKWOOD_EXTRACTION, OAKWOOD_TRANSCRIPT, reader(), { todayIso: SEED_TODAY });
    expect(byId(r, "i2").status).toBe("new");

    const data = seedData();
    data.importantDates.push({ id: "d_sk", subject: { type: "person", id: "p_sarah_kim" }, kind: "birthday", month: 1, day: 15, recurring: true });
    const r2 = await buildReview(OAKWOOD_EXTRACTION, OAKWOOD_TRANSCRIPT, new InMemoryReader(data), { todayIso: SEED_TODAY });
    expect(byId(r2, "i2").status).toBe("duplicate");
    expect(byId(r2, "i2").defaultSelected).toBe(false);
  });

  it("flags a different saved birthday as a conflict", async () => {
    const data = seedData();
    data.importantDates.push({ id: "d_sk", subject: { type: "person", id: "p_sarah_kim" }, kind: "birthday", month: 1, day: 5, recurring: true });
    const r = await buildReview(OAKWOOD_EXTRACTION, OAKWOOD_TRANSCRIPT, new InMemoryReader(data), { todayIso: SEED_TODAY });
    expect(byId(r, "i2").status).toBe("conflict");
    expect(byId(r, "i2").needsDecision).toContain("January 5");
  });

  it("computes 'in two weeks' from the visit date and marks 'next weekend' as approximate", async () => {
    const r = await buildReview(OAKWOOD_EXTRACTION, OAKWOOD_TRANSCRIPT, reader(), { todayIso: SEED_TODAY });
    expect(byId(r, "i8").proposal.dateIso).toBe("2026-12-26");
    expect(byId(r, "i4").notes.join(" ")).toMatch(/Approximate: you said "next weekend"/);
  });

  it("labels gesture ideas as suggestions, opt-in, with the office's allergies noted", async () => {
    const r = await buildReview(OAKWOOD_EXTRACTION, OAKWOOD_TRANSCRIPT, reader(), { todayIso: SEED_TODAY });
    const idea = byId(r, "i9");
    expect(idea.basis).toBe("suggestion");
    expect(idea.defaultSelected).toBe(false);
    expect(byId(r, "i3").basis).toBe("fact");
    const muffins = byId(r, "i7");
    expect(muffins.section).toBe("Favorite Things");
  });

  it("asks which Sarah when the match is unclear, and recomputes after a choice", async () => {
    const ambiguous = structuredClone(OAKWOOD_EXTRACTION);
    ambiguous.entities[1] = { ...ambiguous.entities[1], match_confidence: "low", alternative_ids: ["p_sarah_bell"] };
    const r = await buildReview(ambiguous, OAKWOOD_TRANSCRIPT, reader(), { todayIso: SEED_TODAY });
    const sarah = r.entities.find((e) => e.ref === "e2")!;
    expect(sarah.status).toBe("ambiguous");
    expect(sarah.options.map((o) => o.name)).toEqual(["Sarah Kim", "Sarah Bell"]);
    expect(byId(r, "i3").needsDecision).toMatch(/Confirm which Sarah/);

    const r2 = await buildReview(ambiguous, OAKWOOD_TRANSCRIPT, reader(), { todayIso: SEED_TODAY, entityChoices: { e2: "p_sarah_bell" } });
    expect(r2.entities.find((e) => e.ref === "e2")!.displayName).toBe("Sarah Bell");
    expect(byId(r2, "i3").status).toBe("new"); // Sarah Bell has no coffee saved
  });

  it("ignores ids the model made up", async () => {
    const bad = structuredClone(OAKWOOD_EXTRACTION);
    bad.entities[1].matched_id = "p_does_not_exist";
    const r = await buildReview(bad, OAKWOOD_TRANSCRIPT, reader(), { todayIso: SEED_TODAY });
    expect(r.entities.find((e) => e.ref === "e2")!.status).toBe("new");
  });

  it("warns when a new favorite clashes with something they avoid", async () => {
    const x = structuredClone(OAKWOOD_EXTRACTION);
    x.entities.push({ ref: "e3", kind: "person", spoken_name: "Lena", matched_id: "p_lena_ortiz", match_confidence: "high", alternative_ids: [], evidence: "Sarah" });
    x.items.push({ ...x.items[2], id: "i12", subject_ref: "e3", value: "Tree nut muffins", category: "snacks_desserts", evidence: "muffins" });
    const r = await buildReview(x, OAKWOOD_TRANSCRIPT, reader(), { todayIso: SEED_TODAY });
    expect(byId(r, "i12").status).toBe("conflict");
    expect(byId(r, "i12").needsDecision).toMatch(/avoid "Tree nuts"/);
  });
});

describe("saving", () => {
  it("refuses to save a conflict without a decision, and writes nothing", async () => {
    const r = await buildReview(OAKWOOD_EXTRACTION, OAKWOOD_TRANSCRIPT, reader(), { todayIso: SEED_TODAY });
    const { writer, calls } = recordingWriter();
    await expect(applyReview("vn1", r, { items: { i3: { accept: true } } }, writer)).rejects.toBeInstanceOf(ApplyError);
    expect(calls).toHaveLength(0);
  });

  it("adds alongside by default and replaces only when asked", async () => {
    const r = await buildReview(OAKWOOD_EXTRACTION, OAKWOOD_TRANSCRIPT, reader(), { todayIso: SEED_TODAY });
    const a = recordingWriter();
    await applyReview("vn1", r, { items: { i3: { accept: true, resolution: "add" } } }, a.writer);
    expect(a.calls.map((c) => c.method)).toContain("addPreference");
    expect(a.calls.map((c) => c.method)).not.toContain("replacePreference");

    const b = recordingWriter();
    await applyReview("vn1", r, { items: { i3: { accept: true, resolution: "replace" } } }, b.writer);
    expect(b.calls.find((c) => c.method === "replacePreference")!.args[0]).toBe("pref_1");
  });

  it("saves the full note with source tags and the visit linked", async () => {
    const r = await buildReview(OAKWOOD_EXTRACTION, OAKWOOD_TRANSCRIPT, reader(), { todayIso: SEED_TODAY });
    const items = Object.fromEntries(r.items.filter((i) => i.defaultSelected).map((i) => [i.id, { accept: true, resolution: i.status === "conflict" ? ("add" as const) : undefined }]));
    const { writer, calls } = recordingWriter();
    const res = await applyReview("vn1", r, { items }, writer);
    const methods = calls.map((c) => c.method);
    expect(methods[0]).toBe("createInteraction");
    expect(methods).toEqual(expect.arrayContaining(["upsertImportantDate", "addPreference", "recordAppreciation", "upsertSourcedReminder", "linkVoiceNote"]));
    expect(methods).not.toContain("addGestureIdea"); // ideas are opt-in
    const reminder = calls.find((c) => c.method === "upsertSourcedReminder")!;
    expect(reminder.args[0]).toMatchObject({ kind: "follow_up", dueOn: "2026-12-26", contactId: "p_sarah_kim" });
    expect(reminder.args[1]).toEqual({ source: "voice", voiceNoteId: "vn1", sourceId: "vn1:i8" });
    const visit = calls.find((c) => c.method === "createInteraction")!.args[0] as { body: string; personIds: string[] };
    expect(visit.body).toContain("dance recital");
    expect(visit.personIds).toEqual(["p_sarah_kim"]);
    expect(res.skipped.find((s) => s.itemId === "i11")?.reason).toBe("Not selected");
  });

  it("creates a new contact only when an item about them is accepted", async () => {
    const x = structuredClone(OAKWOOD_EXTRACTION);
    x.entities.push({ ref: "e3", kind: "person", spoken_name: "Maya Chen", matched_id: null, match_confidence: "low", alternative_ids: [], evidence: "Sarah" });
    const r = await buildReview(x, OAKWOOD_TRANSCRIPT, reader(), { todayIso: SEED_TODAY });
    const { writer, calls } = recordingWriter();
    await applyReview("vn1", r, { items: { i2: { accept: true } } }, writer);
    expect(calls.map((c) => c.method)).not.toContain("createPerson");
  });
});

describe("features not connected yet", () => {
  it("keeps follow-ups, treats and ideas in the visit notes instead of dropping them", async () => {
    const r = await buildReview(OAKWOOD_EXTRACTION, OAKWOOD_TRANSCRIPT, reader(), { todayIso: SEED_TODAY });
    const calls: { method: string; args: unknown[] }[] = [];
    const rec = (method: string) => async (...args: unknown[]) => { calls.push({ method, args }); return method; };
    const writer: RelationshipWriter = {
      createPerson: rec("createPerson"), createOrganization: rec("createOrganization"), addPreference: rec("addPreference"),
      replacePreference: async () => {}, upsertImportantDate: rec("upsertImportantDate"), createInteraction: rec("createInteraction"),
      linkVoiceNote: async () => {},
    };
    const res = await applyReview("vn1", r, { items: { i1: { accept: true }, i6: { accept: true }, i8: { accept: true }, i9: { accept: true } } }, writer);
    const body = (calls.find((c) => c.method === "createInteraction")!.args[0] as { body: string }).body;
    expect(body).toContain("Follow-up: Stop by to see Sarah again (by 2026-12-26)");
    expect(body).toContain("Brought: Brought muffins; the office really enjoyed them.");
    expect(body).toContain("Idea: Bring an iced caramel coffee on your next visit.");
    expect(res.saved.filter((s) => s.kind === "note")).toHaveLength(3);
  });
});
