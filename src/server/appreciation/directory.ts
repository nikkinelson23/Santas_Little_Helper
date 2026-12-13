/**
 * Directory adapter over The Nice List schema (public.people, public.organizations,
 * public.preferences, public.important_dates, public.affiliations), read through the user's
 * Supabase client so it only ever sees records the signed-in user can see.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Recipient } from "@/lib/appreciation/types";
import type { Directory, Occasion, Preference, Subject } from "./ports";

/** Sensitive categories still used for suggestions, because they keep gifts safe. */
const SAFETY_SLUGS = new Set(["allergies", "dietary", "avoid"]);
/** For an office, staff preferences that matter when bringing something for everyone. */
const OFFICE_STAFF_SLUGS = ["allergies", "dietary", "avoid", "office_treats", "snacks_desserts", "coffee_drinks"];

type PrefRow = {
  id: string;
  value: string;
  details: string | null;
  sentiment: Preference["sentiment"];
  is_sensitive: boolean;
  confirmed_at: string | null;
  person_id: string | null;
  preference_categories: { slug: string } | { slug: string }[] | null;
};

const slugOf = (r: PrefRow) => (Array.isArray(r.preference_categories) ? r.preference_categories[0]?.slug : r.preference_categories?.slug) ?? "other";

/** Next yearly occurrence of month/day on or after `from` (Feb 29 falls back to Feb 28). */
export function nextOccurrence(month: number, day: number, from: string): string {
  const [fy] = from.split("-").map(Number) as [number];
  for (const y of [fy, fy + 1]) {
    const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    const d = month === 2 && day === 29 && !leap ? 28 : day;
    const iso = `${y}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    if (iso >= from) return iso;
  }
  throw new Error("unreachable");
}

const addDays = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

export function supabaseDirectory(sb: SupabaseClient): Directory {
  return {
    connected: true,

    async names(recipients: Recipient[]) {
      const people = [...new Set(recipients.map((r) => r.personId).filter(Boolean))] as string[];
      const orgs = [...new Set(recipients.map((r) => r.organizationId).filter(Boolean))] as string[];
      const out = new Map<string, string>();
      if (people.length) {
        const { data } = await sb.from("people").select("id, display_name").in("id", people);
        (data ?? []).forEach((r: { id: string; display_name: string | null }) => out.set(r.id, r.display_name ?? "Unnamed"));
      }
      if (orgs.length) {
        const { data } = await sb.from("organizations").select("id, name").in("id", orgs);
        (data ?? []).forEach((r: { id: string; name: string }) => out.set(r.id, r.name));
      }
      return out;
    },

    async preferences(subject: Subject): Promise<Preference[]> {
      const cols = "id, value, details, sentiment, is_sensitive, confirmed_at, person_id, preference_categories(slug)";
      const rows: (PrefRow & { personName?: string })[] = [];
      if ("personId" in subject) {
        const { data } = await sb.from("preferences").select(cols).eq("person_id", subject.personId).not("confirmed_at", "is", null).limit(200);
        rows.push(...((data ?? []) as unknown as PrefRow[]));
      } else {
        const { data: own } = await sb.from("preferences").select(cols).eq("organization_id", subject.organizationId).not("confirmed_at", "is", null).limit(200);
        rows.push(...((own ?? []) as unknown as PrefRow[]));
        const today = new Date().toISOString().slice(0, 10);
        const { data: staff } = await sb
          .from("affiliations")
          .select("person_id, end_date, people(display_name)")
          .eq("organization_id", subject.organizationId)
          .or(`end_date.is.null,end_date.gte.${today}`);
        const names = new Map<string, string>();
        for (const a of (staff ?? []) as unknown as { person_id: string; people: { display_name: string } | { display_name: string }[] | null }[]) {
          const p = Array.isArray(a.people) ? a.people[0] : a.people;
          names.set(a.person_id, p?.display_name ?? "a team member");
        }
        if (names.size) {
          const { data } = await sb.from("preferences").select(cols).in("person_id", [...names.keys()]).not("confirmed_at", "is", null).limit(500);
          for (const r of (data ?? []) as unknown as PrefRow[]) {
            if (OFFICE_STAFF_SLUGS.includes(slugOf(r))) rows.push({ ...r, personName: names.get(r.person_id!) });
          }
        }
      }
      return rows
        .filter((r) => !r.is_sensitive || SAFETY_SLUGS.has(slugOf(r)))
        .map((r) => ({ id: r.id, category: slugOf(r), value: r.personName ? `${r.value} (${r.personName})` : r.value, sentiment: r.sentiment, note: r.details }));
    },

    async upcomingOccasions(subject: Subject, from: string, days: number): Promise<Occasion[]> {
      const col = "personId" in subject ? "person_id" : "organization_id";
      const id = "personId" in subject ? subject.personId : subject.organizationId;
      const { data } = await sb.from("important_dates").select("id, kind, label, month, day, year, recurs_yearly, person_id, organization_id").eq(col, id);
      const until = addDays(from, days);
      const out: Occasion[] = [];
      for (const d of (data ?? []) as { id: string; kind: string; label: string | null; month: number; day: number; year: number | null; recurs_yearly: boolean; person_id: string | null; organization_id: string | null }[]) {
        let date: string;
        if (!d.recurs_yearly && d.year) {
          date = `${d.year}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`;
          if (date < from) continue;
        } else {
          date = nextOccurrence(d.month, d.day, from);
        }
        if (date > until) continue;
        const label = d.label?.trim() || d.kind.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
        out.push({ id: d.id, label, date, personId: d.person_id, organizationId: d.organization_id });
      }
      return out.sort((a, b) => a.date.localeCompare(b.date));
    },
  };
}
