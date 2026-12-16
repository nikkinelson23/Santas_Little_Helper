/**
 * Share-form API.
 *
 *   Public (no login, mounted outside the auth middleware):
 *     GET  /public/forms/:token                 form config a respondent may see
 *     POST /public/forms/:token/submissions     submit answers
 *     GET  /public/forms/:token/contact-card    the owner's vCard ("Add to my contacts")
 *
 *   Owner (signed in, RLS applies):
 *     GET    /share-invites                     list
 *     POST   /share-invites                     create (returns the link once, plus on demand later)
 *     GET    /share-invites/:id                 detail
 *     PATCH  /share-invites/:id                 edit questions, wording, expiry, max uses
 *     GET    /share-invites/:id/link            the share URL (QR is drawn client-side)
 *     POST   /share-invites/:id/deactivate      stop accepting responses immediately
 *     POST   /share-invites/:id/reactivate
 *     POST   /share-invites/:id/rotate          new link; the old one stops working (not for the permanent link)
 *     POST   /share-invites/permanent           get or create the one permanent, reusable QR link
 *     GET    /contact-card                      the owner's public contact card
 *     PUT    /contact-card                      save it (the QR never changes)
 *     GET    /share-options                     offices and contacts for the pickers
 *     GET    /share-submissions?status=pending  inbox
 *     GET    /share-submissions/:id             answers + suggested contact and office matches
 *     POST   /share-submissions/:id/approve     create or update a contact
 *     POST   /share-submissions/:id/discard
 */
import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  answersSchemaFor, inviteSettingsSchema, isEmptySubmission, parseName, submissionBodySchema,
  QUESTION_KEYS, QUESTIONS, DEFAULT_HEADING, DEFAULT_INTRO, type Answers,
} from "@/lib/share-forms/questions";
import { findDuplicateSubmissions, rankPersonMatches, suggestOrganization } from "@/lib/share-forms/matching";
import { isWellFormedToken } from "@/server/share-forms/tokens";
import { buildVCard, vcardFilename } from "@/lib/share-forms/vcard";
import type { ShareFormsDeps } from "@/server/share-forms/types";

const MAX_BODY_BYTES = 24 * 1024;

function publicHeaders(c: Context) {
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer"); // the token is in the URL
  c.header("X-Robots-Tag", "noindex, nofollow");
}

function clientIp(c: Context): string {
  // Vercel sets x-forwarded-for; the first entry is the client.
  return (c.req.header("x-forwarded-for") ?? "").split(",")[0].trim() || c.req.header("x-real-ip") || "unknown";
}

// ---------------------------------------------------------------------------
// Public
// ---------------------------------------------------------------------------

export function publicShareFormRoutes(depsOrFactory: ShareFormsDeps | ((c: Context) => ShareFormsDeps)) {
  const app = new Hono();
  const get = typeof depsOrFactory === "function" ? depsOrFactory : () => depsOrFactory;

  app.get("/public/forms/:token", async (c) => {
    publicHeaders(c);
    const deps = get(c);
    const token = c.req.param("token");
    if (!isWellFormedToken(token)) return c.json({ state: "inactive" }, 404);
    const form = await deps.db.publicForm(deps.hashToken(token));
    // Missing and deactivated links look identical, so tokens can't be probed.
    if (form.state === "not_found" || form.state === "inactive") return c.json({ state: "inactive" }, 404);
    if (form.state === "used") return c.json({ state: "used" }, 410);
    return c.json(form);
  });

  app.get("/public/forms/:token/contact-card", async (c) => {
    publicHeaders(c);
    const deps = get(c);
    const token = c.req.param("token");
    if (!isWellFormedToken(token)) return c.json({ error: "not_found" }, 404);
    const card = await deps.db.publicContactCard(deps.hashToken(token));
    if (!card) return c.json({ error: "not_found" }, 404);
    // No Little Helper link typed in? Use the permanent QR link, or else the link they just used.
    if (!card.helperUrl) {
      const sealed = await deps.db.permanentSealedTokenFor(deps.hashToken(token)).catch(() => null);
      card.helperUrl = deps.shareUrl(sealed ? deps.unsealToken(sealed) : token);
    }
    const name = vcardFilename(card.fullName);
    c.header("Content-Type", "text/vcard; charset=utf-8");
    c.header("Content-Disposition", `attachment; filename="${name.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`);
    return c.body(buildVCard(card));
  });

  app.post("/public/forms/:token/submissions", async (c) => {
    publicHeaders(c);
    const deps = get(c);
    const token = c.req.param("token");
    if (!isWellFormedToken(token)) return c.json({ error: "inactive" }, 404);

    const len = Number(c.req.header("content-length") ?? "0");
    if (len > MAX_BODY_BYTES) return c.json({ error: "too_large" }, 413);
    const raw = await c.req.text();
    if (raw.length > MAX_BODY_BYTES) return c.json({ error: "too_large" }, 413);

    let json: unknown;
    try { json = JSON.parse(raw); } catch { return c.json({ error: "invalid" }, 400); }
    const body = submissionBodySchema.safeParse(json);
    if (!body.success) {
      // Honeypot hit: pretend success so bots learn nothing.
      if ((json as { website?: string })?.website) return c.json({ ok: true });
      return c.json({ error: "invalid", issues: body.error.issues.map((i) => i.message) }, 400);
    }

    const ip = clientIp(c);
    if (!(await deps.verifyTurnstile(body.data.turnstileToken, ip))) return c.json({ error: "bot_check_failed" }, 400);

    const tokenHash = deps.hashToken(token);
    const form = await deps.db.publicForm(tokenHash);
    if (form.state !== "open") return c.json({ error: form.state === "used" ? "used" : "inactive" }, form.state === "used" ? 410 : 404);

    const parsed = answersSchemaFor(form.questions ?? []).safeParse(body.data.answers);
    if (!parsed.success) return c.json({ error: "invalid", issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) }, 400);
    const answers = Object.fromEntries(Object.entries(parsed.data).filter(([, v]) => v !== undefined && v !== "")) as Answers;
    if (isEmptySubmission(answers)) return c.json({ error: "empty" }, 400);

    const { result, inviteLabel, accountId } = await deps.db.submit(tokenHash, answers, deps.hashIp(ip));
    switch (result) {
      case "duplicate": return c.json({ ok: true }, 201); // same answers already received from this device
      case "ok":
        await deps.notifyOwner({ accountId, inviteLabel }).catch(() => undefined); // never fail the respondent
        return c.json({ ok: true }, 201);
      case "rate_limited": return c.json({ error: "rate_limited" }, 429);
      case "used": return c.json({ error: "used" }, 410);
      case "invalid": return c.json({ error: "invalid" }, 400);
      default: return c.json({ error: "inactive" }, 404);
    }
  });

  return app;
}

// ---------------------------------------------------------------------------
// Owner
// ---------------------------------------------------------------------------

const createInviteSchema = inviteSettingsSchema.extend({
  kind: z.enum(["individual", "office"]),
  label: z.string().trim().min(1).max(120),
  organizationId: z.string().uuid().nullish(),
  personId: z.string().uuid().nullish(),
  greetingName: z.string().trim().max(60).nullish(),
  fromName: z.string().trim().max(60).default(""),
  showOfficeName: z.boolean().default(true),
  expiresAt: z.string().datetime().nullish(),
  maxUses: z.number().int().positive().max(10000).nullish(),
}).superRefine((v, ctx) => {
  if (v.kind === "office" && !v.organizationId) ctx.addIssue({ code: "custom", path: ["organizationId"], message: "Pick the office this link is for" });
});

const patchInviteSchema = z.object({
  label: z.string().trim().min(1).max(120).optional(),
  heading: z.string().trim().max(120).optional(),
  intro: z.string().trim().max(600).optional(),
  greetingName: z.string().trim().max(60).nullable().optional(),
  fromName: z.string().trim().max(60).optional(),
  showOfficeName: z.boolean().optional(),
  questions: z.array(z.enum(QUESTION_KEYS)).min(1).optional(),
  expiresAt: z.string().datetime().nullable().optional(),
  maxUses: z.number().int().positive().max(10000).nullable().optional(),
}).strict();

const approveSchema = z.object({
  action: z.enum(["create", "update"]),
  personId: z.string().uuid().nullish(),
  organizationId: z.string().uuid().nullish(),
  fields: z.partialRecord(z.enum(QUESTION_KEYS), z.enum(["add", "replace", "skip"])),
  values: z.record(z.string(), z.unknown()),
  allowDuplicate: z.boolean().default(false),
}).superRefine((v, ctx) => {
  if (v.action === "update" && !v.personId) ctx.addIssue({ code: "custom", path: ["personId"], message: "Choose the contact to update" });
});

const text = (max: number) => z.string().trim().max(max).default("");
const contactCardSchema = z.object({
  fullName: text(120),
  organization: text(160),
  title: text(120),
  phone: text(40).refine((v) => v === "" || v.replace(/\D/g, "").length >= 7, "Check the phone number"),
  email: text(254).refine((v) => v === "" || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v), "Check the email address"),
  website: text(500),
  helperUrl: text(500),
  note: text(500),
  enabled: z.boolean().default(true),
});

/** Pass deps, or a per-request factory (the owner's Supabase client differs per request). */
export function ownerShareFormRoutes(depsOrFactory: ShareFormsDeps | ((c: Context) => ShareFormsDeps)) {
  const app = new Hono();
  const get = typeof depsOrFactory === "function" ? depsOrFactory : () => depsOrFactory;

  app.get("/share-invites", async (c) => c.json({ invites: await get(c).db.listInvites() }));

  app.post("/share-invites", async (c) => {
    const deps = get(c), { db } = deps;
    const body = createInviteSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid", issues: body.error.issues }, 400);
    const token = deps.generateToken();
    const invite = await db.createInvite({
      kind: body.data.kind, label: body.data.label,
      organizationId: body.data.organizationId ?? null, personId: body.data.personId ?? null,
      greetingName: body.data.greetingName ?? null, fromName: body.data.fromName, showOfficeName: body.data.showOfficeName,
      heading: body.data.heading, intro: body.data.intro, questions: body.data.questions,
      // Individual links default to one response; office links stay open until deactivated.
      maxUses: body.data.maxUses ?? (body.data.kind === "individual" ? 1 : null),
      expiresAt: body.data.expiresAt ?? null,
      tokenHash: deps.hashToken(token), tokenSealed: deps.sealToken(token),
    });
    return c.json({ invite, url: deps.shareUrl(token) }, 201);
  });

  app.post("/share-invites/permanent", async (c) => {
    const deps = get(c), { db } = deps;
    const body = (await c.req.json().catch(() => ({}))) as { fromName?: unknown };
    const existing = (await db.listInvites()).find((i) => i.isPermanent);
    if (existing) {
      const sealed = await db.getSealedToken(existing.id);
      return c.json({ invite: existing, url: sealed ? deps.shareUrl(deps.unsealToken(sealed)) : null });
    }
    const token = deps.generateToken();
    const invite = await db.createInvite({
      kind: "individual", label: "Permanent QR code", organizationId: null, personId: null, greetingName: null,
      fromName: typeof body.fromName === "string" ? body.fromName.trim().slice(0, 60) : "", showOfficeName: false,
      heading: DEFAULT_HEADING, intro: DEFAULT_INTRO, questions: QUESTIONS.filter((q) => q.defaultOn).map((q) => q.key),
      maxUses: null, expiresAt: null, tokenHash: deps.hashToken(token), tokenSealed: deps.sealToken(token), isPermanent: true,
    });
    return c.json({ invite, url: deps.shareUrl(token) }, 201);
  });

  app.get("/contact-card", async (c) => c.json({ card: await get(c).db.getContactCard() }));

  app.put("/contact-card", async (c) => {
    const body = contactCardSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: body.error.issues[0]?.message ?? "invalid", issues: body.error.issues }, 400);
    return c.json({ card: await get(c).db.saveContactCard(body.data) });
  });

  app.get("/share-invites/:id", async (c) => {
    const deps = get(c), { db } = deps;
    const invite = await db.getInvite(c.req.param("id"));
    return invite ? c.json({ invite }) : c.json({ error: "not_found" }, 404);
  });

  app.patch("/share-invites/:id", async (c) => {
    const deps = get(c), { db } = deps;
    const body = patchInviteSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid", issues: body.error.issues }, 400);
    const patch = { ...body.data, questions: body.data.questions && QUESTION_KEYS.filter((k) => body.data.questions!.includes(k)) };
    const invite = await db.updateInvite(c.req.param("id"), patch);
    return invite ? c.json({ invite }) : c.json({ error: "not_found" }, 404);
  });

  app.get("/share-invites/:id/link", async (c) => {
    const deps = get(c), { db } = deps;
    c.header("Cache-Control", "no-store");
    const sealed = await db.getSealedToken(c.req.param("id"));
    return sealed ? c.json({ url: deps.shareUrl(deps.unsealToken(sealed)) }) : c.json({ error: "not_found" }, 404);
  });

  app.post("/share-invites/:id/deactivate", async (c) => {
    const deps = get(c), { db } = deps;
    const invite = await db.updateInvite(c.req.param("id"), { status: "deactivated" });
    return invite ? c.json({ invite }) : c.json({ error: "not_found" }, 404);
  });

  app.post("/share-invites/:id/reactivate", async (c) => {
    const deps = get(c), { db } = deps;
    const invite = await db.updateInvite(c.req.param("id"), { status: "active" });
    return invite ? c.json({ invite }) : c.json({ error: "not_found" }, 404);
  });

  app.post("/share-invites/:id/rotate", async (c) => {
    const deps = get(c), { db } = deps;
    const current = await db.getInvite(c.req.param("id"));
    if (current?.isPermanent) return c.json({ error: "The permanent QR code keeps its link so printed copies never stop working. Switch it off instead if you need to." }, 409);
    const token = deps.generateToken();
    const ok = await db.rotateToken(c.req.param("id"), deps.hashToken(token), deps.sealToken(token));
    return ok ? c.json({ url: deps.shareUrl(token) }) : c.json({ error: "not_found" }, 404);
  });

  app.get("/share-options", async (c) => c.json(await get(c).db.pickers()));

  app.get("/share-submissions", async (c) => {
    const deps = get(c), { db } = deps;
    const s = c.req.query("status") ?? "pending";
    const status = (["pending", "approved", "discarded", "all"] as const).find((x) => x === s) ?? "pending";
    return c.json({ submissions: await db.listSubmissions(status) });
  });

  app.get("/share-submissions/:id", async (c) => {
    const deps = get(c), { db } = deps;
    const sub = await db.getSubmission(c.req.param("id"));
    if (!sub) return c.json({ error: "not_found" }, 404);
    const invite = await db.getInvite(sub.inviteId);
    const ctx = { kind: invite?.kind ?? "individual", organizationId: invite?.organizationId, personId: invite?.personId } as const;
    const { people, organizations } = await db.matchCandidates(sub.answers, ctx);
    const pending = sub.status === "pending" ? await db.listSubmissions("pending") : [];
    const matches = rankPersonMatches(sub.answers, ctx, people);
    const snapshots = (await Promise.all(matches.map((m) => db.personSnapshot(m.personId)))).filter(Boolean);
    return c.json({
      submission: sub,
      invite: invite && { id: invite.id, label: invite.label, kind: invite.kind, organizationId: invite.organizationId },
      parsedName: parseName(sub.answers.name),
      matches,
      snapshots,
      organization: suggestOrganization(sub.answers, ctx, organizations),
      duplicateSubmissions: findDuplicateSubmissions(sub, pending),
    });
  });

  app.post("/share-submissions/:id/approve", async (c) => {
    const deps = get(c), { db } = deps;
    const body = approveSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid", issues: body.error.issues }, 400);
    const r = await db.approve({ submissionId: c.req.param("id"), ...body.data });
    if (r.ok) return c.json({ personId: r.personId });
    const status = { possible_duplicate: 409, already_reviewed: 409, not_found: 404, invalid: 400 }[r.code] as 409 | 404 | 400;
    return c.json({ error: r.code }, status);
  });

  app.post("/share-submissions/:id/discard", async (c) =>
    (await get(c).db.discard(c.req.param("id"))) ? c.json({ ok: true }) : c.json({ error: "not_found" }, 404));

  return app;
}
