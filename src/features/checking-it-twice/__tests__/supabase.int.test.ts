/**
 * Integration test of SupabaseRepository + service against a real Postgres
 * with PostgREST (the API Supabase runs). Skipped unless SLH_PGRST_URL,
 * SLH_JWT_SECRET and SLH_PSQL are set. Fictional data only.
 */
import { createHmac, randomUUID } from "node:crypto";
import { execSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { CheckingItTwice } from "../service";
import { SupabaseRepository } from "../repo/supabase";
import { todayIn, addDays } from "../domain/dates";

const URL_ = process.env.SLH_PGRST_URL;
const SECRET = process.env.SLH_JWT_SECRET;
const PSQL = process.env.SLH_PSQL;
const run = URL_ && SECRET && PSQL ? describe : describe.skip;

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
function jwt(sub: string) {
  const head = b64({ alg: "HS256", typ: "JWT" });
  const body = b64({ sub, role: "authenticated", exp: Math.floor(Date.now() / 1000) + 3600 });
  return `${head}.${body}.${createHmac("sha256", SECRET!).update(`${head}.${body}`).digest("base64url")}`;
}
function clientFor(sub: string): SupabaseClient {
  return createClient("http://local.test", "anon-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      headers: { Authorization: `Bearer ${jwt(sub)}` },
      // PostgREST serves at "/", Supabase at "/rest/v1".
      fetch: (input, init) => fetch(String(input).replace("http://local.test/rest/v1", URL_!), init),
    },
  });
}
function newUser(tz: string) {
  const id = randomUUID();
  execSync(`${PSQL} -c "insert into auth.users (id, email) values ('${id}', '${id.slice(0, 8)}@example.com'); update public.profiles set time_zone = '${tz}' where id = '${id}';"`);
  return id;
}

run("SupabaseRepository against PostgREST", () => {
  it("runs the whole feature as the signed-in user, isolated from others", async () => {
    const tz = "America/Los_Angeles";
    const u1 = newUser(tz);
    const db = clientFor(u1);
    const accountId = (await db.rpc("my_account_id")).data as string;
    expect(accountId).toBeTruthy();
    const today = todayIn(tz);
    const ins = async (table: string, row: object) => {
      const r = await db.from(table).insert(row).select("id").single();
      if (r.error) throw new Error(`${table}: ${r.error.message}`);
      return (r.data as { id: string }).id;
    };

    // Fictional cast
    const office = await ins("organizations", { name: "Brightwater Dental", lat: 37.80, lng: -122.27 });
    const priya = await ins("people", { first_name: "Priya", last_name: "Raman" });
    const sam = await ins("people", { first_name: "Sam", last_name: "Ortiz" });
    await ins("affiliations", { person_id: priya, organization_id: office, account_id: accountId });
    await ins("affiliations", { person_id: sam, organization_id: office, account_id: accountId });
    const soon = addDays(today, 3);
    const [, m, d] = soon.split("-").map(Number);
    await ins("important_dates", { person_id: priya, kind: "birthday", month: m, day: d, year: 1988, account_id: accountId });
    await ins("important_dates", { person_id: sam, kind: "custom", label: "Marathon", month: m, day: d, account_id: accountId });
    const cat = async (slug: string) => ((await db.from("preference_categories").select("id").eq("slug", slug).is("account_id", null).single()).data as { id: string }).id;
    await ins("preferences", { person_id: priya, category_id: await cat("coffee_drinks"), value: "Oat milk cortado", account_id: accountId });
    await ins("preferences", { person_id: priya, category_id: await cat("conversation"), value: "Kitchen remodel", account_id: accountId });
    await ins("preferences", { organization_id: office, category_id: await cat("office_treats"), value: "Bagels for the front desk", account_id: accountId });
    const past = await ins("interactions", { kind: "visit", status: "completed", occurred_at: `${addDays(today, -40)}T18:00:00Z` });
    await ins("interaction_participants", { interaction_id: past, person_id: priya, account_id: accountId });

    const svc = new CheckingItTwice(new SupabaseRepository(db), null);
    await svc.setPolicy(accountId, { scope: "default", everyDays: 30, paused: false });
    await svc.setCheckInRule(accountId, { contactId: sam, title: "Weekly hello to Sam", cadence: { unit: "week", every: 1 }, startsOn: today, leadDays: 0, active: true });
    const again = await svc.refresh(accountId);
    expect(again.inserted).toBe(0); // idempotent

    const v = await svc.views(accountId);
    const all = [...v.today, ...v.week, ...v.month, ...v.upcoming].map((i) => i.reminder);
    expect(all.find((r) => r.kind === "birthday")?.title).toMatch(/^Priya Raman's birthday \(turning \d+\)$/);
    expect(all.find((r) => r.kind === "occasion")?.title).toBe("Sam Ortiz: Marathon");
    const reconnect = all.find((r) => r.kind === "reconnect" && r.contactId === priya)!;
    expect(reconnect.dueOn).toBe(addDays(today, -10));
    expect(all.some((r) => r.kind === "check_in" && r.dueOn === today)).toBe(true);

    // Completing a reconnect logs an interaction in the Nice List and rolls forward
    await svc.complete(accountId, reconnect.id);
    const parts = await db.from("interaction_participants").select("id").eq("person_id", priya);
    expect(parts.data).toHaveLength(2);
    const after = await svc.views(accountId);
    const next = [...after.today, ...after.week, ...after.month, ...after.upcoming].find((i) => i.reminder.kind === "reconnect" && i.reminder.contactId === priya)!;
    expect(next.reminder.dueOn).toBe(addDays(today, 30));
    expect((await svc.history(accountId, reconnect.id)).map((e) => e.action)).toEqual(["created", "completed"]);

    // Reschedule and customize persist
    const bday = all.find((r) => r.kind === "birthday")!;
    await svc.reschedule(accountId, bday.id, { snooze: "tomorrow", dueTime: "09:30" });
    await svc.customize(accountId, bday.id, { title: "Card and candle for Priya", priority: "high" });
    await svc.refresh(accountId);
    const b2 = (await new SupabaseRepository(db).getReminder(accountId, bday.id))!;
    expect(b2).toMatchObject({ dueOn: addDays(today, 1), dueTime: "09:30", title: "Card and candle for Priya", priority: "high", customized: true });

    // Visit plan with checklist
    const plan = await svc.createVisitPlan(accountId, { visitOn: addDays(today, 1), officeIds: [office] });
    let { checklist } = await svc.getVisitChecklist(accountId, plan.id);
    const stop = checklist.stops[0];
    expect(stop.sections.people.map((i) => i.label).sort()).toEqual(["Priya Raman", "Sam Ortiz"]);
    expect(stop.sections.orders.map((i) => i.label)).toContain("Brightwater Dental team: Bagels for the front desk");
    expect(stop.sections.orders.map((i) => i.label)).toContain("Priya Raman: Coffee: Oat milk cortado");
    expect(stop.sections.topics.map((i) => i.label)).toContain("Priya Raman: Kitchen remodel");
    await svc.setChecklistItem(accountId, plan.id, { officeId: office, key: `orders:${priya}`, section: "orders", checked: true });
    await svc.addChecklistItem(accountId, plan.id, { officeId: office, section: "bring", label: "Business cards" });
    ({ checklist } = await svc.getVisitChecklist(accountId, plan.id));
    expect(checklist.stops[0].sections.orders.find((i) => i.key === `orders:${priya}`)!.checked).toBe(true);
    expect(checklist.stops[0].sections.bring.some((i) => i.custom && i.label === "Business cards")).toBe(true);
    await svc.updateVisitPlan(accountId, plan.id, { status: "cancelled" });

    // Briefing (AI off) and integrations
    const brief = await svc.dailyBriefing(accountId);
    expect(brief.mode).toBe("plain");
    expect(brief.facts.length).toBeGreaterThan(0);
    expect((await svc.integrations(accountId)).every((s) => s.status === "not_connected")).toBe(true);

    // Another user sees none of it and can't touch it
    const u2 = newUser("UTC");
    const db2 = clientFor(u2);
    const acct2 = (await db2.rpc("my_account_id")).data as string;
    const svc2 = new CheckingItTwice(new SupabaseRepository(db2), null);
    const v2 = await svc2.views(acct2);
    expect(v2.today.length + v2.week.length + v2.month.length + v2.upcoming.length).toBe(0);
    expect((await db2.from("reminders").select("id")).data).toEqual([]);
    expect((await db2.from("visit_plans").select("id")).data).toEqual([]);
    await expect(svc2.complete(acct2, bday.id)).rejects.toThrow("Reminder not found");
  }, 30_000);
});
