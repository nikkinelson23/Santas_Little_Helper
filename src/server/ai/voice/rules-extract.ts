/**
 * Free organizer: turns a note into the same proposal shape as the AI
 * extractor, using simple patterns and the user's own contact list. Used when
 * no AI key is configured (or AI is turned off). It catches the common things
 * people say after a visit; everything still goes through the same review checks
 * and nothing is saved without approval.
 */
import type { PreferenceCategory, RelationshipReader } from "../domain";
import { personName } from "../domain";
import { findMonthDay, isIsoDate, resolveDatePhrase } from "../dates";
import { normalize } from "../text";
import { categoryForWords } from "../categories";
import type { ExtractedEntity, ExtractedItem, Extraction } from "./extract";

const BLANK = {
  category: null, sentiment: null, value: null, date_kind: null, label: null, month: null, day: null, year: null,
  date_iso: null, date_phrase: null, detail: null, needs_clarification: null,
} as const;

const DATE_PHRASE = /\b(today|tomorrow|this weekend|next weekend|next week|(?:next |on |this )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|in (?:a |an |\d+ |one |two |three |four |five |six |a couple of |a few )(?:days?|weeks?|months?)|next month)\b/i;

const categoryFor = (v: string): PreferenceCategory => categoryForWords(v) ?? "other";

const FAMILY = /\b(daughter|son|kids?|children|husband|wife|partner|mom|mother|dad|father|grand(?:son|daughter|kids?)|baby|sister|brother)\b/i;
const NEWS = /\b(vacation|trip|new job|promotion|promoted|retir|moving|moved|wedding|engaged|graduat|recital|game|tournament|surgery|new house|anniversary)\b/i;

function splitSentences(text: string): string[] {
  return text.replace(/\s+/g, " ").split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
}
/** Clauses within a sentence: split on commas and "and" before a new statement. */
function splitClauses(sentence: string): string[] {
  return sentence.split(/,\s*(?:and\s+)?|\s+and\s+(?=(?:she|he|they|her|his|their|i|the|we)\b)/i).map((s) => s.trim().replace(/[.!?]+$/, "")).filter(Boolean);
}
const clean = (v: string) => v.replace(/^(?:the|a|an|some)\s+/i, "").replace(/\s+(?:too|as well|a lot|so much)$/i, "").replace(/[.!?,;]+$/, "").trim();
const cap = (v: string) => v.charAt(0).toUpperCase() + v.slice(1);

export async function extractWithRules(reader: RelationshipReader, transcript: string, ctx: { todayIso: string }): Promise<Extraction> {
  const [people, orgs, affs] = await Promise.all([reader.listPeople(), reader.listOrganizations(), reader.listAffiliations()]);
  const text = normalize(transcript);
  const has = (name: string) => name.length > 1 && new RegExp(`\\b${normalize(name).replace(/\s+/g, "\\s+")}\\b`).test(text);

  // ---- Who: offices first, then people (full name, then first name / nickname).
  const entities: ExtractedEntity[] = [];
  const refFor = new Map<string, string>();
  const evidenceFor = (name: string) => splitSentences(transcript).find((s) => normalize(s).includes(normalize(name))) ?? name;
  for (const o of orgs) {
    const said = [o.name, ...(o.aliases ?? [])].find(has);
    if (!said) continue;
    const ref = `e${entities.length + 1}`;
    entities.push({ ref, kind: "organization", spoken_name: said, matched_id: o.id, match_confidence: "high", alternative_ids: [], evidence: evidenceFor(said) });
    refFor.set(o.id, ref);
  }
  const mentionedOrgIds = new Set(entities.map((e) => e.matched_id!));
  const handled = new Set<string>();
  for (const p of people) {
    const full = personName(p);
    if (p.lastName && has(full)) {
      const ref = `e${entities.length + 1}`;
      entities.push({ ref, kind: "person", spoken_name: full, matched_id: p.id, match_confidence: "high", alternative_ids: [], evidence: evidenceFor(full) });
      refFor.set(p.id, ref);
      handled.add(normalize(p.firstName));
    }
  }
  const byFirst = new Map<string, typeof people>();
  for (const p of people) for (const n of [p.firstName, p.nickname].filter(Boolean) as string[]) byFirst.set(normalize(n), [...(byFirst.get(normalize(n)) ?? []), p]);
  for (const [first, matches] of byFirst) {
    if (handled.has(first) || !has(first) || matches.some((m) => refFor.has(m.id))) continue;
    const atMentioned = matches.filter((m) => affs.some((a) => a.personId === m.id && !a.endDate && mentionedOrgIds.has(a.organizationId)));
    const pick = atMentioned.length === 1 ? atMentioned[0] : matches.length === 1 ? matches[0] : null;
    const ref = `e${entities.length + 1}`;
    const spoken = cap(first);
    entities.push({
      ref, kind: "person", spoken_name: spoken, matched_id: pick?.id ?? matches[0].id,
      match_confidence: pick ? "high" : "low",
      alternative_ids: pick ? [] : matches.slice(1).map((m) => m.id),
      evidence: evidenceFor(spoken),
    });
    refFor.set((pick ?? matches[0]).id, ref);
  }
  const orgRef = entities.find((e) => e.kind === "organization")?.ref ?? null;

  // ---- What: walk sentences and clauses, tracking who "she/he/they" refers to.
  const items: ExtractedItem[] = [];
  const add = (it: Omit<ExtractedItem, "id" | keyof typeof BLANK> & Partial<ExtractedItem>) => items.push({ ...BLANK, ...it, id: `i${items.length + 1}` } as ExtractedItem);
  let current: string | null = null;
  let visitAdded = false;
  const personRefsIn = (s: string) => entities.filter((e) => e.kind === "person" && normalize(s).includes(normalize(e.spoken_name)));
  const nameOf = (ref: string | null) => entities.find((e) => e.ref === ref)?.spoken_name.split(" ")[0] ?? "them";

  for (const sentence of splitSentences(transcript)) {
    const inSentence = personRefsIn(sentence);
    if (inSentence.length) current = inSentence[0].ref;
    const lower = sentence.toLowerCase();

    if (!visitAdded && orgRef && /\b(stopped by|stopped in|dropped by|dropped in|visited|swung by|popped in|met with|went to|was at|lunch with|coffee with)\b/.test(lower)) {
      add({ type: "visit", subject_ref: orgRef, basis: "stated", title: `Visit to ${entities.find((e) => e.ref === orgRef)!.spoken_name}`, evidence: sentence.replace(/[.!?]$/, "") });
      visitAdded = true;
    }

    for (const clause of splitClauses(sentence)) {
      const c = clause.toLowerCase();
      const clausePeople = personRefsIn(clause);
      const who = clausePeople[0]?.ref ?? current;
      const officeSubject = /\b(the office|the team|everyone|the staff|they all|the whole office)\b/.test(c);

      const bday = c.match(/\b(birthday|anniversary)\b/) && findMonthDay(clause);
      if (bday && who) {
        const kind = /anniversary/.test(c) ? "anniversary" : "birthday";
        add({ type: "important_date", subject_ref: who, basis: "stated", title: `${nameOf(who)}'s ${kind}`, date_kind: kind, month: bday.month, day: bday.day, year: bday.year ?? null, evidence: clause });
        continue;
      }

      const avoid = clause.match(/\b(?:is allergic to|allergic to|can'?t have|doesn'?t eat|does not eat|avoids|stays away from)\s+(.+)/i);
      if (avoid && who) {
        const v = clean(avoid[1]);
        add({ type: "preference", subject_ref: who, basis: "stated", title: `Avoids ${v.toLowerCase()}`, category: /allerg/i.test(clause) ? "allergies" : "dietary", sentiment: "avoid", value: cap(v), evidence: clause });
        continue;
      }

      const enjoyed = clause.match(/\b(?:really |all |totally )?(?:loved|enjoyed|liked|devoured|raved about)\s+(?:the\s+)?(.+?)(?:\s+(?:that\s+)?i\s+(?:brought|dropped off|delivered))?$/i);
      if (officeSubject && enjoyed && orgRef) {
        const v = clean(enjoyed[1]);
        add({ type: "preference", subject_ref: orgRef, basis: "stated", title: `Office enjoys ${v.toLowerCase()}`, category: "office_treats", sentiment: "likes", value: cap(v), evidence: clause });
        if (/\bi\s+(brought|dropped off|delivered)\b/i.test(clause)) {
          add({ type: "appreciation", subject_ref: orgRef, basis: "stated", title: `Brought ${v.toLowerCase()}`, detail: `Brought ${v.toLowerCase()}; the office ${enjoyed[0].split(/\s+/).find((w) => /ed$/.test(w)) ?? "enjoyed"} them.`, evidence: clause });
        }
        continue;
      }

      const brought = clause.match(/\bi\s+(?:brought|dropped off|delivered|gave|sent|treated (?:them|her|him) to)\s+(.+)/i);
      if (brought) {
        const v = clean(brought[1].replace(/\s+(?:to|for)\s+.+$/i, ""));
        add({ type: "appreciation", subject_ref: clausePeople[0]?.ref ?? orgRef ?? who, basis: "stated", title: `Brought ${v.toLowerCase()}`, detail: cap(clause), evidence: clause });
        continue;
      }

      const promise = clause.match(/\bi\s+(?:told|promised)\s+(?:\w+\s+)?(?:that\s+)?i(?:'d|\s+would|\s+will|'ll)\s+(.+)/i) ?? clause.match(/\b(?:i\s+(?:need|have|want)\s+to|i\s+should|i(?:'ll|\s+will)|remind me to|don'?t forget to)\s+((?:follow up|send|call|email|text|stop by|drop off|bring|check in|get back|mail|introduce|swing by).+)/i);
      if (promise) {
        const action = clean(promise[1]);
        const phrase = action.match(DATE_PHRASE)?.[0] ?? null;
        const due = phrase ? resolveDatePhrase(phrase, ctx.todayIso) : null;
        const what = action.replace(DATE_PHRASE, "").replace(/\s+/g, " ").trim();
        add({ type: "follow_up", subject_ref: who ?? orgRef, basis: "stated", title: cap(what.replace(/\bher\b|\bhim\b/i, nameOf(who))), date_phrase: phrase, date_iso: due && isIsoDate(due) ? due : null, evidence: clause });
        continue;
      }

      const likes = clause.match(/\b(?:loves|likes|really likes|adores|enjoys|is a (?:big )?fan of|is obsessed with|prefers|can'?t get enough of)\s+(.+)/i) ?? clause.match(/\bfavou?rite\s+([a-z ]+?)\s+(?:is|are)\s+(.+)/i);
      if (likes && who && !officeSubject) {
        const raw = likes.length > 2 && likes[2] ? `${likes[2]} (${likes[1]})` : likes[1];
        const v = clean(raw);
        const category = likes.length > 2 && likes[2] ? categoryFor(likes[1]) : categoryFor(v);
        add({ type: "preference", subject_ref: who, basis: "stated", title: `Loves ${v.toLowerCase()}`, category, sentiment: "likes", value: cap(v), evidence: clause });
        continue;
      }

      if (who && FAMILY.test(c) && (NEWS.test(c) || DATE_PHRASE.test(c))) {
        const phrase = clause.match(DATE_PHRASE)?.[0] ?? null;
        const event = clause.match(/\b(?:has|have|had)\s+(?:a|an|her|his|their)\s+(.+?)(?:\s+(?:next|this|on|in|tomorrow)\b|$)/i);
        const relation = clause.match(FAMILY)?.[0];
        if (event && phrase) {
          const label = cap(`${relation ? `${relation}'s ` : ""}${clean(event[1])}`);
          const on = resolveDatePhrase(phrase, ctx.todayIso);
          add({ type: "important_date", subject_ref: who, basis: "stated", title: label, date_kind: "event", label, date_iso: on, date_phrase: phrase, evidence: clause });
        }
        add({ type: "conversation_note", subject_ref: who, basis: "stated", title: cap(clause.replace(/^(?:she|he|they)\s+(?:said|mentioned)\s+(?:that\s+)?/i, "")), detail: cap(clause), evidence: clause });
        continue;
      }
      if (who && NEWS.test(c)) {
        add({ type: "conversation_note", subject_ref: who, basis: "stated", title: cap(clause), detail: cap(clause), evidence: clause });
      }
    }
  }

  // ---- Ideas built only from what was just said.
  const ideas: ExtractedItem[] = [];
  for (const it of items) {
    if (ideas.length >= 3) break;
    if (it.type === "preference" && it.sentiment === "likes" && it.category === "coffee_drinks" && it.subject_ref !== orgRef) {
      ideas.push({ ...BLANK, id: "", type: "gesture_idea", subject_ref: it.subject_ref, basis: "suggested", title: `Bring ${nameOf(it.subject_ref)} ${/^[aeiou]/i.test(it.value!) ? "an" : "a"} ${it.value!.toLowerCase()}`, detail: `Bring ${nameOf(it.subject_ref)} ${it.value!.toLowerCase()} on your next visit.`, evidence: it.evidence });
    }
    if (it.type === "important_date" && it.date_kind === "event") {
      ideas.push({ ...BLANK, id: "", type: "gesture_idea", subject_ref: it.subject_ref, basis: "suggested", title: `Ask how the ${it.label!.toLowerCase().replace(/^.*?'s\s+/, "")} went`, detail: `Send a quick good-luck note before the ${it.label!.toLowerCase().replace(/^.*?'s\s+/, "")}, then ask how it went.`, evidence: it.evidence });
    }
  }
  ideas.forEach((i) => items.push({ ...i, id: `i${items.length + 1}` }));

  const firstSentence = splitSentences(transcript)[0] ?? transcript;
  return {
    summary: firstSentence.length > 160 ? `${firstSentence.slice(0, 157)}…` : firstSentence,
    visit_date_iso: ctx.todayIso,
    entities,
    items,
    questions: items.length === 0 ? ["I couldn't pick out specific details from this note. You can still save it as a visit note, or add details to a profile."] : [],
  };
}
