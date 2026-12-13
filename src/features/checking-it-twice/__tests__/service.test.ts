import { describe, expect, it, vi } from "vitest";
import { CheckingItTwice } from "../service";
import { generateDailyBriefing, IntegrationRegistry, defaultIntegrationStates, IntegrationNotConnectedError, type BriefingFact, type BriefingLlm } from "../index";
import { buildRemindersRouter } from "../routes";
import { ACCOUNT, seedRepo } from "./fixtures";

const clock = { now: () => new Date("2026-12-14T17:00:00Z") }; // Mon Dec 14, 9am Pacific

async function setup(llm: BriefingLlm | null = null) {
  const repo = seedRepo();
  const svc = new CheckingItTwice(repo, llm, clock);
  await svc.refresh(ACCOUNT);
  return { repo, svc };
}

describe("visit planner", () => {
  it("builds a checklist per office from stored data", async () => {
    const { svc } = await setup();
    await svc.upsertSourcedReminder(ACCOUNT, { kind: "thank_you", title: "Thank Sam for the referral", dueOn: "2026-12-15", contactId: "p-sam", source: "appreciation", sourceId: "g1" });
    const plan = await svc.createVisitPlan(ACCOUNT, { visitOn: "2026-12-16", officeIds: ["off-brightwater", "off-juniper"] });
    const { checklist } = await svc.getVisitChecklist(ACCOUNT, plan.id);
    const bw = checklist.stops[0];
    expect(bw.office.name).toBe("Brightwater Dental");
    expect(bw.sections.people.map((i) => i.label)).toEqual(["Priya Raman", "Sam Ortiz"]);
    expect(bw.sections.bring.map((i) => i.label)).toContain("Cedar candle for Priya's birthday");
    expect(bw.sections.bring.map((i) => i.label)).toContain("Thank-you card: Thank Sam for the referral");
    expect(bw.sections.orders.map((i) => i.label)).toContain("Priya Raman: Coffee: Oat milk cortado");
    expect(bw.sections.topics.map((i) => i.label)).toContain("Priya Raman: Her daughter's first piano recital");
    expect(bw.sections.occasions[0].label).toBe("Priya Raman's birthday");
    // The visit itself isn't an "outstanding follow-up"
    expect(bw.sections.follow_ups.some((i) => i.label.startsWith("Visit "))).toBe(false);
    // Dana works at Harbor and Juniper, so she shows at Juniper too; no order on file is flagged, not guessed
    const jl = checklist.stops[1];
    expect(jl.sections.people.map((i) => i.label)).toEqual(["Jordan Avery", "Dana Okafor"]);
    const dana = jl.sections.orders.find((i) => i.contactId === "p-dana")!;
    expect(dana.missing).toBe(true);
    expect(checklist.totals.missingOrders).toBeGreaterThan(0);
    // Each stop got an office_visit reminder
    const v = await svc.views(ACCOUNT);
    expect(v.week.filter((i) => i.reminder.kind === "office_visit").map((i) => i.reminder.title)).toEqual(["Visit Brightwater Dental", "Visit Juniper Lane Studio"]);
  });

  it("remembers checked, removed and custom items; cancelling dismisses visit reminders", async () => {
    const { svc } = await setup();
    const plan = await svc.createVisitPlan(ACCOUNT, { visitOn: "2026-12-16", officeIds: ["off-brightwater"] });
    await svc.setChecklistItem(ACCOUNT, plan.id, { officeId: "off-brightwater", key: "orders:p-priya", section: "orders", checked: true });
    await svc.setChecklistItem(ACCOUNT, plan.id, { officeId: "off-brightwater", key: "topics:p-priya:1:kitchen-remodel", section: "topics", removed: true });
    await svc.addChecklistItem(ACCOUNT, plan.id, { officeId: "off-brightwater", section: "bring", label: "Business cards" });
    const s = (await svc.getVisitChecklist(ACCOUNT, plan.id)).checklist.stops[0].sections;
    expect(s.orders.find((i) => i.key === "orders:p-priya")!.checked).toBe(true);
    expect(s.topics.some((i) => i.label.includes("Kitchen"))).toBe(false);
    expect(s.bring.find((i) => i.custom)!.label).toBe("Business cards");
    await svc.updateVisitPlan(ACCOUNT, plan.id, { status: "cancelled" });
    expect((await svc.views(ACCOUNT)).week.some((i) => i.reminder.kind === "office_visit")).toBe(false);
  });

  it("suggests a straight-line order and says so", async () => {
    const { svc } = await setup();
    const plan = await svc.createVisitPlan(ACCOUNT, { visitOn: "2026-12-16", officeIds: ["off-harbor", "off-juniper", "off-brightwater"] });
    const r = await svc.suggestStopOrder(ACCOUNT, plan.id, { lat: 37.77, lng: -122.42 });
    expect(r.method).toBe("straight_line_estimate");
    expect(r.order).toEqual(["off-harbor", "off-brightwater", "off-juniper"]);
  });
});

describe("reminder lifecycle through the service", () => {
  it("completing a reconnect logs an interaction and the reminder stays done", async () => {
    const { svc, repo } = await setup();
    const jordan = (await svc.views(ACCOUNT)).today.find((i) => i.reminder.title === "Reconnect with Jordan Avery")!;
    await svc.complete(ACCOUNT, jordan.reminder.id);
    expect((await repo.listInteractions(ACCOUNT)).some((i) => i.contactId === "p-jordan" && i.occurredOn === "2026-12-14")).toBe(true);
    const v = await svc.views(ACCOUNT);
    expect(v.today.some((i) => i.reminder.title === "Reconnect with Jordan Avery")).toBe(false);
    // Next reconnect is 30 days out (Jordan's own frequency)
    expect(v.month.concat(v.upcoming).find((i) => i.reminder.title === "Reconnect with Jordan Avery")!.reminder.dueOn).toBe("2027-01-13");
    expect((await svc.history(ACCOUNT, jordan.reminder.id)).map((e) => e.action)).toEqual(["created", "completed"]);
  });

  it("changing a frequency moves the due date", async () => {
    const { svc } = await setup();
    await svc.setPolicy(ACCOUNT, { scope: "contact", contactId: "p-priya", everyDays: 10, paused: false });
    const v = await svc.views(ACCOUNT);
    const all = [...v.today, ...v.week, ...v.month, ...v.upcoming];
    expect(all.find((i) => i.reminder.title === "Reconnect with Priya Raman")!.reminder.dueOn).toBe("2026-12-10");
  });

  it("rescheduled reminders survive regeneration", async () => {
    const { svc } = await setup();
    const bday = (await svc.views(ACCOUNT)).today.find((i) => i.reminder.kind === "birthday")!;
    await svc.reschedule(ACCOUNT, bday.reminder.id, { snooze: "tomorrow" });
    await svc.refresh(ACCOUNT);
    const after = (await svc.views(ACCOUNT)).week.find((i) => i.reminder.id === bday.reminder.id)!;
    expect(after.reminder).toMatchObject({ dueOn: "2026-12-15", originalDueOn: "2026-12-18" });
  });

  it("completing a check-in schedules the next one", async () => {
    const { svc } = await setup();
    const ci = (await svc.views(ACCOUNT)).today.find((i) => i.reminder.kind === "check_in")!;
    expect(ci.reminder.dueOn).toBe("2026-12-15");
    await svc.complete(ACCOUNT, ci.reminder.id);
    const v = await svc.views(ACCOUNT);
    expect([...v.month, ...v.upcoming].find((i) => i.reminder.kind === "check_in")!.reminder.dueOn).toBe("2027-01-15");
  });

  it("sourced reminders are idempotent and resolvable", async () => {
    const { svc } = await setup();
    const input = { kind: "planned_gift" as const, title: "Cookie tin", dueOn: "2026-12-20", officeId: "off-harbor", source: "appreciation" as const, sourceId: "g-harbor-cookies" };
    const a = await svc.upsertSourcedReminder(ACCOUNT, input);
    const b = await svc.upsertSourcedReminder(ACCOUNT, { ...input, dueOn: "2026-12-21" });
    expect(b.id).toBe(a.id);
    expect(b.dueOn).toBe("2026-12-21");
    await svc.resolveSourcedReminder(ACCOUNT, input);
    const c = await svc.upsertSourcedReminder(ACCOUNT, input);
    expect(c.status).toBe("completed");
  });
});

describe("daily briefing", () => {
  const facts: BriefingFact[] = [
    { id: "f1", kind: "reminder.birthday", text: "Priya's birthday: in 4 days", sourceTable: "reminders", sourceId: "r1" },
    { id: "f2", kind: "reminder.reconnect", text: "Reconnect with Jordan: overdue by 43 days", sourceTable: "reminders", sourceId: "r2" },
  ];
  const fake = (out: unknown): BriefingLlm & { calls: number } => {
    const f = { calls: 0, generateJson: vi.fn(async () => { f.calls++; if (out instanceof Error) throw out; return out as never; }) };
    return f as never;
  };

  it("no data means no model call and an honest empty briefing", async () => {
    const llm = fake({});
    const b = await generateDailyBriefing("2026-12-14", [], llm);
    expect(b.mode).toBe("empty");
    expect(llm.calls).toBe(0);
  });
  it("keeps only lines that cite real facts", async () => {
    const b = await generateDailyBriefing("2026-12-14", facts, fake({
      headline: "Jordan is overdue", headlineFactIds: ["f2"],
      items: [
        { text: "Call Jordan, it's been a while.", factIds: ["f2"] },
        { text: "Bring Priya flowers from her favourite florist.", factIds: ["f9"] }, // invented
        { text: "Uncited claim", factIds: [] },
      ],
    }));
    expect(b.mode).toBe("ai");
    expect(b.items.map((i) => i.text)).toEqual(["Call Jordan, it's been a while."]);
    expect(b.items[0].facts[0].sourceId).toBe("r2");
  });
  it("falls back to the plain list when output is ungrounded or the model fails", async () => {
    expect((await generateDailyBriefing("2026-12-14", facts, fake({ headline: "x", headlineFactIds: [], items: [{ text: "x", factIds: ["nope"] }] }))).mode).toBe("plain");
    const failed = await generateDailyBriefing("2026-12-14", facts, fake(new Error("timeout")));
    expect(failed.mode).toBe("plain");
    expect(failed.items).toHaveLength(2);
  });
  it("service builds facts from stored reminders and today's visit", async () => {
    const llm = fake({ headline: "Busy day", headlineFactIds: ["f1"], items: [{ text: "Start with Jordan.", factIds: ["f1"] }] });
    const { svc } = await setup(llm);
    await svc.createVisitPlan(ACCOUNT, { visitOn: "2026-12-14", officeIds: ["off-brightwater"] });
    const b = await svc.dailyBriefing(ACCOUNT);
    expect(b.mode).toBe("ai");
    expect(b.facts.some((f) => f.kind === "visit.stop" && f.text.includes("Brightwater Dental"))).toBe(true);
    expect(b.facts.every((f) => f.sourceId)).toBe(true);
  });
});

describe("integrations are never presented as working", () => {
  it("all report not_connected and calls throw, even when credentials exist but are unverified", async () => {
    const { svc, repo } = await setup();
    expect((await svc.integrations(ACCOUNT)).every((s) => s.status === "not_connected")).toBe(true);
    const reg = new IntegrationRegistry(() => defaultIntegrationStates());
    expect(() => reg.calendar("google_calendar")).toThrow(IntegrationNotConnectedError);
    repo.account(ACCOUNT).integrations.outlook_calendar = { id: "outlook_calendar", label: "Outlook Calendar", status: "connected_unverified" };
    const reg2 = new IntegrationRegistry(() => defaultIntegrationStates(repo.account(ACCOUNT).integrations));
    expect(() => reg2.calendar("outlook_calendar")).toThrow(/connected unverified/);
    expect((await svc.plannedNotifications(ACCOUNT)).delivery).toBe("in_app_only");
  });
});

describe("HTTP routes", () => {
  async function app() {
    const { svc } = await setup();
    const auth = async (c: { set: (k: string, v: string) => void }, next: () => Promise<void>) => { c.set("accountId", ACCOUNT); await next(); };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return buildRemindersRouter(auth as any, () => svc);
  }
  it("serves views, validates input and maps errors", async () => {
    const a = await app();
    const views = await (await a.request("/reminders/views")).json();
    expect(views.today.length).toBeGreaterThan(0);
    const created = await a.request("/reminders", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "follow_up", title: "Send Marcus the article", dueOn: "2026-12-17", contactId: "p-marcus" }) });
    expect(created.status).toBe(201);
    const { id } = await created.json();
    const bad = await a.request(`/reminders/${id}/reschedule`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ dueOn: "2026-12-01" }) });
    expect(bad.status).toBe(422);
    expect((await a.request("/reminders", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(400);
    expect((await a.request("/reminders/nope/complete", { method: "POST" })).status).toBe(404);
    const done = await a.request(`/reminders/${id}/complete`, { method: "POST" });
    expect((await done.json()).status).toBe("completed");
    const ints = await (await a.request("/integrations")).json();
    expect(ints.map((s: { status: string }) => s.status)).toEqual(["not_connected", "not_connected", "not_connected", "not_connected"]);
  });
  it("creates a multi-office visit plan and returns its checklist", async () => {
    const a = await app();
    const res = await a.request("/visit-plans", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ visitOn: "2026-12-16", officeIds: ["off-brightwater", "off-harbor"] }) });
    expect(res.status).toBe(201);
    const plan = await res.json();
    const cl = await (await a.request(`/visit-plans/${plan.id}`)).json();
    expect(cl.checklist.stops).toHaveLength(2);
  });
});
