/**
 * Free query planner: recognizes the common questions with simple patterns,
 * producing the same plan the AI planner would. Used when no AI key is set.
 */
import type { QueryPlan } from "./search";
import { categoryForWords } from "./categories";

const plan = (p: Partial<QueryPlan>): QueryPlan => ({
  intent: "unsupported", terms: [], category: null, sentiment: null, entity: "any", days: null, range: null,
  date_kind: null, subject_name: null, latest_only: false, ...p,
});
const STOP = new Set(["the", "a", "an", "coffee", "drinks", "drink", "food", "to", "of", "some", "any"]);
const keyTerms = (s: string) => s.toLowerCase().replace(/[^a-z0-9\s'-]/g, " ").split(/\s+/).filter((w) => w && !STOP.has(w));

export function planQueryWithRules(question: string): QueryPlan {
  const q = question.trim().replace(/[?.!]+$/, "");
  const l = q.toLowerCase();
  const days = Number(l.match(/(\d+)\s*days?/)?.[1] ?? (/\b(a|one|last) month\b/.test(l) ? 30 : /\b(a|one|last) week\b/.test(l) ? 7 : NaN));

  if (/\b(overdue|owe|haven'?t followed up|need to follow up|follow[- ]?ups?\s+(?:are\s+)?(?:due|late)|behind on)\b/.test(l)) {
    return plan({ intent: "overdue_follow_ups" });
  }
  if (/\b(haven'?t|have not|not)\s+(?:i\s+)?(visited|seen|been to|stopped by|talked to|contacted)\b/.test(l) || /\bno visits?\b/.test(l)) {
    return plan({ intent: "not_visited_since", entity: /\b(offices?|businesses|companies)\b/.test(l) ? "organization" : "person", days: Number.isFinite(days) ? days : 30 });
  }
  if (/\b(birthdays?|anniversar(?:y|ies)|occasions?|special dates?)\b/.test(l)) {
    const range = /\bnext week\b/.test(l) ? "next_week" : /\bthis week\b/.test(l) ? "this_week" : /\bnext month\b/.test(l) ? "next_month" : /\bthis month\b/.test(l) ? "this_month" : /\btoday\b/.test(l) ? "today" : Number.isFinite(days) ? null : "next_30_days";
    const date_kind = /birthday/.test(l) ? "birthday" : /work anniversar/.test(l) ? "work_anniversary" : /anniversar/.test(l) ? "anniversary" : "any";
    return plan({ intent: "upcoming_dates", range, days: range ? null : days, date_kind });
  }
  const gift = q.match(/\b(?:what|which)\b.*\b(?:did i|have i)\s+(?:bring|brought|give|gave|send|sent|get|got|drop(?:ped)? off)\s+(?:to|for)?\s*(.+?)(?:\s+(?:last time|before|recently|lately))?$/i);
  if (gift) return plan({ intent: "gifts_to_subject", subject_name: gift[1].trim(), latest_only: /\blast( time)?\b|\brecent/.test(l) });
  const pref = q.match(/\bwho\s+(likes|loves|enjoys|prefers|is a fan of|dislikes|hates|avoids|is allergic to|can'?t have)\s+(.+)/i);
  if (pref) {
    const verb = pref[1].toLowerCase();
    const sentiment = /dislike|hate/.test(verb) ? "dislikes" : /avoid|allergic|can/.test(verb) ? "avoid" : "likes";
    return plan({ intent: "preference_lookup", terms: keyTerms(pref[2]), category: categoryForWords(pref[2]), sentiment });
  }
  const about = q.match(/\b(?:when did i|did i)\s+(?:last\s+)?(?:see|visit|talk to|meet)\s+(.+)/i);
  if (about) return plan({ intent: "interactions_about", subject_name: about[1].trim(), latest_only: true });
  // Anything else: look for the words in visit notes.
  const terms = keyTerms(q).filter((w) => !/^(who|what|when|where|which|did|do|i|my|me|is|are|was)$/.test(w));
  return terms.length ? plan({ intent: "interactions_about", terms }) : plan({});
}
