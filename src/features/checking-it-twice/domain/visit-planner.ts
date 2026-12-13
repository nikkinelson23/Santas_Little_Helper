/**
 * Office visit planning. Pick several offices for a day; get a checklist per
 * stop built only from stored data: people to see, things to bring,
 * coffee/food orders, conversation topics, outstanding follow-ups and
 * upcoming occasions. Missing data is shown as a gap to fill, never guessed.
 */
import { addDays, diffDays, formatFriendly, type IsoDate } from "./dates";
import { upcomingOccasions } from "./engine";
import { lastConnectedWithContact } from "./frequency";
import { worksAt, type ContactView, type InteractionView, type OccasionView, type OfficeView, type Reminder } from "./types";

export interface GiftView {
  id: string;
  contactId?: string | null;
  officeId?: string | null;
  title: string;
  status: "idea" | "planned" | "purchased" | "given";
  plannedFor?: IsoDate | null;
}

export type ChecklistSection = "people" | "bring" | "orders" | "topics" | "follow_ups" | "occasions";

export const SECTION_TITLES: Record<ChecklistSection, string> = {
  people: "People I want to see",
  bring: "Items to bring",
  orders: "Coffee & food orders",
  topics: "Conversation topics",
  follow_ups: "Outstanding follow-ups",
  occasions: "Upcoming occasions",
};

export interface SourceRef {
  table: string;
  id: string;
}

export interface ChecklistItem {
  /** Stable across regenerations so checked state survives. */
  key: string;
  officeId: string;
  section: ChecklistSection;
  label: string;
  detail?: string;
  contactId?: string | null;
  refs: SourceRef[];
  /** Data we don't have yet (e.g. no coffee order on file). */
  missing?: boolean;
  checked: boolean;
  custom: boolean;
}

export interface StoredChecklistState {
  key: string;
  officeId: string;
  section: ChecklistSection;
  checked: boolean;
  removed: boolean;
  /** Only for custom items the user typed in. */
  label?: string;
  custom: boolean;
}

export interface VisitStop {
  officeId: string;
  position: number;
}

export interface VisitPlanInput {
  visitOn: IsoDate;
  stops: VisitStop[];
  /** People the user explicitly removed from a stop. */
  excludedContactIds?: string[];
}

export interface PlannerData {
  contacts: ContactView[];
  offices: OfficeView[];
  occasions: OccasionView[];
  interactions: InteractionView[];
  reminders: Reminder[];
  gifts: GiftView[];
  checklistState: StoredChecklistState[];
}

export interface StopChecklist {
  office: OfficeView;
  position: number;
  sections: Record<ChecklistSection, ChecklistItem[]>;
}

export interface VisitChecklist {
  visitOn: IsoDate;
  stops: StopChecklist[];
  totals: { people: number; bring: number; orders: number; missingOrders: number; followUps: number; occasions: number };
}

const FOLLOW_UP_KINDS = new Set(["follow_up", "thank_you", "reconnect", "check_in", "custom"]);
const OCCASION_WINDOW_DAYS = 30;
const BELATED_DAYS = 7;

export function buildVisitChecklist(plan: VisitPlanInput, data: PlannerData): VisitChecklist {
  if (!plan.stops.length) throw new Error("Pick at least one office");
  const officeById = new Map(data.offices.map((o) => [o.id, o]));
  const excluded = new Set(plan.excludedContactIds ?? []);
  const state = new Map(data.checklistState.map((s) => [`${s.officeId}|${s.key}`, s]));
  const openReminders = data.reminders.filter((r) => r.status === "open");
  const occ = upcomingOccasions(data.contacts, data.occasions, addDays(plan.visitOn, -BELATED_DAYS), OCCASION_WINDOW_DAYS + BELATED_DAYS);

  const stops: StopChecklist[] = [...plan.stops]
    .sort((a, b) => a.position - b.position)
    .map((stop) => {
      const office = officeById.get(stop.officeId);
      if (!office) throw new Error(`Unknown office ${stop.officeId}`);
      const people = data.contacts.filter((c) => worksAt(c, office.id) && !c.archived && !excluded.has(c.id));
      const peopleIds = new Set(people.map((p) => p.id));
      const touches = (x: { contactId?: string | null; officeId?: string | null }) =>
        x.officeId === office.id || (x.contactId != null && peopleIds.has(x.contactId));

      const items: ChecklistItem[] = [];
      const add = (i: Omit<ChecklistItem, "officeId" | "checked" | "custom">) =>
        items.push({ ...i, officeId: office.id, checked: false, custom: false });

      // Recurring "reconnect"/"check-in" reminders only count once they're due by the visit.
      const stopReminders = openReminders.filter((r) => touches(r) && (!(r.kind === "reconnect" || r.kind === "check_in") || r.dueOn <= plan.visitOn));
      const stopOccasions = occ.filter(touches);
      const stopGifts = data.gifts.filter(
        (g) => touches(g) && (g.status === "planned" || g.status === "purchased") && (!g.plannedFor || g.plannedFor <= addDays(plan.visitOn, OCCASION_WINDOW_DAYS)),
      );

      // People, with the reasons worth seeing them
      for (const p of people) {
        const reasons: string[] = [];
        for (const o of stopOccasions.filter((o) => o.contactId === p.id)) reasons.push(occasionPhrase(o.label, o.date, plan.visitOn));
        const fu = stopReminders.filter((r) => r.contactId === p.id && FOLLOW_UP_KINDS.has(r.kind));
        if (fu.length) reasons.push(`${fu.length} open follow-up${fu.length > 1 ? "s" : ""}`);
        const last = lastConnectedWithContact(p.id, data.interactions);
        reasons.push(last ? `last connected ${diffDays(last, plan.visitOn)} days before this visit` : "no interactions logged yet");
        add({ key: `people:${p.id}`, section: "people", label: p.displayName, detail: reasons.join(" · "), contactId: p.id, refs: [{ table: "contacts", id: p.id }] });
      }

      // Items to bring
      for (const g of stopGifts) {
        const who = g.contactId ? people.find((p) => p.id === g.contactId)?.displayName : office.name;
        add({
          key: `bring:gift:${g.id}`,
          section: "bring",
          label: g.title,
          detail: `${g.status === "purchased" ? "Ready" : "Planned"}${g.plannedFor ? ` for ${formatFriendly(g.plannedFor)}` : ""} · for ${who ?? office.name}`,
          contactId: g.contactId,
          refs: [{ table: "gestures", id: g.id }],
        });
      }
      for (const r of stopReminders.filter((r) => r.kind === "thank_you")) {
        add({ key: `bring:thank_you:${r.id}`, section: "bring", label: `Thank-you card: ${r.title}`, contactId: r.contactId, refs: [{ table: "reminders", id: r.id }] });
      }

      // Orders
      if (office.teamOrder) add({ key: `orders:office:${office.id}`, section: "orders", label: `${office.name} team: ${office.teamOrder}`, refs: [{ table: "offices", id: office.id }] });
      for (const p of people) {
        const parts = [p.coffeeOrder && `Coffee: ${p.coffeeOrder}`, p.foodOrder && `Food: ${p.foodOrder}`].filter(Boolean);
        const diet = p.dietaryNotes?.length ? `Keep in mind: ${p.dietaryNotes.join(", ")}` : undefined;
        if (parts.length) add({ key: `orders:${p.id}`, section: "orders", label: `${p.displayName}: ${parts.join(" · ")}`, detail: diet, contactId: p.id, refs: [{ table: "contacts", id: p.id }] });
        else add({ key: `orders:${p.id}`, section: "orders", label: `${p.displayName}: no order on file`, detail: [diet, "Ask, or send them your favorite-things form"].filter(Boolean).join(" · "), contactId: p.id, refs: [{ table: "contacts", id: p.id }], missing: true });
      }

      // Conversation topics
      for (const p of people) {
        for (const [n, t] of (p.conversationTopics ?? []).entries()) {
          add({ key: `topics:${p.id}:${n}:${slug(t)}`, section: "topics", label: `${p.displayName}: ${t}`, contactId: p.id, refs: [{ table: "contacts", id: p.id }] });
        }
      }
      for (const o of stopOccasions) {
        add({ key: `topics:occasion:${o.sourceId}:${o.date}`, section: "topics", label: `Mention ${occasionPhrase(o.label, o.date, plan.visitOn)}`, contactId: o.contactId, refs: [{ table: o.kind === "birthday" ? "contacts" : "contact_occasions", id: o.sourceId }] });
      }

      // Outstanding follow-ups
      for (const r of stopReminders.filter((r) => FOLLOW_UP_KINDS.has(r.kind))) {
        const due = `due ${formatFriendly(r.dueOn)}${r.notes ? ` · ${r.notes}` : ""}`;
        add({ key: `follow_ups:${r.id}`, section: "follow_ups", label: r.title, detail: due, contactId: r.contactId, refs: [{ table: "reminders", id: r.id }] });
      }

      // Upcoming occasions
      for (const o of stopOccasions) {
        add({ key: `occasions:${o.sourceId}:${o.date}`, section: "occasions", label: o.label, detail: formatFriendly(o.date) + (o.date < plan.visitOn ? " (belated)" : ""), contactId: o.contactId, refs: [{ table: o.kind === "birthday" ? "contacts" : "contact_occasions", id: o.sourceId }] });
      }

      // Merge stored state: checked, removed, user-added
      const merged: ChecklistItem[] = [];
      for (const i of items) {
        const s = state.get(`${office.id}|${i.key}`);
        if (s?.removed) continue;
        merged.push({ ...i, checked: s?.checked ?? false });
      }
      for (const s of data.checklistState) {
        if (s.custom && !s.removed && s.officeId === office.id && s.label) {
          merged.push({ key: s.key, officeId: office.id, section: s.section, label: s.label, refs: [], checked: s.checked, custom: true });
        }
      }

      const sections = Object.fromEntries((Object.keys(SECTION_TITLES) as ChecklistSection[]).map((k) => [k, merged.filter((i) => i.section === k)])) as Record<ChecklistSection, ChecklistItem[]>;
      return { office, position: stop.position, sections };
    });

  const count = (s: ChecklistSection, f: (i: ChecklistItem) => boolean = () => true) => stops.reduce((n, st) => n + st.sections[s].filter(f).length, 0);
  return {
    visitOn: plan.visitOn,
    stops,
    totals: {
      people: count("people"),
      bring: count("bring"),
      orders: count("orders", (i) => !i.missing),
      missingOrders: count("orders", (i) => !!i.missing),
      followUps: count("follow_ups"),
      occasions: count("occasions"),
    },
  };
}

function occasionPhrase(label: string, date: IsoDate, visitOn: IsoDate): string {
  const d = diffDays(visitOn, date);
  if (d === 0) return `${label} (today)`;
  if (d < 0) return `${label} (${-d} days ago, belated)`;
  return `${label} (in ${d} days, ${formatFriendly(date)})`;
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40);
}

/**
 * Optional stop ordering that runs locally with no external service: nearest
 * neighbour by straight-line distance. It is NOT a driving route; label it
 * that way in the UI. Real routing comes from a RoutePlanner integration.
 */
export function suggestStopOrderByDistance(offices: OfficeView[], start?: { lat: number; lng: number }): { order: string[]; skipped: string[]; method: "straight_line_estimate" } {
  const located = offices.filter((o) => o.lat != null && o.lng != null);
  const skipped = offices.filter((o) => o.lat == null || o.lng == null).map((o) => o.id);
  const remaining = [...located];
  const order: string[] = [];
  let cur = start ?? (remaining[0] ? { lat: remaining[0].lat!, lng: remaining[0].lng! } : undefined);
  while (remaining.length && cur) {
    let best = 0;
    for (let i = 1; i < remaining.length; i++) if (haversineKm(cur, remaining[i]) < haversineKm(cur, remaining[best])) best = i;
    const [next] = remaining.splice(best, 1);
    order.push(next.id);
    cur = { lat: next.lat!, lng: next.lng! };
  }
  return { order: [...order, ...skipped], skipped, method: "straight_line_estimate" };
}

function haversineKm(a: { lat: number; lng: number }, b: { lat?: number | null; lng?: number | null }): number {
  const R = 6371;
  const toRad = (x: number) => (x * Math.PI) / 180;
  const dLat = toRad(b.lat! - a.lat);
  const dLng = toRad(b.lng! - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat!)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
