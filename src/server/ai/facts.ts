/**
 * Grounded facts about a contact or office, each with a source record.
 * Briefings, daily briefings and gesture ideas send only these facts to Claude
 * and check that every suggestion cites fact ids that exist.
 */
import type { Organization, Person, RelationshipReader, SubjectRef } from "./domain";
import { personName, SENSITIVE_CATEGORIES } from "./domain";
import { addDays, daysBetween, formatMonthDay, nextOccurrence } from "./dates";

export type FactKind =
  | "team_member"
  | "last_visit"
  | "discussed"
  | "favorite_drink"
  | "favorite_snack"
  | "favorite_other"
  | "keep_in_mind"
  | "upcoming_date"
  | "past_gift"
  | "gift_idea"
  | "open_follow_up"
  | "overdue_follow_up";

export interface Fact {
  id: string; // f1, f2... stable within one packet
  kind: FactKind;
  text: string;
  sourceTable: string;
  sourceId: string;
  date?: string;
  /** Person the fact is about, when the subject is an office. */
  about?: string;
}

export interface FactsPacket {
  subject: SubjectRef;
  subjectName: string;
  todayIso: string;
  facts: Fact[];
}

export interface FactsOptions {
  todayIso: string;
  upcomingDays?: number; // default 45
  recentInteractions?: number; // default 3
  recentGifts?: number; // default 5
}

export class SubjectNotFoundError extends Error {}

export async function buildFactsPacket(reader: RelationshipReader, subject: SubjectRef, opts: FactsOptions): Promise<FactsPacket> {
  const { todayIso } = opts;
  const upcomingDays = opts.upcomingDays ?? 45;
  const [people, orgs, affs] = await Promise.all([reader.listPeople(), reader.listOrganizations(), reader.listAffiliations()]);
  const personById = new Map(people.map((p) => [p.id, p]));
  const org = subject.type === "organization" ? orgs.find((o) => o.id === subject.id) : undefined;
  const person = subject.type === "person" ? personById.get(subject.id) : undefined;
  if (!org && !person) throw new SubjectNotFoundError(`${subject.type} ${subject.id} not found`);

  const facts: Fact[] = [];
  const add = (f: Omit<Fact, "id">) => facts.push({ id: `f${facts.length + 1}`, ...f });

  // Who: the office team, or the person's workplace.
  let team: Person[] = [];
  if (org) {
    team = affs.filter((a) => a.organizationId === org.id && !a.endDate).map((a) => personById.get(a.personId)).filter((p): p is Person => !!p);
    for (const a of affs.filter((a) => a.organizationId === org.id && !a.endDate)) {
      const p = personById.get(a.personId);
      if (p) add({ kind: "team_member", text: `${personName(p)}${a.roleTitle ? `, ${a.roleTitle}` : ""}`, sourceTable: "affiliations", sourceId: p.id, about: personName(p) });
    }
  } else if (person) {
    for (const a of affs.filter((a) => a.personId === person.id && !a.endDate)) {
      const o = orgs.find((x) => x.id === a.organizationId);
      if (o) add({ kind: "team_member", text: `${a.roleTitle ? a.roleTitle + " at " : "Works at "}${o.name}`, sourceTable: "affiliations", sourceId: o.id });
    }
  }

  const name = (p: Person) => personName(p);
  const subjects: { ref: SubjectRef; label?: string }[] = org
    ? [{ ref: subject }, ...team.map((p) => ({ ref: { type: "person" as const, id: p.id }, label: name(p) }))]
    : [{ ref: subject }];

  // Visits and conversations.
  const interactions = (await reader.listInteractions(org ? { organizationId: org.id } : { personId: person!.id }))
    .filter((i) => i.occurredOn <= todayIso)
    .sort((a, b) => b.occurredOn.localeCompare(a.occurredOn));
  const lastVisit = interactions.find((i) => i.kind === "visit");
  if (lastVisit) {
    add({ kind: "last_visit", text: `Last visit ${lastVisit.occurredOn} (${daysBetween(lastVisit.occurredOn, todayIso)} days ago): ${lastVisit.summary}`, sourceTable: "interactions", sourceId: lastVisit.id, date: lastVisit.occurredOn });
  }
  for (const i of interactions.slice(0, opts.recentInteractions ?? 3)) {
    if (i.body) add({ kind: "discussed", text: i.body, sourceTable: "interactions", sourceId: i.id, date: i.occurredOn });
    else if (i !== lastVisit) add({ kind: "discussed", text: `${i.kind} on ${i.occurredOn}: ${i.summary}`, sourceTable: "interactions", sourceId: i.id, date: i.occurredOn });
  }

  // Favorites and things to keep in mind.
  for (const s of subjects) {
    for (const pref of await reader.listPreferences(s.ref)) {
      const who = s.label ? `${s.label}: ` : org && s.ref.type === "organization" ? "Office: " : "";
      const sensitive = pref.sentiment === "avoid" || SENSITIVE_CATEGORIES.includes(pref.category);
      const kind: FactKind = sensitive
        ? "keep_in_mind"
        : pref.category === "coffee_drinks"
          ? "favorite_drink"
          : pref.category === "snacks_desserts" || pref.category === "office_treats" || pref.category === "foods"
            ? "favorite_snack"
            : "favorite_other";
      const verb = sensitive ? (pref.sentiment === "likes" ? "" : "avoids ") : pref.sentiment === "dislikes" ? "dislikes " : "";
      add({ kind, text: `${who}${verb}${pref.value}${kind === "favorite_other" ? ` (${pref.category.replace("_", " ")})` : ""}`, sourceTable: "preferences", sourceId: pref.id, about: s.label });
    }
  }

  // Upcoming birthdays and occasions.
  const horizon = addDays(todayIso, upcomingDays);
  const upcoming: Omit<Fact, "id">[] = [];
  for (const s of subjects) {
    for (const d of await reader.listImportantDates(s.ref)) {
      const on = d.recurring ? nextOccurrence(d.month, d.day, todayIso) : d.year ? `${d.year}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}` : null;
      if (!on || on < todayIso || on > horizon) continue;
      const days = daysBetween(todayIso, on);
      const label = d.kind === "custom" || d.kind === "event" ? d.label ?? "Occasion" : d.kind.replace("_", " ");
      const who = s.label ?? (person ? name(person) : org!.name);
      upcoming.push({ kind: "upcoming_date", text: `${who}: ${label} on ${formatMonthDay(d.month, d.day)} (${days === 0 ? "today" : `in ${days} days`})`, sourceTable: "important_dates", sourceId: d.id, date: on, about: s.label });
    }
  }
  upcoming.sort((a, b) => a.date!.localeCompare(b.date!)).forEach(add);

  // Gifts and treats.
  const gifts = (await Promise.all(subjects.map((s) => reader.listGifts(s.ref)))).flat();
  const given = gifts.filter((g) => g.direction === "given").sort((a, b) => (b.givenOn ?? "").localeCompare(a.givenOn ?? ""));
  for (const g of given.slice(0, opts.recentGifts ?? 5)) {
    add({ kind: "past_gift", text: `${g.givenOn ?? "Undated"}: ${g.description}${g.reaction ? ` (${g.reaction})` : ""}`, sourceTable: "gifts", sourceId: g.id, date: g.givenOn });
  }
  for (const g of gifts.filter((g) => g.direction === "idea")) {
    add({ kind: "gift_idea", text: `Saved idea: ${g.description}`, sourceTable: "gifts", sourceId: g.id });
  }

  // Promises and follow-ups.
  const subjectIds = new Set(subjects.map((s) => `${s.ref.type}:${s.ref.id}`));
  const open = (await reader.listReminders({ status: "open" }))
    .filter((r) => r.subject && subjectIds.has(`${r.subject.type}:${r.subject.id}`))
    .sort((a, b) => a.dueOn.localeCompare(b.dueOn));
  for (const r of open) {
    const overdue = r.dueOn < todayIso;
    add({ kind: overdue ? "overdue_follow_up" : "open_follow_up", text: `${r.title} (due ${r.dueOn}${overdue ? `, ${daysBetween(r.dueOn, todayIso)} days overdue` : ""})`, sourceTable: "reminders", sourceId: r.id, date: r.dueOn });
  }

  return { subject, subjectName: org ? org.name : name(person!), todayIso, facts };
}

export function renderFactsForPrompt(packet: FactsPacket): string {
  return packet.facts.map((f) => `[${f.id}] (${f.kind}) ${f.text}`).join("\n");
}

export type { Organization };
