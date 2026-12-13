/** Fictional demo data only. */
import { MemoryRepository } from "../repo/memory";

export const ACCOUNT = "acct-demo";

export function seedRepo(): MemoryRepository {
  const repo = new MemoryRepository();
  const d = repo.account(ACCOUNT);
  d.settings.timeZone = "America/Los_Angeles";
  d.offices.push(
    { id: "off-brightwater", name: "Brightwater Dental", address: "120 Harbor St", lat: 37.8044, lng: -122.2712, teamOrder: "Dozen assorted bagels for the front desk" },
    { id: "off-juniper", name: "Juniper Lane Studio", address: "48 Juniper Ln", lat: 37.8716, lng: -122.2727 },
    { id: "off-harbor", name: "Harbor & Pine Realty", address: "9 Pine Ave", lat: 37.7749, lng: -122.4194 },
  );
  d.contacts.push(
    { id: "p-priya", displayName: "Priya Raman", officeId: "off-brightwater", birthday: { month: 12, day: 18, year: 1988 }, coffeeOrder: "Oat milk cortado", conversationTopics: ["Her daughter's first piano recital", "Kitchen remodel"] },
    { id: "p-sam", displayName: "Sam Ortiz", officeId: "off-brightwater", foodOrder: "Everything bagel, no cream cheese", dietaryNotes: ["Sesame allergy"] },
    { id: "p-jordan", displayName: "Jordan Avery", officeId: "off-juniper", coffeeOrder: "Black drip, large", conversationTopics: ["Training for the spring half marathon"] },
    { id: "p-marcus", displayName: "Marcus Lee", birthday: { month: 1, day: 9 } },
    { id: "p-dana", displayName: "Dana Okafor", officeId: "off-harbor", officeIds: ["off-harbor", "off-juniper"] },
  );
  d.occasions.push(
    { id: "occ-dana-anniv", contactId: "p-dana", kind: "anniversary", label: "Wedding anniversary", month: 12, day: 27, year: 2016, recursYearly: true },
    { id: "occ-brightwater-opening", officeId: "off-brightwater", kind: "personal", label: "Office opening anniversary", month: 2, day: 3, year: 2019, recursYearly: true },
  );
  d.interactions.push(
    { id: "i1", contactId: "p-priya", occurredOn: "2026-11-30", kind: "visit" },
    { id: "i2", contactId: "p-jordan", occurredOn: "2026-10-02", kind: "call" },
    { id: "i3", contactId: "p-marcus", occurredOn: "2026-12-01", kind: "text" },
  );
  d.gifts.push(
    { id: "g-priya-candle", contactId: "p-priya", title: "Cedar candle for Priya's birthday", status: "purchased", plannedFor: "2026-12-18" },
    { id: "g-harbor-cookies", officeId: "off-harbor", title: "Holiday cookie tin for the team", status: "planned", plannedFor: "2026-12-20" },
  );
  d.policies.push(
    { id: "pol-default", scope: "default", everyDays: 60, paused: false },
    { id: "pol-jordan", scope: "contact", contactId: "p-jordan", everyDays: 30, paused: false },
    { id: "pol-harbor", scope: "office", officeId: "off-harbor", everyDays: 21, paused: false },
  );
  d.rules.push({ id: "rule-marcus", contactId: "p-marcus", title: "Monthly coffee check-in with Marcus", cadence: { unit: "month", every: 1, dayOfMonth: 15 }, startsOn: "2026-12-01", leadDays: 1, active: true });
  return repo;
}
