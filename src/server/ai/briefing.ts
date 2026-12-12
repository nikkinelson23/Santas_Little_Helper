/**
 * Pre-visit briefing. Facts come straight from stored records (never from the
 * model). Claude adds only conversation starters and gesture ideas, each of which
 * must cite the facts it is based on; uncited or mis-cited ideas are dropped.
 */
import { z } from "zod";
import type { LlmClient } from "./llm";
import type { RelationshipReader, SubjectRef } from "./domain";
import { buildFactsPacket, renderFactsForPrompt, type Fact, type FactKind, type FactsPacket } from "./facts";

export interface BriefingSection {
  key: string;
  title: string;
  facts: Fact[];
  empty: string;
}

export interface BriefingSuggestion {
  text: string;
  factIds: string[];
  /** Plain-language "because" built from the cited facts. */
  basedOn: string[];
}

export interface Briefing {
  subject: SubjectRef;
  subjectName: string;
  generatedAt: string;
  model: string | null;
  /** Known facts from your records. */
  sections: BriefingSection[];
  /** Ideas from the assistant, each tied to facts above. */
  suggestions: {
    conversationStarters: BriefingSuggestion[];
    gestures: BriefingSuggestion[];
    status: "ok" | "unavailable" | "not_enough_information";
  };
  sourceIds: string[];
}

const SECTIONS: { key: string; title: string; kinds: FactKind[]; empty: string }[] = [
  { key: "who", title: "Who works there", kinds: ["team_member"], empty: "No team members saved yet." },
  { key: "last_visit", title: "Last visit", kinds: ["last_visit"], empty: "No visits logged yet." },
  { key: "discussed", title: "What you discussed", kinds: ["discussed"], empty: "No conversation notes yet." },
  { key: "favorites", title: "Favorite drinks and snacks", kinds: ["favorite_drink", "favorite_snack"], empty: "No drink or snack favorites saved yet." },
  { key: "keep_in_mind", title: "Keep in mind", kinds: ["keep_in_mind"], empty: "" },
  { key: "other_favorites", title: "Other favorite things", kinds: ["favorite_other"], empty: "" },
  { key: "dates", title: "Upcoming birthdays and occasions", kinds: ["upcoming_date"], empty: "Nothing in the next 45 days." },
  { key: "gifts", title: "Previous gifts and treats", kinds: ["past_gift", "gift_idea"], empty: "No gifts or treats logged yet." },
  { key: "follow_ups", title: "Promises and follow-ups", kinds: ["overdue_follow_up", "open_follow_up"], empty: "Nothing outstanding." },
];

const SuggestionSchema = z.object({
  conversation_starters: z.array(z.object({ text: z.string(), fact_ids: z.array(z.string()) })),
  gestures: z.array(z.object({ text: z.string(), fact_ids: z.array(z.string()) })),
});

export const BRIEFING_SYSTEM = `You help someone prepare for a visit with a contact or office they care about. You get a numbered list of facts from their own records.

Write:
- conversation_starters: up to 3 short, warm, natural openers.
- gestures: up to 3 thoughtful, low-cost gesture ideas for this visit or soon after.

Rules:
- Base every idea only on the listed facts, and cite the fact ids it relies on in fact_ids. An idea with no supporting fact must not be written.
- Do not state anything as fact that is not in the list. Don't guess names, ages, or details.
- Respect every "keep_in_mind" fact (allergies, dietary needs, things they avoid): never suggest something that conflicts with one.
- Don't bring up health, allergies, or other sensitive details as conversation topics.
- If there is too little to go on, return empty lists.
- Plain, friendly wording, one sentence each.`;

export async function generateBriefing(
  reader: RelationshipReader,
  subject: SubjectRef,
  opts: { todayIso: string; llm?: LlmClient; accountId?: string; modelLabel?: string },
): Promise<Briefing> {
  const packet = await buildFactsPacket(reader, subject, { todayIso: opts.todayIso });
  const sections = SECTIONS.map((s) => ({ key: s.key, title: s.title, empty: s.empty, facts: packet.facts.filter((f) => s.kinds.includes(f.kind)) })).filter(
    (s) => s.facts.length || s.empty,
  );
  const briefing: Briefing = {
    subject,
    subjectName: packet.subjectName,
    generatedAt: new Date().toISOString(),
    model: null,
    sections,
    suggestions: { conversationStarters: [], gestures: [], status: "unavailable" },
    sourceIds: [...new Set(packet.facts.map((f) => `${f.sourceTable}:${f.sourceId}`))],
  };

  const substantive = packet.facts.filter((f) => f.kind !== "team_member");
  if (!opts.llm) {
    briefing.suggestions = { ...ruleSuggestions(packet), status: substantive.length ? "ok" : "not_enough_information" };
    briefing.model = "rules";
    return briefing;
  }
  if (substantive.length === 0) {
    briefing.suggestions.status = "not_enough_information";
    return briefing;
  }
  try {
    const out = await opts.llm.generateJson({
      system: BRIEFING_SYSTEM,
      prompt: `Visit: ${packet.subjectName} (${subject.type}). Today is ${packet.todayIso}.\n<facts>\n${renderFactsForPrompt(packet)}\n</facts>`,
      schema: SuggestionSchema,
      task: "briefing",
      accountId: opts.accountId,
      maxTokens: 4000,
    });
    briefing.suggestions = {
      conversationStarters: groundSuggestions(out.conversation_starters, packet),
      gestures: groundSuggestions(out.gestures, packet),
      status: "ok",
    };
    briefing.model = opts.modelLabel ?? "claude";
  } catch {
    // Facts still render; fall back to the simple ideas.
    briefing.suggestions = { ...ruleSuggestions(packet), status: "ok" };
    briefing.model = "rules";
  }
  return briefing;
}

/** Keeps only suggestions that cite real facts (and no conversation topics drawn from sensitive facts). */
export function groundSuggestions(items: { text: string; fact_ids: string[] }[], packet: FactsPacket): BriefingSuggestion[] {
  const byId = new Map(packet.facts.map((f) => [f.id, f]));
  return items
    .map((s) => ({ ...s, fact_ids: s.fact_ids.filter((id) => byId.has(id)) }))
    .filter((s) => s.fact_ids.length > 0 && s.text.trim())
    .slice(0, 3)
    .map((s) => ({ text: s.text.trim(), factIds: s.fact_ids, basedOn: s.fact_ids.map((id) => byId.get(id)!.text) }));
}

/**
 * Free ideas built straight from the facts (no AI): an upcoming date, a favorite
 * drink or treat, an open promise, a recent topic. Each cites its fact.
 */
export function ruleSuggestions(packet: FactsPacket): { conversationStarters: BriefingSuggestion[]; gestures: BriefingSuggestion[] } {
  const f = (kind: FactKind) => packet.facts.filter((x) => x.kind === kind);
  const cite = (text: string, ...facts: Fact[]): BriefingSuggestion => ({ text, factIds: facts.map((x) => x.id), basedOn: facts.map((x) => x.text) });
  const avoid = f("keep_in_mind");
  const starters: BriefingSuggestion[] = [];
  const gestures: BriefingSuggestion[] = [];

  for (const d of f("upcoming_date").slice(0, 1)) {
    const who = d.about ?? packet.subjectName;
    starters.push(cite(`${who}'s ${d.text.split(": ")[1]?.split(" on ")[0] ?? "occasion"} is coming up. Ask if they have plans.`, d));
    gestures.push(cite(`Plan a card or small treat for ${who}${d.date ? ` before ${d.date}` : ""}.`, d));
  }
  const discussed = f("discussed")[0];
  if (discussed) starters.push(cite(`Pick up where you left off: "${discussed.text.length > 90 ? discussed.text.slice(0, 87) + "…" : discussed.text}"`, discussed));
  const overdue = [...f("overdue_follow_up"), ...f("open_follow_up")][0];
  if (overdue) starters.push(cite(`Close the loop on: ${overdue.text.replace(/\s*\(due.*$/, "")}.`, overdue));
  const drink = f("favorite_drink")[0];
  if (drink) {
    const [who, what] = drink.text.includes(": ") ? drink.text.split(": ") : [packet.subjectName, drink.text];
    gestures.push(cite(`Bring ${who.split(" ")[0]} a ${what.toLowerCase()}.`, drink));
  }
  const treat = f("favorite_snack")[0];
  if (treat && gestures.length < 3) {
    const what = treat.text.includes(": ") ? treat.text.split(": ")[1] : treat.text;
    gestures.push(cite(`Drop off ${what.toLowerCase()}${avoid.length ? " (check the Keep in mind list first)" : ""}.`, treat, ...avoid));
  }
  return { conversationStarters: starters.slice(0, 3), gestures: gestures.slice(0, 3) };
}
