import { addDays, addMonths, isoWeekday, maxDate, parseIsoDate, toIsoDate, type IsoDate } from "./dates";
import { worksAt, type Cadence, type CheckInRule, type ContactView, type FollowUpPolicy, type InteractionView } from "./types";

/**
 * Picks the follow-up frequency that applies to a contact or office.
 * Most specific wins: contact policy > office policy > account default.
 * A paused policy at a more specific level means "don't nag me about this one".
 */
export function effectivePolicy(
  policies: FollowUpPolicy[],
  target: { contactId?: string | null; officeId?: string | null },
): FollowUpPolicy | null {
  if (target.contactId) {
    const p = policies.find((x) => x.scope === "contact" && x.contactId === target.contactId);
    if (p) return p;
  }
  if (target.officeId) {
    const p = policies.find((x) => x.scope === "office" && x.officeId === target.officeId);
    if (p) return p;
  }
  return policies.find((x) => x.scope === "default") ?? null;
}

/** Most recent interaction with a contact. */
export function lastConnectedWithContact(contactId: string, interactions: InteractionView[]): IsoDate | null {
  let last: IsoDate | null = null;
  for (const i of interactions) {
    if (i.contactId === contactId && (!last || i.occurredOn > last)) last = i.occurredOn;
  }
  return last;
}

/** Most recent interaction with an office: the office itself or anyone who works there. */
export function lastConnectedWithOffice(
  officeId: string,
  contacts: ContactView[],
  interactions: InteractionView[],
): IsoDate | null {
  const people = new Set(contacts.filter((c) => worksAt(c, officeId)).map((c) => c.id));
  let last: IsoDate | null = null;
  for (const i of interactions) {
    const hit = i.officeId === officeId || (i.contactId != null && people.has(i.contactId));
    if (hit && (!last || i.occurredOn > last)) last = i.occurredOn;
  }
  return last;
}

/** Occurrences of a cadence that fall within [from, to], in order. */
export function cadenceOccurrences(rule: Pick<CheckInRule, "cadence" | "startsOn" | "endsOn">, from: IsoDate, to: IsoDate, limit = 400): IsoDate[] {
  const out: IsoDate[] = [];
  const end = rule.endsOn && rule.endsOn < to ? rule.endsOn : to;
  let cur = firstOccurrence(rule.cadence, rule.startsOn);
  let n = 0;
  while (cur <= end && n < limit) {
    if (cur >= from) out.push(cur);
    n++;
    cur = nthOccurrence(rule.cadence, rule.startsOn, n);
  }
  return out;
}

function firstOccurrence(c: Cadence, start: IsoDate): IsoDate {
  return nthOccurrence(c, start, 0);
}

function nthOccurrence(c: Cadence, start: IsoDate, n: number): IsoDate {
  if (c.every < 1) throw new Error("Cadence 'every' must be at least 1");
  switch (c.unit) {
    case "day":
      return addDays(start, n * c.every);
    case "week": {
      let base = start;
      if (c.weekday) base = addDays(start, (c.weekday - isoWeekday(start) + 7) % 7);
      return addDays(base, n * 7 * c.every);
    }
    case "month": {
      // Anchor on the requested day of month (clamped), never drifting after a short month.
      const s = parseIsoDate(start);
      const dom = c.dayOfMonth ?? s.getUTCDate();
      let anchor = clampDom(s.getUTCFullYear(), s.getUTCMonth(), dom);
      if (anchor < start) anchor = clampDom(s.getUTCFullYear(), s.getUTCMonth() + 1, dom);
      const a = parseIsoDate(anchor);
      return clampDom(a.getUTCFullYear(), a.getUTCMonth() + n * c.every, dom);
    }
  }
}

function clampDom(year: number, month0: number, dom: number): IsoDate {
  const last = new Date(Date.UTC(year, month0 + 1, 0)).getUTCDate();
  return toIsoDate(new Date(Date.UTC(year, month0, Math.min(dom, last))));
}

/** Next occurrence strictly after `after` and on/after `notBefore`. */
export function nextCadenceOccurrence(
  rule: Pick<CheckInRule, "cadence" | "startsOn" | "endsOn">,
  after: IsoDate | null,
  notBefore: IsoDate,
): IsoDate | null {
  const from = after ? maxDate(addDays(after, 1), notBefore) : maxDate(rule.startsOn, notBefore);
  // Look far enough ahead for the longest sensible cadence.
  const horizon = addMonths(from, 25);
  return cadenceOccurrences(rule, from, horizon, 2000)[0] ?? null;
}

export function describeCadence(c: Cadence): string {
  const n = c.every;
  switch (c.unit) {
    case "day":
      return n === 1 ? "daily" : `every ${n} days`;
    case "week":
      return n === 1 ? "weekly" : `every ${n} weeks`;
    case "month":
      return n === 1 ? "monthly" : `every ${n} months`;
  }
}
