import { test, describe, beforeEach } from "vitest";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { answersSchemaFor, parseName, QUESTION_KEYS } from "@/lib/share-forms/questions";
import { rankPersonMatches, suggestOrganization, trigramSimilarity, sameFirstName } from "@/lib/share-forms/matching";
import { generateToken, hashToken, isWellFormedToken, encryptToken, decryptToken } from "@/server/share-forms/tokens";
import { MemoryShareFormsDb } from "@/server/share-forms/memory-db";
import { publicShareFormRoutes, ownerShareFormRoutes } from "@/server/routes/share-forms";
import type { ShareFormsDeps } from "@/server/share-forms/types";

process.env.SHARE_TOKEN_KEY = Buffer.alloc(32, 7).toString("base64");

// Fictional data only.
const BRIGHTWATER = "11111111-1111-4111-8111-111111111111";
const JUNIPER = "22222222-2222-4222-8222-222222222222";
const PRIYA = "33333333-3333-4333-8333-333333333333";

describe("tokens", () => {
  test("are 256-bit, URL-safe, unique and hashed", () => {
    const a = generateToken(), b = generateToken();
    assert.ok(isWellFormedToken(a));
    assert.notEqual(a, b);
    assert.equal(hashToken(a).length, 64);
    assert.notEqual(hashToken(a), a);
    assert.equal(decryptToken(encryptToken(a)), a);
  });
  test("reject malformed tokens", () => {
    for (const t of ["", "abc", "x".repeat(44), "a/b".padEnd(43, "a"), "../../etc/passwd"]) assert.equal(isWellFormedToken(t), false);
  });
});

describe("answers validation", () => {
  const schema = answersSchemaFor(["name", "birthday", "drink"]);
  test("accepts optional fields and birthday without year", () => {
    const r = schema.safeParse({ name: "  Priya Raman ", birthday: { month: 3, day: 14 } });
    assert.ok(r.success);
    assert.equal(r.success && r.data.name, "Priya Raman");
  });
  test("accepts Feb 29 without a year, rejects impossible dates", () => {
    assert.ok(schema.safeParse({ birthday: { month: 2, day: 29 } }).success);
    assert.equal(schema.safeParse({ birthday: { month: 2, day: 30 } }).success, false);
    assert.equal(schema.safeParse({ birthday: { month: 2, day: 29, year: 2023 } }).success, false);
  });
  test("rejects questions not on the invite and over-long answers", () => {
    assert.equal(schema.safeParse({ snack: "chips" }).success, false);
    assert.equal(schema.safeParse({ drink: "x".repeat(201) }).success, false);
  });
  test("parses nicknames", () => {
    assert.deepEqual(parseName("Elizabeth (Liz) Chen"), { first: "Elizabeth", last: "Chen", nickname: "Liz" });
    assert.deepEqual(parseName("Marcus Lee"), { first: "Marcus", last: "Lee", nickname: undefined });
  });
});

describe("matching", () => {
  const people = [
    { id: PRIYA, firstName: "Priya", lastName: "Raman", birthday: { month: 3, day: 14 }, organizations: [{ id: BRIGHTWATER, name: "Brightwater Dental" }] },
    { id: "p2", firstName: "Elizabeth", lastName: "Chen", organizations: [] },
    { id: "p3", firstName: "Priya", lastName: "Shah", organizations: [] },
  ];
  test("exact name + office + birthday is a strong match", () => {
    const m = rankPersonMatches({ name: "Priya Raman", birthday: { month: 3, day: 14 } }, { kind: "office", organizationId: BRIGHTWATER }, people);
    assert.equal(m[0].personId, PRIYA);
    assert.equal(m[0].level, "strong");
  });
  test("nicknames match", () => {
    assert.ok(sameFirstName("Liz", "Elizabeth"));
    const m = rankPersonMatches({ name: "Liz Chen" }, { kind: "individual" }, people);
    assert.equal(m[0]?.personId, "p2");
  });
  test("a different birthday lowers confidence", () => {
    const m = rankPersonMatches({ name: "Priya Raman", birthday: { month: 9, day: 2 } }, { kind: "individual" }, people);
    assert.ok(m[0].score < 70);
    assert.ok(m[0].conflicts.includes("Different birthday on file"));
  });
  test("strangers produce no match", () => {
    assert.equal(rankPersonMatches({ name: "Theo Park" }, { kind: "individual" }, people).length, 0);
  });
  test("office suggestion from free text", () => {
    const orgs = [{ id: BRIGHTWATER, name: "Brightwater Dental" }, { id: JUNIPER, name: "Juniper Lane Studio" }];
    assert.equal(suggestOrganization({ business: "brightwater dental - northgate office" }, { kind: "individual" }, orgs)?.organizationId, BRIGHTWATER);
    assert.equal(suggestOrganization({}, { kind: "office", organizationId: JUNIPER }, orgs)?.organizationId, JUNIPER);
    assert.ok(trigramSimilarity("Juniper Lane", "Juniper Lane Studio") > 0.5);
  });
});

describe("API", () => {
  let db: MemoryShareFormsDb;
  let app: Hono;
  let notified = 0;
  beforeEach(() => {
    db = new MemoryShareFormsDb();
    db.organizations = [{ id: BRIGHTWATER, name: "Brightwater Dental" }];
    db.people = [{ id: PRIYA, firstName: "Priya", lastName: "Raman", organizations: [{ id: BRIGHTWATER, name: "Brightwater Dental" }], prefs: [{ category: "drink", value: "Medium roast, black" }] }];
    notified = 0;
    const deps: ShareFormsDeps = {
      db, verifyTurnstile: async (t) => t === "ok", notifyOwner: async () => { notified++; },
      hashIp: (ip) => `h:${ip}`, generateToken, hashToken, sealToken: encryptToken, unsealToken: decryptToken,
      shareUrl: (t) => `https://example.test/f/${t}`,
    };
    app = new Hono().route("/", publicShareFormRoutes(deps)).route("/", ownerShareFormRoutes(deps));
  });

  const json = (body: unknown, ip = "1.1.1.1") => ({ method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", "x-forwarded-for": ip } });
  async function newInvite(extra: Record<string, unknown> = {}) {
    const r = await app.request("/share-invites", json({ kind: "office", label: "Brightwater team", organizationId: BRIGHTWATER, fromName: "Nikki", questions: ["name", "birthday", "drink", "dietary"], ...extra }));
    assert.equal(r.status, 201);
    const { invite, url } = await r.json();
    return { invite, token: url.split("/f/")[1] as string };
  }
  const submit = (token: string, answers: unknown, extra: Record<string, unknown> = {}, ip?: string) =>
    app.request(`/public/forms/${token}/submissions`, json({ answers, consent: true, turnstileToken: "ok", ...extra }, ip));

  test("public form shows only safe fields", async () => {
    const { token } = await newInvite();
    const r = await app.request(`/public/forms/${token}`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("referrer-policy"), "no-referrer");
    const body = await r.json();
    assert.deepEqual(Object.keys(body).sort(), ["fromName", "greetingName", "heading", "intro", "officeName", "questions", "state"]);
    assert.equal(body.officeName, "Brightwater Dental");
    const text = JSON.stringify(body);
    assert.ok(!text.includes("Priya") && !text.includes("Medium roast") && !text.includes("Brightwater team"), "no contacts, prefs or owner labels leak");
  });

  test("full flow: submit, notify, review with match, approve update, office linked", async () => {
    const { token } = await newInvite();
    const s = await submit(token, { name: "Priya Raman", drink: "Decaf oat latte", dietary: "No shellfish" });
    assert.equal(s.status, 201);
    assert.equal(notified, 1);
    const list = await (await app.request("/share-submissions")).json();
    assert.equal(list.submissions.length, 1);
    const id = list.submissions[0].id;
    const detail = await (await app.request(`/share-submissions/${id}`)).json();
    assert.equal(detail.matches[0].personId, PRIYA);
    assert.equal(detail.organization.organizationId, BRIGHTWATER);
    // Creating a new person would duplicate Priya: refused without explicit override.
    const dup = await app.request(`/share-submissions/${id}/approve`, json({ action: "create", organizationId: BRIGHTWATER, fields: { name: "add" }, values: { first_name: "Priya", last_name: "Raman" } }));
    assert.equal(dup.status, 409);
    const ok = await app.request(`/share-submissions/${id}/approve`, json({ action: "update", personId: PRIYA, organizationId: BRIGHTWATER, fields: { drink: "replace", dietary: "add" }, values: { drink: "Decaf oat latte", dietary: "No shellfish" } }));
    assert.equal(ok.status, 200);
    assert.equal(db.people.length, 1);
    const p = db.people[0];
    assert.deepEqual(p.prefs.filter((x) => !x.archived).map((x) => x.value), ["Decaf oat latte", "No shellfish"]);
    const again = await app.request(`/share-submissions/${id}/approve`, json({ action: "update", personId: PRIYA, fields: {}, values: {} }));
    assert.equal(again.status, 409);
  });

  test("new person is created and linked to the office", async () => {
    const { token } = await newInvite();
    await submit(token, { name: "Theo Park", birthday: { month: 7, day: 4 } });
    const id = db.submissions[0].id;
    const r = await app.request(`/share-submissions/${id}/approve`, json({ action: "create", organizationId: BRIGHTWATER, fields: { name: "add", birthday: "add" }, values: { first_name: "Theo", last_name: "Park", birthday: { month: 7, day: 4 } } }));
    assert.equal(r.status, 200);
    const theo = db.people.find((p) => p.firstName === "Theo")!;
    assert.deepEqual(theo.organizations.map((o) => o.id), [BRIGHTWATER]);
    assert.deepEqual(theo.birthday, { month: 7, day: 4 });
  });

  test("deactivated, rotated and unknown links all look the same", async () => {
    const { invite, token } = await newInvite();
    await app.request(`/share-invites/${invite.id}/deactivate`, { method: "POST" });
    assert.equal((await app.request(`/public/forms/${token}`)).status, 404);
    assert.equal((await submit(token, { name: "A B" })).status, 404);
    await app.request(`/share-invites/${invite.id}/reactivate`, { method: "POST" });
    const rot = await (await app.request(`/share-invites/${invite.id}/rotate`, { method: "POST" })).json();
    assert.equal((await app.request(`/public/forms/${token}`)).status, 404, "old token dead after rotation");
    assert.equal((await app.request(`/public/forms/${rot.url.split("/f/")[1]}`)).status, 200);
    assert.equal((await app.request(`/public/forms/${generateToken()}`)).status, 404);
    assert.equal((await app.request(`/public/forms/not-a-token`)).status, 404);
  });

  test("individual links default to one response", async () => {
    const { token } = await newInvite({ kind: "individual", organizationId: null, greetingName: "Priya" });
    assert.equal((await submit(token, { name: "Priya Raman" })).status, 201);
    assert.equal((await submit(token, { name: "Someone Else" })).status, 410);
  });

  test("expired links stop accepting responses", async () => {
    const { token } = await newInvite({ expiresAt: new Date(Date.now() - 1000).toISOString() });
    assert.equal((await submit(token, { name: "A B" })).status, 404);
  });

  test("abuse controls: consent, bot check, honeypot, unknown fields, empty, rate limit", async () => {
    const { token } = await newInvite();
    assert.equal((await submit(token, { name: "A B" }, { consent: false })).status, 400);
    assert.equal((await submit(token, { name: "A B" }, { turnstileToken: "bad" })).status, 400);
    const hp = await submit(token, { name: "Bot" }, { website: "http://spam" });
    assert.equal(hp.status, 200);
    assert.equal(db.submissions.length, 0, "honeypot stores nothing");
    assert.equal((await submit(token, { favorite_password: "x" })).status, 400);
    assert.equal((await submit(token, { name: "   " })).status, 400);
    for (let i = 0; i < 20; i++) assert.equal((await submit(token, { name: `Person ${i}` }, {}, "9.9.9.9")).status, 201);
    assert.equal((await submit(token, { name: "Person 21" }, {}, "9.9.9.9")).status, 429);
    assert.equal((await submit(token, { name: "Other device" }, {}, "8.8.8.8")).status, 201);
  });

  test("every question key is accepted when enabled", async () => {
    const { token } = await newInvite({ questions: [...QUESTION_KEYS] });
    const answers = Object.fromEntries(QUESTION_KEYS.map((k) => [k, k === "birthday" ? { month: 1, day: 2, year: 1990 } : k === "contact" ? { method: "text", phone: "555-123-4567" } : `test ${k}`]));
    assert.equal((await submit(token, answers)).status, 201);
  });

  test("preferred contact: validates, keeps only fields for the chosen method", async () => {
    const { token } = await newInvite({ questions: ["name", "contact"] });
    assert.equal((await submit(token, { contact: { method: "fax" } })).status, 400);
    assert.equal((await submit(token, { contact: { method: "email", email: "not-an-email" } })).status, 400);
    assert.equal((await submit(token, { name: "Cam Lee", contact: { method: "email", email: "Cam@Example.com", phone: "555 222 3333" } })).status, 201);
    assert.deepEqual(db.submissions.at(-1)!.answers.contact, { method: "email", email: "cam@example.com" });
    assert.equal((await submit(token, { name: "Dee Park", contact: { method: "call_text", phone: "(555) 444-1212" } }, {}, "2.2.2.2")).status, 201);
    assert.deepEqual(db.submissions.at(-1)!.answers.contact, { method: "call_text", phone: "(555) 444-1212" });
    assert.equal((await submit(token, { contact: {} }, {}, "3.3.3.3")).status, 400, "an empty contact answer alone is an empty submission");
  });

  test("identical resubmission from the same device is stored once", async () => {
    const { token } = await newInvite();
    assert.equal((await submit(token, { name: "Eve Stone", drink: "Tea" })).status, 201);
    assert.equal((await submit(token, { name: "Eve Stone", drink: "Tea" })).status, 201);
    assert.equal(db.submissions.length, 1);
    assert.equal(notified, 1);
  });

  test("permanent link: one per account, never used up, can't be rotated", async () => {
    const a = await (await app.request("/share-invites/permanent", json({ fromName: "Nikki" }))).json();
    const b = await (await app.request("/share-invites/permanent", json({}))).json();
    assert.equal(a.invite.id, b.invite.id);
    assert.equal(a.url, b.url);
    assert.equal(a.invite.isPermanent, true);
    assert.equal(a.invite.maxUses, null);
    assert.ok(a.invite.questions.includes("contact"));
    const token = a.url.split("/f/")[1];
    for (let i = 0; i < 3; i++) assert.equal((await submit(token, { name: `Guest ${i}` }, {}, `7.7.7.${i}`)).status, 201);
    assert.equal((await app.request(`/public/forms/${token}`)).status, 200, "still open after many responses");
    assert.equal((await app.request(`/share-invites/${a.invite.id}/rotate`, json({}))).status, 409);
  });

  test("contact card: saved by the owner, served as a vCard from the same link", async () => {
    const { token } = await newInvite({ kind: "individual", organizationId: null, questions: ["name"] });
    assert.equal((await app.request(`/public/forms/${token}/contact-card`)).status, 404, "no card yet");
    const put = await app.request("/contact-card", { ...json({ fullName: "Test Person", phone: "555-010-0000", email: "test@example.test", helperUrl: "example.test/f/x" }), method: "PUT" });
    assert.equal(put.status, 200);
    assert.equal((await app.request("/contact-card", { ...json({ email: "bad" }), method: "PUT" })).status, 400);
    // A one-response link that has been used still serves the card.
    assert.equal((await submit(token, { name: "Fay Moss" })).status, 201);
    const r = await app.request(`/public/forms/${token}/contact-card`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-type") ?? "", /^text\/vcard/);
    assert.match(r.headers.get("content-disposition") ?? "", /Test-Person\.vcf/);
    const v = await r.text();
    assert.ok(v.startsWith("BEGIN:VCARD\r\nVERSION:3.0\r\n"));
    assert.ok(v.includes("FN:Test Person") && v.includes("N:Person;Test;;;") && v.includes("TEL;TYPE=CELL,VOICE:555-010-0000"));
    assert.ok(v.includes("item2.URL:https://example.test/f/x") && v.includes("item2.X-ABLabel:Test's Little Helper"));
    // Without a typed Little Helper link, the permanent QR link is used.
    await app.request("/contact-card", { ...json({ fullName: "Test Person", phone: "555-010-0000" }), method: "PUT" });
    const perm = await (await app.request("/share-invites/permanent", json({}))).json();
    assert.ok((await (await app.request(`/public/forms/${token}/contact-card`)).text()).replace(/\r\n /g, "").includes(`item2.URL:${perm.url}`));
    // Updating the card changes what the same link serves.
    await app.request("/contact-card", { ...json({ fullName: "Test Person", phone: "555-010-9999" }), method: "PUT" });
    assert.ok((await (await app.request(`/public/forms/${token}/contact-card`)).text()).includes("555-010-9999"));
  });
});
