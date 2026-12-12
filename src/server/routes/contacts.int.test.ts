/// <reference types="node" />
// End-to-end test of the Nice List API against a real Postgres + PostgREST
// loaded with the fictional seed. Skipped unless NICE_LIST_PGRST_URL is set.
// See docs/nice-list.md ("Running the API tests").
import { describe, it, expect, beforeAll } from "vitest";
import { createHmac } from "node:crypto";
import { PostgrestClient } from "@supabase/postgrest-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { buildContactsRouter } from "./contacts-router";

const URL = process.env.NICE_LIST_PGRST_URL;
const SECRET = process.env.NICE_LIST_JWT_SECRET ?? "local-test-secret-local-test-secret-123456";
const OWNER = "00000000-0000-4000-8000-0000000000c3"; // has the demo data
const OTHER = "00000000-0000-4000-8000-0000000000d4"; // separate account

function jwt(sub: string) {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const head = b64({ alg: "HS256", typ: "JWT" });
  const payload = b64({ sub, role: "authenticated", exp: Math.floor(Date.now() / 1000) + 600 });
  const sig = createHmac("sha256", SECRET).update(`${head}.${payload}`).digest("base64url");
  return `${head}.${payload}.${sig}`;
}

function appFor(sub: string) {
  const client = new PostgrestClient(URL!, { headers: { Authorization: `Bearer ${jwt(sub)}` } }) as unknown as SupabaseClient;
  // Stands in for requireUser: a client that sends this user's JWT to PostgREST.
  const auth = createMiddleware(async (c, next) => { c.set("supabase", client); await next(); });
  const app = new Hono();
  app.route("/api/v1", buildContactsRouter(auth));
  return async (method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api/v1${path}`, {
      method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: (await res.json()) as any };
  };
}

describe.skipIf(!URL)("Nice List API (integration)", () => {
  const owner = appFor(OWNER);
  const other = appFor(OTHER);
  let personId = "";
  let officeId = "";

  beforeAll(async () => {
    const r = await owner("GET", "/organizations");
    officeId = r.json.organizations.find((o: any) => o.name === "Brightwater Dental").id;
  });

  it("creates a profile with only a first name", async () => {
    const r = await owner("POST", "/people", { first_name: "Hazel" });
    expect(r.status).toBe(201);
    expect(r.json.person.display_name).toBe("Hazel");
    expect(r.json.person.visibility).toBe("private");
    await owner("DELETE", `/people/${r.json.person.id}?permanent=true`);
  });

  it("refuses a profile with no name", async () => {
    const r = await owner("POST", "/people", { job_title: "Unknown" });
    expect(r.status).toBe(400);
  });

  it("creates a full profile in one call and links it to an office", async () => {
    const groups = (await owner("GET", "/groups")).json.items;
    const professional = groups.find((g: any) => g.slug === "professional").id;
    const tier = (await owner("GET", "/custom-fields")).json.items.find((d: any) => d.name === "Referral tier").id;
    const r = await owner("POST", "/people", {
      first_name: "Theo", last_name: "Marlowe", job_title: "Hygienist",
      preferred_contact_method: "text",
      contact_methods: [{ kind: "phone", label: "Mobile", value: "(303) 555-0166", is_primary: true },
                        { kind: "email", value: "theo@brightwater.example.com" }],
      preferences: [{ category: "coffee_drinks", value: "Honey lavender latte" },
                    { category: "allergies", value: "Strawberries", sentiment: "avoid" },
                    { category: "sports_teams", value: "Colorado Rapids" }],
      important_dates: [{ kind: "birthday", month: 7, day: 4 }],
      organizations: [{ organization_id: officeId, role_title: "Hygienist" }],
      group_ids: [professional],
      tags: ["coffee-run", "new-hire"],
      custom_fields: [{ definition_id: tier, value: "New" }],
    });
    expect(r.status).toBe(201);
    const p = r.json.person;
    personId = p.id;
    expect(p.preferences).toHaveLength(3);
    expect(p.preferences.find((x: any) => x.category === "allergies").is_sensitive).toBe(true);
    expect(p.organizations[0].name).toBe("Brightwater Dental");
    expect(p.tags.map((t: any) => t.name).sort()).toEqual(["coffee-run", "new-hire"]);
    expect(p.custom_fields[0].value).toBe("New");
    expect(p.important_dates[0].next_on).toMatch(/^\d{4}-07-04$/);
  });

  it("rolls back a profile when a nested detail is invalid", async () => {
    const before = (await owner("GET", "/people")).json.people.length;
    const r = await owner("POST", "/people", { first_name: "Ghost", preferences: [{ category: "not_a_category", value: "x" }] });
    expect(r.status).toBe(400);
    expect((await owner("GET", "/people")).json.people.length).toBe(before);
  });

  it("shows the new person on the office profile with their dietary needs", async () => {
    const r = await owner("GET", `/organizations/${officeId}`);
    expect(r.status).toBe(200);
    expect(r.json.organization.people.map((x: any) => x.display_name)).toContain("Theo Marlowe");
    expect(r.json.organization.dietary_summary).toContain("Strawberries");
  });

  it("edits a profile and its details", async () => {
    const r = await owner("PATCH", `/people/${personId}`, { nickname: "T", how_met: "Lunch-and-learn" });
    expect(r.status).toBe(200);
    expect(r.json.person.display_name).toBe("T Marlowe");
    const pref = r.json.person.preferences.find((x: any) => x.category === "coffee_drinks");
    const u = await owner("PATCH", `/preferences/${pref.id}`, { value: "Decaf honey lavender latte" });
    expect(u.status).toBe(200);
    expect(u.json.item.value).toBe("Decaf honey lavender latte");
    const bad = await owner("POST", `/people/${personId}/dates`, { kind: "custom", month: 4, day: 31, label: "x" });
    expect(bad.status).toBe(400);
    const tags = await owner("PUT", `/people/${personId}/tags`, { tags: ["coffee-run"] });
    expect(tags.status).toBe(200);
    expect((await owner("GET", `/people/${personId}`)).json.person.tags).toHaveLength(1);
  });

  it("logs a visit and updates last contacted", async () => {
    const r = await owner("POST", "/interactions", {
      kind: "visit", summary: "Brought Theo a welcome card", occurred_at: new Date(Date.now() - 3600_000).toISOString(),
      person_ids: [personId], organization_ids: [officeId],
    });
    expect(r.status).toBe(201);
    const p = (await owner("GET", `/people/${personId}`)).json.person;
    expect(p.last_contacted_at).not.toBeNull();
    expect(p.recent_interactions[0].summary).toBe("Brought Theo a welcome card");
    const planned = await owner("GET", `/interactions?organization=${officeId}&status=planned`);
    expect(planned.json.interactions.length).toBeGreaterThan(0);
  });

  it("searches across names, favorites and history", async () => {
    const cases: [string, string][] = [
      ["lavender", "T Marlowe"], ["Marlow", "T Marlowe"], ["rapids", "T Marlowe"],
      ["welcome card", "T Marlowe"], ["bagels", "Brightwater Dental"], ["seahawks", "Marcus Lee"],
    ];
    for (const [q, title] of cases) {
      const r = await owner("GET", `/search?q=${encodeURIComponent(q)}`);
      expect(r.status, q).toBe(200);
      expect(r.json.results.map((x: any) => x.title), q).toContain(title);
    }
    expect((await owner("GET", "/search?q=")).status).toBe(400);
  });

  it("keeps every profile private from another account", async () => {
    expect((await other("GET", "/people")).json.people).toHaveLength(0);
    expect((await other("GET", `/people/${personId}`)).status).toBe(404);
    expect((await other("GET", "/search?q=marlowe")).json.results).toHaveLength(0);
    expect((await other("PATCH", `/people/${personId}`, { notes: "x" })).status).toBe(404);
    expect((await other("POST", `/people/${personId}/preferences`, { category: "other", value: "x" })).status).toBe(403);
    expect((await other("DELETE", `/people/${personId}?permanent=true`)).status).toBe(404);
  });

  it("archives, restores and deletes", async () => {
    expect((await owner("DELETE", `/people/${personId}`)).json.permanent).toBe(false);
    expect((await owner("GET", "/people")).json.people.map((x: any) => x.id)).not.toContain(personId);
    expect((await owner("GET", "/people?archived=true")).json.people.map((x: any) => x.id)).toContain(personId);
    await owner("PATCH", `/people/${personId}`, { archived: false });
    expect((await owner("GET", "/people")).json.people.map((x: any) => x.id)).toContain(personId);
    expect((await owner("DELETE", `/people/${personId}?permanent=true`)).status).toBe(200);
    expect((await owner("GET", `/people/${personId}`)).status).toBe(404);
  });

  it("protects built-in groups and supports custom ones", async () => {
    const g = await owner("POST", "/groups", { name: "Book club" });
    expect(g.status).toBe(201);
    expect((await owner("POST", "/groups", { name: "book club" })).status).toBe(409);
    const builtIn = (await owner("GET", "/groups")).json.items.find((x: any) => x.slug === "networking");
    expect((await owner("DELETE", `/groups/${builtIn.id}`)).status).toBe(404);
    expect((await owner("DELETE", `/groups/${g.json.item.id}`)).status).toBe(200);
  });

  it("creates an office with hours and best visit times", async () => {
    const r = await owner("POST", "/organizations", {
      name: "Aspen Grove Pediatrics", kind: "office", city: "Arvada", region: "CO", size_band: "6-15",
      business_hours: { mon: [{ open: "08:00", close: "17:00" }], fri: [{ open: "08:00", close: "12:00" }] },
      best_visit_notes: "Wednesday afternoons",
      preferences: [{ category: "office_treats", value: "Cookies, nut-free" }],
      contact_methods: [{ kind: "phone", label: "Front desk", value: "(303) 555-0133" }],
    });
    expect(r.status).toBe(201);
    expect(r.json.organization.preferences[0].value).toBe("Cookies, nut-free");
    const bad = await owner("POST", "/organizations", { name: "Bad Hours", business_hours: { mon: [{ open: "17:00", close: "08:00" }] } });
    expect(bad.status).toBe(400);
    await owner("DELETE", `/organizations/${r.json.organization.id}?permanent=true`);
  });
});
