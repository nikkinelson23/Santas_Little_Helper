/**
 * End-to-end against real Postgres with the real core + contact-profile migrations and RLS.
 * Requires test/setup-db.sh to have built the database (PGHOST/PGPORT/PGUSER/PGDATABASE).
 */
import { createHmac } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createMiddleware } from "hono/factory";
import { execFileSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import type { JsonLlm } from "@/server/ai/gesture-suggestions";
import type { ReminderSink } from "@/server/appreciation/ports";
import { appreciationRouter } from "@/server/routes/appreciation";
import type { AppEnv } from "@/server/context";

/**
 * End-to-end through the real router, supabase-js and PostgREST, on Postgres built from the real
 * migrations (core, The Nice List, appreciation), with row-level security. Local only:
 *   test/appreciation/setup-db.sh, then SLH_IT=1 pnpm test
 */
const run = process.env.SLH_IT === "1";
const PGRST = `http://127.0.0.1:${process.env.PGRST_PORT ?? 54331}`;
const SECRET = process.env.PGRST_JWT_SECRET ?? "local-test-secret-local-test-secret-123";
/** Runs SQL as the database owner via psql (test setup only). */
const sql = (q: string) => execFileSync("psql", ["-X", "-At", "-v", "ON_ERROR_STOP=1", "-d", process.env.PGDATABASE ?? "slh_test", "-c", q], { encoding: "utf8" }).trim();
const USER_A = crypto.randomUUID();
const USER_B = crypto.randomUUID();
const TODAY = "2026-12-12";

let acctA: string;
let acctB: string;
let priya: string, marcus: string, brightwater: string, birthday: string, prefLatte: string;
const reminderCalls: any[] = [];
let llm: JsonLlm | null = null;
let proxy: http.Server;
let baseUrl: string;

const reminders: ReminderSink = {
  connected: true,
  upsertSourcedReminder: async (_acct, r) => void reminderCalls.push({ op: "upsert", ...r }),
  resolveSourcedReminder: async (_acct, r) => void reminderCalls.push({ op: "resolve", ...r }),
};

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
function jwt(sub: string) {
  const head = b64({ alg: "HS256", typ: "JWT" });
  const body = b64({ sub, role: "authenticated", exp: Math.floor(Date.now() / 1000) + 3600 });
  return `${head}.${body}.${createHmac("sha256", SECRET).update(`${head}.${body}`).digest("base64url")}`;
}
const clientFor = (user: string): SupabaseClient =>
  createClient(baseUrl, "test-publishable-key", { global: { headers: { Authorization: `Bearer ${jwt(user)}` } }, auth: { persistSession: false, autoRefreshToken: false } });

function makeApp(user: string, accountId: string) {
  const sb = clientFor(user);
  const auth = createMiddleware<AppEnv>(async (c, next) => {
    c.set("supabase", sb);
    c.set("userId", user);
    c.set("accountId", accountId);
    await next();
  });
  return appreciationRouter({ auth, llm: () => llm, reminders: () => reminders, today: () => TODAY });
}
let appA: ReturnType<typeof makeApp>;
let appB: ReturnType<typeof makeApp>;

async function call(app: ReturnType<typeof makeApp>, method: string, path: string, body?: unknown) {
  const res = await app.request(`/appreciation${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json };
}

beforeAll(async () => {
  if (!run) return;
  // supabase-js talks to {url}/rest/v1; PostgREST serves at its root.
  proxy = http.createServer((req, res) => {
    const target = new URL(PGRST + (req.url ?? "/").replace(/^\/rest\/v1/, ""));
    const up = http.request(target, { method: req.method, headers: { ...req.headers, host: target.host } }, (r) => {
      res.writeHead(r.statusCode ?? 500, r.headers);
      r.pipe(res);
    });
    req.pipe(up);
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;

  const stamp = Date.now();
  sql(`insert into auth.users (id, email, raw_user_meta_data) values ('${USER_A}', 'a-${stamp}@example.com', '{"display_name":"Test A"}'), ('${USER_B}', 'b-${stamp}@example.com', '{"display_name":"Test B"}')`);
  acctA = sql(`select default_account_id from public.profiles where id = '${USER_A}'`);
  acctB = sql(`select default_account_id from public.profiles where id = '${USER_B}'`);
  appA = makeApp(USER_A, acctA);
  appB = makeApp(USER_B, acctB);

  // Fictional contacts, created as user A through PostgREST (RLS applies).
  const sb = clientFor(USER_A);
  const one = async (q: PromiseLike<{ data: any; error: any }>) => {
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return data;
  };
  priya = (await one(sb.from("people").insert({ first_name: "Priya", last_name: "Raman" }).select("id").single())).id;
  marcus = (await one(sb.from("people").insert({ first_name: "Marcus", last_name: "Lee" }).select("id").single())).id;
  brightwater = (await one(sb.from("organizations").insert({ name: "Brightwater Dental" }).select("id").single())).id;
  await one(sb.from("affiliations").insert({ account_id: acctA, person_id: priya, organization_id: brightwater }).select("id"));
  const cats = await one(sb.from("preference_categories").select("id, slug").is("account_id", null));
  const cat = (slug: string) => cats.find((c: any) => c.slug === slug).id;
  prefLatte = (await one(sb.from("preferences").insert({ account_id: acctA, person_id: priya, category_id: cat("coffee_drinks"), value: "Oat-milk latte, extra hot", sentiment: "likes" }).select("id").single())).id;
  await one(sb.from("preferences").insert({ account_id: acctA, person_id: priya, category_id: cat("allergies"), value: "Tree nuts", sentiment: "avoid" }).select("id"));
  birthday = (await one(sb.from("important_dates").insert({ account_id: acctA, person_id: priya, kind: "birthday", month: 12, day: 28 }).select("id").single())).id;
});

afterAll(async () => {
  if (!run) return;
  proxy?.close();
});

describe.skipIf(!run)("gestures", () => {
  let candleId: string;

  it("records a gesture for several recipients with optional fields", async () => {
    const r = await call(appA, "POST", "/gestures", {
      kind: "holiday_gift", title: "Lavender soy candle", recipients: [{ personId: priya }, { personId: marcus }],
      occurredOn: "2025-12-15", description: "From Juniper Lane Studio", costCents: 4400, notes: "Wrapped in green", recipientResponse: "Priya sent a lovely text", occasionLabel: "Holidays 2025",
    });
    expect(r.status).toBe(201);
    expect(r.json.gesture).toMatchObject({ kind: "holiday_gift", costCents: 4400, recipients: [{ personId: priya }, { personId: marcus }], occurredOn: "2025-12-15", recipientResponse: "Priya sent a lovely text" });
    expect(r.json.repeats).toEqual([]);
    candleId = r.json.gesture.id;
  });

  it("warns about repeating a similar gift for the same person", async () => {
    const r = await call(appA, "POST", "/gestures/check", { kind: "birthday_gift", title: "Soy candle in lavender", recipients: [{ personId: priya }] });
    expect(r.status).toBe(200);
    expect(r.json.repeats[0]).toMatchObject({ gestureId: candleId, date: "2025-12-15" });
  });

  it("defaults status to done and date to today; filters list by person", async () => {
    const r = await call(appA, "POST", "/gestures", { kind: "personal_check_in", title: "Called to check in", recipients: [{ personId: marcus }] });
    expect(r.json.gesture).toMatchObject({ status: "done", occurredOn: TODAY });
    const list = await call(appA, "GET", `/gestures?personId=${marcus}`);
    expect(list.json.gestures.map((g: any) => g.title)).toEqual(["Called to check in", "Lavender soy candle"]);
  });

  it("logs a received gift and asks the reminders feature for a thank-you, resolving it when sent", async () => {
    reminderCalls.length = 0;
    const r = await call(appA, "POST", "/gestures", { kind: "holiday_gift", direction: "received", title: "Box of clementines", recipients: [{ personId: marcus }], occurredOn: "2026-12-10" });
    expect(reminderCalls).toContainEqual(expect.objectContaining({ op: "upsert", kind: "thank_you", contactId: marcus, dueOn: "2026-12-12", sourceId: r.json.gesture.id }));
    await call(appA, "PATCH", `/gestures/${r.json.gesture.id}`, { thankYouSentAt: "2026-12-12T15:00:00Z" });
    expect(reminderCalls).toContainEqual(expect.objectContaining({ op: "resolve", kind: "thank_you", sourceId: r.json.gesture.id }));
  });

  it("is invisible to another account (RLS)", async () => {
    expect((await call(appB, "GET", `/gestures/${candleId}`)).status).toBe(404);
    expect((await call(appB, "GET", "/gestures")).json.gestures).toEqual([]);
    expect((await call(appB, "PATCH", `/gestures/${candleId}`, { title: "hijack" })).status).toBe(404);
  });

  it("soft-deletes", async () => {
    const r = await call(appA, "POST", "/gestures", { kind: "other", title: "Temp", recipients: [] });
    expect((await call(appA, "DELETE", `/gestures/${r.json.gesture.id}`)).status).toBe(204);
    expect((await call(appA, "GET", `/gestures/${r.json.gesture.id}`)).status).toBe(404);
  });

  it("reports what is connected, honestly", async () => {
    const caps = await call(appA, "GET", "/capabilities");
    expect(caps.json).toEqual({ ai: "not_configured", contacts: "connected", reminders: "connected", photoStorage: "connected" });
  });

  it("only attaches photos uploaded to this account's gifts folder", async () => {
    const r = await call(appA, "POST", `/gestures/${candleId}/photos`, { path: `${acctB}/gifts/x.jpg`, contentType: "image/jpeg" });
    expect(r.status).toBe(400);
    const ok = await call(appA, "POST", `/gestures/${candleId}/photos`, { path: `${acctA}/gifts/x.jpg`, contentType: "image/jpeg", caption: "Wrapped" });
    expect(ok.status).toBe(201);
    expect((await call(appA, "GET", `/gestures/${candleId}`)).json.gesture.photos[0]).toMatchObject({ caption: "Wrapped" });
  });
});

describe.skipIf(!run)("policies and budgets", () => {
  let policyId: string;
  it("blocks a gesture over an office limit unless overridden", async () => {
    policyId = (await call(appA, "POST", "/policies", { name: "Brightwater gift policy", appliesTo: "organization", organizationId: brightwater, maxPerGestureCents: 5000, disallowedKeywords: ["gift card"], enforcement: "block" })).json.policy.id;
    const blocked = await call(appA, "POST", "/gestures", { kind: "lunch_delivery", title: "Team lunch", costCents: 12000, recipients: [{ organizationId: brightwater }], occurredOn: "2026-12-01" });
    expect(blocked.status).toBe(409);
    expect(blocked.json.policyFindings[0]).toMatchObject({ rule: "max_per_gesture", severity: "block" });
    const ok = await call(appA, "POST", "/gestures", { kind: "lunch_delivery", title: "Team lunch", costCents: 12000, recipients: [{ organizationId: brightwater }], occurredOn: "2026-12-01", overridePolicy: true });
    expect(ok.status).toBe(201);
    expect(ok.json.gesture.policyNotes[0]).toMatchObject({ overridden: true });
  });

  it("tracks budget spent vs planned", async () => {
    await call(appA, "POST", "/budgets", { name: "December appreciation", scope: "overall", period: "month", amountCents: 30000 });
    const s = await call(appA, "GET", "/budgets/status");
    expect(s.json.budgets[0]).toMatchObject({ window: { from: "2026-12-01", to: "2026-12-31" }, spentCents: 12000, plannedCents: 0, remainingCents: 18000 });
    const impact = await call(appA, "POST", "/gestures/check", { kind: "flowers", title: "Tulips", costCents: 20000, recipients: [{ personId: priya }] });
    expect(impact.json.budgets[0]).toMatchObject({ overBudget: true, remainingCents: -2000 });
  });

  it("validates budget scope", async () => {
    expect((await call(appA, "POST", "/budgets", { name: "x", scope: "person", period: "year", amountCents: 100 })).status).toBe(400);
  });
});

describe.skipIf(!run)("gift ideas and plans", () => {
  it("saves an idea, then turns it into a gesture and marks it given", async () => {
    const idea = await call(appA, "POST", "/gift-ideas", { personId: priya, title: "Hand-thrown mug", estCostCents: 3800, occasionLabel: "Birthday" });
    expect(idea.status).toBe(201);
    const used = await call(appA, "POST", `/gift-ideas/${idea.json.idea.id}/use`, { kind: "birthday_gift", status: "planned", plannedFor: "2026-12-28" });
    expect(used.json.gesture).toMatchObject({ status: "planned", costCents: 3800, giftIdeaId: idea.json.idea.id, recipients: [{ personId: priya }] });
    const ideas = await call(appA, "GET", `/gift-ideas?personId=${priya}`);
    expect(ideas.json.giftIdeas[0]).toMatchObject({ status: "planned", givenGestureId: used.json.gesture.id });
    const done = await call(appA, "POST", `/gestures/${used.json.gesture.id}/complete`, { recipientResponse: "Loved it" });
    expect(done.json.gesture).toMatchObject({ status: "done", occurredOn: TODAY });
    expect((await call(appA, "GET", `/gift-ideas?personId=${priya}`)).json.giftIdeas[0].status).toBe("given");
  });

  it("plans appreciation for several contacts and offices at once", async () => {
    reminderCalls.length = 0;
    const r = await call(appA, "POST", "/plans", {
      title: "Holiday treats week", plannedFor: "2026-12-18", budgetCents: 20000,
      items: [
        { kind: "office_treats", title: "Nut-free cookie tray", recipients: [{ organizationId: brightwater }], costCents: 4500 },
        { kind: "holiday_gift", title: "Lavender soy candle", recipients: [{ personId: marcus }], costCents: 4400 },
      ],
    });
    expect(r.status).toBe(201);
    expect(r.json.totals).toEqual({ plannedCents: 8900, doneCents: 0, itemCount: 2, doneCount: 0 });
    expect(r.json.items.every((g: any) => g.status === "planned" && g.plannedFor === "2026-12-18")).toBe(true);
    expect(r.json.itemNotes[1].repeats[0]).toMatchObject({ title: "Lavender soy candle" });
    expect(reminderCalls.filter((c: any) => c.kind === "planned_gift" && c.op === "upsert")).toHaveLength(2);
  });
});

describe.skipIf(!run)("reports and summaries", () => {
  it("builds an expense report with names from contact profiles, and CSV", async () => {
    const r = await call(appA, "GET", "/spending?from=2025-01-01&to=2026-12-31");
    expect(r.json.spending.totalCents).toBe(4400 + 12000 + 3800);
    expect(r.json.spending.byRecipient.map((x: any) => x.name)).toEqual(expect.arrayContaining(["Brightwater Dental", "Priya Raman", "Marcus Lee"]));
    const csv = await call(appA, "GET", "/spending?from=2025-01-01&to=2026-12-31&format=csv");
    expect(csv.json).toContain("Priya Raman; Marcus Lee");
  });

  it("summarizes a person for briefings", async () => {
    const r = await call(appA, "GET", `/people/${priya}/summary`);
    expect(r.json.recentGestures[0]).toMatchObject({ title: "Hand-thrown mug", recipients: [{ personId: priya, name: "Priya Raman" }] });
    const o = await call(appA, "GET", `/organizations/${brightwater}/summary`);
    expect(o.json.plannedGestures[0].title).toBe("Nut-free cookie tray");
  });
});

describe.skipIf(!run)("suggestions", () => {
  it("falls back to rules from stored data when AI isn't configured, and says so", async () => {
    llm = null;
    const r = await call(appA, "POST", "/suggestions", { personId: priya, budgetCents: 3000 });
    expect(r.json).toMatchObject({ source: "rules", aiAvailable: false, budgetCents: 3000 });
    expect(r.json.notes[0]).toMatch(/AI isn't configured/);
    const latte = r.json.suggestions.find((s: any) => s.kind === "coffee_delivery");
    expect(latte.basedOn[0]).toMatchObject({ type: "preference", id: prefLatte });
    expect(r.json.suggestions.some((s: any) => s.basedOn.some((b: any) => b.id === birthday))).toBe(true);
  });

  it("grounds AI suggestions: sends stored facts, drops ungrounded ones, re-checks repeats and budget", async () => {
    let sentPrompt = "";
    llm = {
      async generateJson<S extends z.ZodType>(opts: { prompt: string; schema: S }) {
        sentPrompt = opts.prompt;
        return {
          suggestions: [
            { kind: "coffee_delivery", title: "Oat-milk latte delivery", why: "Her usual order, right before her birthday.", estCostCents: 900, basedOnIds: [prefLatte, birthday] },
            { kind: "birthday_gift", title: "Lavender soy candle", why: "Cozy.", estCostCents: 4400, basedOnIds: ["budget"] },
            { kind: "flowers", title: "Invented orchids", why: "She loves orchids.", estCostCents: 5000, basedOnIds: ["made-up-id"] },
          ],
          notes: [],
        } as z.infer<S>;
      },
    } as JsonLlm;
    const r = await call(appA, "POST", "/suggestions", { personId: priya, budgetCents: 3000 });
    expect(r.json.source).toBe("ai");
    expect(sentPrompt).toContain("Oat-milk latte, extra hot");
    expect(sentPrompt).toContain("AVOID allergies: Tree nuts");
    expect(sentPrompt).toContain("Birthday on 2026-12-28");
    expect(sentPrompt).toContain("Lavender soy candle");
    expect(r.json.suggestions.map((s: any) => s.title)).toEqual(["Oat-milk latte delivery", "Lavender soy candle"]);
    expect(r.json.suggestions[0]).toMatchObject({ withinBudget: true, repeatWarning: null });
    expect(r.json.suggestions[1]).toMatchObject({ withinBudget: false });
    expect(r.json.suggestions[1].repeatWarning).not.toBeNull();
    llm = null;
  });

  it("includes staff allergies when suggesting for an office", async () => {
    let sentPrompt = "";
    llm = { async generateJson(opts: { prompt: string }) { sentPrompt = opts.prompt; return { suggestions: [], notes: [] }; } } as unknown as JsonLlm;
    await call(appA, "POST", "/suggestions", { organizationId: brightwater });
    expect(sentPrompt).toContain("Tree nuts (Priya Raman)");
    expect(sentPrompt).toContain("Brightwater gift policy");
    llm = null;
  });
});
