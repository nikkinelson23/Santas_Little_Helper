import type { Extraction } from "../../src/server/ai/voice/extract";

export const OAKWOOD_TRANSCRIPT =
  "I stopped by Oakwood Insurance today. Sarah mentioned that her birthday is January 15, she loves iced caramel coffee, and her daughter has a dance recital next weekend. The office really enjoyed the muffins I brought. I told Sarah I would stop by again in two weeks.";

const base = { category: null, sentiment: null, value: null, date_kind: null, label: null, month: null, day: null, year: null, date_iso: null, date_phrase: null, detail: null, needs_clarification: null } as const;

/** A plausible Claude extraction for the note, plus one invented item to test the guard. */
export const OAKWOOD_EXTRACTION: Extraction = {
  summary: "Visited Oakwood Insurance. Sarah shared her birthday, coffee order and her daughter's recital; the office enjoyed the muffins.",
  visit_date_iso: "2026-12-12",
  entities: [
    { ref: "e1", kind: "organization", spoken_name: "Oakwood Insurance", matched_id: "org_oakwood", match_confidence: "high", alternative_ids: [], evidence: "I stopped by Oakwood Insurance today" },
    { ref: "e2", kind: "person", spoken_name: "Sarah", matched_id: "p_sarah_kim", match_confidence: "high", alternative_ids: [], evidence: "Sarah mentioned that her birthday is January 15" },
  ],
  items: [
    { ...base, id: "i1", type: "visit", subject_ref: "e1", basis: "stated", title: "Visit to Oakwood Insurance", detail: "Stopped by and brought muffins.", evidence: "I stopped by Oakwood Insurance today" },
    { ...base, id: "i2", type: "important_date", subject_ref: "e2", basis: "stated", title: "Sarah's birthday", date_kind: "birthday", month: 1, day: 15, evidence: "her birthday is January 15" },
    { ...base, id: "i3", type: "preference", subject_ref: "e2", basis: "stated", title: "Loves iced caramel coffee", category: "coffee_drinks", sentiment: "likes", value: "Iced caramel coffee", evidence: "she loves iced caramel coffee" },
    { ...base, id: "i4", type: "important_date", subject_ref: "e2", basis: "stated", title: "Daughter's dance recital", date_kind: "event", label: "Daughter's dance recital", date_iso: "2026-12-19", date_phrase: "next weekend", evidence: "her daughter has a dance recital next weekend" },
    { ...base, id: "i5", type: "conversation_note", subject_ref: "e2", basis: "stated", title: "Daughter has a dance recital", detail: "Sarah's daughter has a dance recital next weekend.", evidence: "her daughter has a dance recital next weekend" },
    { ...base, id: "i6", type: "appreciation", subject_ref: "e1", basis: "stated", title: "Brought muffins", detail: "Brought muffins; the office really enjoyed them.", evidence: "The office really enjoyed the muffins I brought" },
    { ...base, id: "i7", type: "preference", subject_ref: "e1", basis: "stated", title: "Office enjoys muffins", category: "office_treats", sentiment: "likes", value: "Muffins", evidence: "The office really enjoyed the muffins" },
    { ...base, id: "i8", type: "follow_up", subject_ref: "e2", basis: "stated", title: "Stop by to see Sarah again", date_iso: "2026-12-26", date_phrase: "in two weeks", evidence: "I would stop by again in two weeks" },
    { ...base, id: "i9", type: "gesture_idea", subject_ref: "e2", basis: "suggested", title: "Bring Sarah an iced caramel coffee", detail: "Bring an iced caramel coffee on your next visit.", evidence: "she loves iced caramel coffee" },
    { ...base, id: "i10", type: "gesture_idea", subject_ref: "e2", basis: "suggested", title: "Ask how the recital went", detail: "Send a good-luck note before the recital, and ask how it went.", evidence: "her daughter has a dance recital next weekend" },
    // Not in the note: must be caught.
    { ...base, id: "i11", type: "preference", subject_ref: "e2", basis: "stated", title: "Loves orchids", category: "flowers", sentiment: "likes", value: "Orchids", evidence: "she said orchids are her favorite flower" },
  ],
  questions: [],
};
