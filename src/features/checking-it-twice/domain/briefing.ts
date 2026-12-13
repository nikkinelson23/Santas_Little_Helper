/**
 * AI daily relationship briefing, grounded in stored data.
 *
 * 1. buildBriefingFacts() turns real records into numbered facts, each with
 *    its source table and id (same shape as src/server/ai/facts.ts).
 * 2. The model may only rephrase and prioritise those facts and must cite
 *    fact ids for every line (structured output via generateJson).
 * 3. validateBriefing() drops any line that cites an unknown fact or none.
 * 4. If the model is unavailable or nothing survives validation, we fall
 *    back to a plain briefing rendered directly from the facts.
 * No facts means no model call and an honest "nothing today".
 */
import { z } from "zod";
import { formatFriendly, type IsoDate } from "./dates";
import type { VisitChecklist } from "./visit-planner";
import type { ReminderViews, ViewItem } from "./views";
import type { ContactView, OfficeView } from "./types";

export interface BriefingFact {
  id: string; // "f1", "f2", ...
  kind: string;
  text: string;
  sourceTable: string;
  sourceId: string;
  date?: IsoDate | null;
}

/** Structural match for the shared LlmClient in src/server/ai/llm.ts. */
export interface BriefingLlm {
  generateJson<S extends z.ZodType>(opts: { system: string; prompt: string; task?: "briefing"; maxTokens?: number; schema: S }): Promise<z.infer<S>>;
}

export const BriefingSchema = z.object({
  headline: z.string(),
  headlineFactIds: z.array(z.string()),
  items: z.array(z.object({ text: z.string(), factIds: z.array(z.string()) })),
});
export type BriefingOutput = z.infer<typeof BriefingSchema>;

export interface Briefing {
  date: IsoDate;
  mode: "ai" | "plain" | "empty";
  headline: string;
  items: { text: string; facts: BriefingFact[] }[];
  facts: BriefingFact[];
  /** Why we fell back, for logs/UI ("AI unavailable, showing plain list"). */
  note?: string;
}

const MAX_FACTS = 40;

export function buildBriefingFacts(args: {
  today: IsoDate;
  views: ReminderViews;
  contacts: ContactView[];
  offices: OfficeView[];
  visitToday?: VisitChecklist | null;
}): BriefingFact[] {
  const { today, views } = args;
  const contactName = new Map(args.contacts.map((c) => [c.id, c.displayName]));
  const officeName = new Map(args.offices.map((o) => [o.id, o.name]));
  const facts: BriefingFact[] = [];
  const push = (f: Omit<BriefingFact, "id">) => {
    if (facts.length < MAX_FACTS) facts.push({ ...f, id: `f${facts.length + 1}` });
  };
  const who = (i: ViewItem) => {
    const c = i.reminder.contactId ? contactName.get(i.reminder.contactId) : undefined;
    const o = i.reminder.officeId ? officeName.get(i.reminder.officeId) : undefined;
    return [c, o].filter(Boolean).join(" at ");
  };
  const when = (i: ViewItem) =>
    i.overdue ? `was due ${-i.daysUntilDue} day${i.daysUntilDue === -1 ? "" : "s"} ago` : i.daysUntilDue === 0 ? "due today" : `in ${i.daysUntilDue} day${i.daysUntilDue === 1 ? "" : "s"} (${formatFriendly(i.reminder.dueOn)})`;

  for (const i of views.today) {
    const w = who(i);
    push({
      kind: `reminder.${i.reminder.kind}`,
      text: `${i.reminder.title}${w && !i.reminder.title.includes(w) ? ` [${w}]` : ""}: ${when(i)}${i.reminder.notes ? `. Note: ${i.reminder.notes}` : ""}`,
      sourceTable: "reminders",
      sourceId: i.reminder.id,
      date: i.reminder.dueOn,
    });
  }
  for (const i of views.week) {
    if (["birthday", "anniversary", "occasion", "office_visit", "planned_gift"].includes(i.reminder.kind)) {
      push({ kind: `reminder.${i.reminder.kind}`, text: `${i.reminder.title}: ${when(i)}`, sourceTable: "reminders", sourceId: i.reminder.id, date: i.reminder.dueOn });
    }
  }
  if (args.visitToday && args.visitToday.visitOn === today) {
    for (const s of args.visitToday.stops) {
      const t = (k: keyof typeof s.sections) => s.sections[k].filter((x) => !x.checked).length;
      push({
        kind: "visit.stop",
        text: `Visiting ${s.office.name} today (stop ${s.position}): ${t("people")} people, ${t("bring")} items to bring, ${t("follow_ups")} open follow-ups, ${s.sections.orders.filter((x) => x.missing).length} missing coffee/food orders`,
        sourceTable: "offices",
        sourceId: s.office.id,
        date: today,
      });
    }
  }
  return facts;
}

const SYSTEM = `You write a short daily relationship briefing for one person who keeps up with friends, clients and offices.
Rules:
- Use ONLY the facts provided. Do not add names, dates, gifts, preferences or events that are not in a fact.
- Every item must cite the fact ids it is based on in factIds. The headline must cite headlineFactIds.
- Lead with what is overdue or due today, then today's visits, then heads-ups for later this week.
- Combine related facts about the same person into one item. At most 8 items.
- Gentle, warm, practical plain language. Never guilt-trip, score or rank people; past-due items are simply carried over. No exclamation marks.
- Never claim something was synced, sent or scheduled.`;

export function briefingPrompt(today: IsoDate, facts: BriefingFact[]): string {
  return `Today is ${today} (${formatFriendly(today)}).\n\nFacts:\n${facts.map((f) => `${f.id} [${f.kind}] ${f.text}`).join("\n")}`;
}

export function validateBriefing(out: BriefingOutput, facts: BriefingFact[]): Briefing["items"] | null {
  const byId = new Map(facts.map((f) => [f.id, f]));
  const items = out.items
    .map((i) => ({ text: i.text.trim(), facts: [...new Set(i.factIds)].map((id) => byId.get(id)).filter((f): f is BriefingFact => !!f) }))
    // Drop lines that cite nothing real, or cite ids that don't exist.
    .filter((i, n) => i.text && i.facts.length > 0 && i.facts.length === new Set(out.items[n].factIds).size);
  return items.length ? items.slice(0, 8) : null;
}

export function plainBriefing(today: IsoDate, facts: BriefingFact[], note?: string): Briefing {
  if (!facts.length) return { date: today, mode: "empty", headline: "Nothing on the list today.", items: [], facts, note };
  const waiting = facts.filter((f) => f.text.includes(" ago")).length;
  const headline = waiting ? `${facts.length} little things today, ${waiting} carried over from earlier` : `${facts.length} little thing${facts.length > 1 ? "s" : ""} to check twice today`;
  return { date: today, mode: "plain", headline, items: facts.map((f) => ({ text: f.text, facts: [f] })), facts, note };
}

export async function generateDailyBriefing(today: IsoDate, facts: BriefingFact[], llm: BriefingLlm | null): Promise<Briefing> {
  if (!facts.length) return plainBriefing(today, facts);
  if (!llm) return plainBriefing(today, facts, "AI briefing isn't configured; showing your list directly.");
  try {
    const out = await llm.generateJson({ system: SYSTEM, prompt: briefingPrompt(today, facts), task: "briefing", maxTokens: 4000, schema: BriefingSchema });
    const items = validateBriefing(out, facts);
    const headlineOk = out.headlineFactIds.length > 0 && out.headlineFactIds.every((id) => facts.some((f) => f.id === id));
    if (!items) return plainBriefing(today, facts, "AI output didn't cite your data; showing your list directly.");
    return { date: today, mode: "ai", headline: headlineOk ? out.headline.trim() : plainBriefing(today, facts).headline, items, facts };
  } catch (e) {
    return plainBriefing(today, facts, `AI briefing unavailable (${(e as Error).name}); showing your list directly.`);
  }
}

