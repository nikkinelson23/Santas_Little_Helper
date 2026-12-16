/**
 * Contact matching and duplicate detection for share-form submissions.
 *
 * The API pre-filters candidates in Postgres (pg_trgm on the normalized name,
 * people affiliated with the invite's office, the person an individual invite
 * was sent to) and then ranks them here. The same function runs in the app so
 * the review screen and the server always agree.
 *
 * Pure functions only: no I/O, no clock, easy to test.
 */
import { parseName, type Answers } from "./questions";

export interface CandidatePerson {
  id: string;
  firstName: string;
  lastName: string;
  nickname?: string | null;
  birthday?: { month: number; day: number; year?: number | null } | null;
  organizations: { id: string; name: string }[];
  /** Already has the phone number or email they entered. */
  sameContact?: boolean;
}

export interface CandidateOrganization {
  id: string;
  name: string;
  parentId?: string | null;
}

export interface InviteContext {
  kind: "individual" | "office";
  organizationId?: string | null;
  /** Set when an individual invite was created from an existing contact. */
  personId?: string | null;
}

export type MatchLevel = "strong" | "possible";

export interface PersonMatch {
  personId: string;
  score: number; // 0..100
  level: MatchLevel;
  reasons: string[];
  conflicts: string[];
}

export interface OrganizationSuggestion {
  organizationId: string;
  score: number;
  reason: string;
}

export const STRONG_MATCH = 70;
export const POSSIBLE_MATCH = 40;

// ---------------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------------

const ORG_NOISE = /\b(the|inc|llc|ltd|co|corp|company|pllc|pc|office|offices|group|and|of)\b/g;

export function normalize(s: string | null | undefined): string {
  return (s ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "") // strip accents
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeOrg(s: string | null | undefined): string {
  return normalize(s).replace(ORG_NOISE, " ").replace(/\s+/g, " ").trim();
}

/** Common nickname pairs so "Liz" can match "Elizabeth". Extend freely. */
const NICKNAMES: Record<string, string[]> = {
  alexander: ["alex", "xander"], alexandra: ["alex", "lexi", "sandra"], andrew: ["andy", "drew"],
  anthony: ["tony"], benjamin: ["ben", "benji"], catherine: ["cat", "kate", "cathy"], katherine: ["kate", "katie", "kat", "kathy"],
  christopher: ["chris"], christina: ["chris", "tina"], daniel: ["dan", "danny"], david: ["dave"],
  elizabeth: ["liz", "beth", "lizzie", "eliza"], james: ["jim", "jimmy", "jamie"], jennifer: ["jen", "jenny"],
  jonathan: ["jon"], joseph: ["joe", "joey"], joshua: ["josh"], margaret: ["maggie", "meg", "peggy"],
  matthew: ["matt"], michael: ["mike", "mikey"], nicholas: ["nick"], nicole: ["nikki", "nic"],
  patricia: ["pat", "patty", "trish"], rebecca: ["becky", "becca"], richard: ["rick", "rich", "dick"],
  robert: ["rob", "bob", "bobby"], samantha: ["sam"], samuel: ["sam"], stephanie: ["steph"],
  steven: ["steve"], susan: ["sue", "suzy"], thomas: ["tom", "tommy"], timothy: ["tim"], william: ["will", "bill", "liam"],
};
const NICK_INDEX = new Map<string, Set<string>>();
for (const [full, nicks] of Object.entries(NICKNAMES)) {
  const group = new Set([full, ...nicks]);
  for (const n of group) {
    const s = NICK_INDEX.get(n) ?? new Set<string>();
    group.forEach((g) => s.add(g));
    NICK_INDEX.set(n, s);
  }
}
export function sameFirstName(a: string, b: string): boolean {
  const x = normalize(a), y = normalize(b);
  if (!x || !y) return false;
  if (x === y) return true;
  return NICK_INDEX.get(x)?.has(y) ?? false;
}

/** pg_trgm-compatible trigram similarity (0..1). */
export function trigramSimilarity(a: string, b: string): number {
  const ta = trigrams(a), tb = trigrams(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let shared = 0;
  ta.forEach((t) => { if (tb.has(t)) shared++; });
  return shared / (ta.size + tb.size - shared);
}
function trigrams(s: string): Set<string> {
  const out = new Set<string>();
  for (const word of normalize(s).split(" ").filter(Boolean)) {
    const w = `  ${word} `;
    for (let i = 0; i < w.length - 2; i++) out.add(w.slice(i, i + 3));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

export function rankPersonMatches(
  answers: Answers,
  invite: InviteContext,
  candidates: CandidatePerson[],
  limit = 3,
): PersonMatch[] {
  const name = parseName(answers.name);
  const fullIn = normalize(`${name.first} ${name.last}`);
  const results: PersonMatch[] = [];

  for (const p of candidates) {
    let score = 0;
    let exactName = false;
    const reasons: string[] = [];
    const conflicts: string[] = [];
    const fullP = normalize(`${p.firstName} ${p.lastName}`);

    // Name
    if (fullIn && fullIn === fullP) {
      score += 50; exactName = true; reasons.push("Same full name");
    } else if (name.last && normalize(name.last) === normalize(p.lastName) &&
      (sameFirstName(name.first, p.firstName) || sameFirstName(name.nickname ?? "", p.firstName) ||
       sameFirstName(name.first, p.nickname ?? ""))) {
      score += 45; reasons.push("Same last name, first name is a known nickname");
    } else if (fullIn && fullP) {
      const sim = trigramSimilarity(fullIn, fullP);
      if (sim >= 0.55) { score += Math.round(sim * 40); reasons.push("Very similar name"); }
      else if (name.last && normalize(name.last) === normalize(p.lastName)) { score += 12; reasons.push("Same last name"); }
      else if (!name.last && sameFirstName(name.first, p.firstName)) { score += 15; reasons.push("Same first name"); }
    }

    // The link was sent to this exact person.
    if (invite.kind === "individual" && invite.personId && invite.personId === p.id) {
      score += 40; reasons.push("Your personal invite was sent to this contact");
    }

    // Same phone or email: almost certainly the same person.
    if (p.sameContact) { score += 70; reasons.push("Same phone or email"); }

    // Office
    if (invite.organizationId && p.organizations.some((o) => o.id === invite.organizationId)) {
      score += 15; reasons.push("Already linked to the invite's office");
    } else if (answers.business) {
      const biz = normalizeOrg(answers.business);
      const best = Math.max(0, ...p.organizations.map((o) => trigramSimilarity(biz, normalizeOrg(o.name))));
      if (best >= 0.5) { score += 10; reasons.push("Works at a similarly named business"); }
    }

    // Birthday
    if (answers.birthday && p.birthday) {
      const a = answers.birthday, b = p.birthday;
      if (a.month === b.month && a.day === b.day) {
        score += 20; reasons.push("Same birthday");
        if (a.year && b.year && a.year !== b.year) { score -= 10; conflicts.push("Birth year differs"); }
      } else {
        score -= 20; conflicts.push("Different birthday on file");
      }
    }

    score = Math.max(0, Math.min(100, score));
    // An identical name is always shown, even with conflicts, so duplicates can't slip past review.
    if (score >= POSSIBLE_MATCH || exactName || p.sameContact) {
      results.push({ personId: p.id, score, level: score >= STRONG_MATCH ? "strong" : "possible", reasons, conflicts });
    }
  }

  return results.sort((x, y) => y.score - x.score).slice(0, limit);
}

/**
 * Which office should the contact belong to? An office invite wins outright;
 * otherwise fuzzy-match the "business" answer against existing organizations.
 */
export function suggestOrganization(
  answers: Answers,
  invite: InviteContext,
  orgs: CandidateOrganization[],
): OrganizationSuggestion | null {
  if (invite.organizationId) {
    return { organizationId: invite.organizationId, score: 100, reason: "Submitted through this office's link" };
  }
  if (!answers.business) return null;
  const biz = normalizeOrg(answers.business);
  let best: OrganizationSuggestion | null = null;
  for (const o of orgs) {
    const on = normalizeOrg(o.name);
    const sim = on && (biz.includes(on) || on.includes(biz)) ? Math.max(0.8, trigramSimilarity(biz, on)) : trigramSimilarity(biz, on);
    const score = Math.round(sim * 100);
    if (score >= 50 && (!best || score > best.score)) best = { organizationId: o.id, score, reason: "Matches the business they entered" };
  }
  return best;
}

/**
 * Flag submissions that look like a repeat of another pending submission
 * (same person filling the office form twice).
 */
export function findDuplicateSubmissions<T extends { id: string; answers: Answers }>(target: T, others: T[]): string[] {
  const n = normalize(target.answers.name);
  const digits = (s?: string) => (s ?? "").replace(/\D/g, "");
  const phone = digits(target.answers.contact?.phone), email = (target.answers.contact?.email ?? "").toLowerCase();
  return others
    .filter((o) => o.id !== target.id && (
      (n && normalize(o.answers.name) && trigramSimilarity(n, normalize(o.answers.name)) >= 0.8) ||
      (phone.length >= 7 && digits(o.answers.contact?.phone) === phone) ||
      (email && (o.answers.contact?.email ?? "").toLowerCase() === email)))
    .map((o) => o.id);
}
