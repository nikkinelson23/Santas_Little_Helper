/**
 * Checking It Twice API. Built by buildRemindersRouter() so tests can supply
 * their own auth and service; production mounts `reminders` from
 * src/server/routes/reminders.ts. Every query runs as the signed-in user
 * (RLS applies). Mounted under /api/v1.
 */
import { OpenAPIHono, createRoute } from "@hono/zod-openapi";
import type { Context, MiddlewareHandler } from "hono";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { ReminderActionError } from "./domain/actions";
import { IntegrationNotConnectedError } from "./domain/integrations";
import { CheckingItTwice, NotFoundError } from "./service";
import { remindersFor } from "./server";

type Env = { Variables: { supabase: SupabaseClient; accountId: string; userId: string } };
type Method = "get" | "post" | "patch" | "put" | "delete";
export type ServiceFactory = (c: Context<Env>) => CheckingItTwice;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM");
const id = z.string().min(1).max(100);
const section = z.enum(["people", "bring", "orders", "topics", "follow_ups", "occasions"]);
const priority = z.enum(["low", "normal", "high"]);

const S = {
  create: z.object({
    kind: z.enum(["follow_up", "custom", "thank_you"]),
    title: z.string().trim().min(1).max(200),
    dueOn: isoDate,
    dueTime: hhmm.nullish(),
    contactId: id.nullish(),
    officeId: id.nullish(),
    notes: z.string().max(2000).nullish(),
    leadDays: z.number().int().min(0).max(60).optional(),
    priority: priority.optional(),
  }),
  sourced: z.object({
    kind: z.enum(["follow_up", "thank_you", "planned_gift", "office_visit", "custom"]),
    title: z.string().trim().min(1).max(200),
    dueOn: isoDate,
    dueTime: hhmm.nullish(),
    contactId: id.nullish(),
    officeId: id.nullish(),
    notes: z.string().max(2000).nullish(),
    leadDays: z.number().int().min(0).max(60).optional(),
    priority: priority.optional(),
    source: z.enum(["appreciation", "voice", "visit_plan", "user"]),
    sourceId: z.string().min(1).max(200),
  }),
  resolve: z.object({ source: z.enum(["appreciation", "voice", "visit_plan", "user"]), kind: z.enum(["follow_up", "thank_you", "planned_gift", "office_visit", "custom"]), sourceId: z.string().min(1).max(200) }),
  complete: z.object({ note: z.string().max(2000).optional(), logInteraction: z.boolean().optional() }),
  reschedule: z
    .object({ dueOn: isoDate.optional(), snooze: z.enum(["later_today", "tomorrow", "this_weekend", "next_week", "in_a_month"]).optional(), dueTime: hhmm.nullish(), reason: z.string().max(500).optional() })
    .refine((v) => v.dueOn || v.snooze, "Give dueOn or snooze"),
  dismiss: z.object({ reason: z.string().max(500).optional() }),
  customize: z.object({ title: z.string().trim().min(1).max(200).optional(), notes: z.string().max(2000).nullish(), leadDays: z.number().int().min(0).max(60).optional(), priority: priority.optional(), dueTime: hhmm.nullish() }),
  policy: z.object({ id: z.string().optional(), scope: z.enum(["default", "office", "contact"]), contactId: id.nullish(), officeId: id.nullish(), everyDays: z.number().int().min(1).max(730), paused: z.boolean().default(false) }),
  checkIn: z.object({
    id: z.string().optional(),
    contactId: id.nullish(),
    officeId: id.nullish(),
    title: z.string().trim().min(1).max(200),
    cadence: z.discriminatedUnion("unit", [
      z.object({ unit: z.literal("day"), every: z.number().int().min(1).max(365) }),
      z.object({ unit: z.literal("week"), every: z.number().int().min(1).max(52), weekday: z.number().int().min(1).max(7).optional() }),
      z.object({ unit: z.literal("month"), every: z.number().int().min(1).max(24), dayOfMonth: z.number().int().min(1).max(31).optional() }),
    ]),
    startsOn: isoDate,
    endsOn: isoDate.nullish(),
    leadDays: z.number().int().min(0).max(60).default(0),
    active: z.boolean().default(true),
  }),
  plan: z.object({ visitOn: isoDate, officeIds: z.array(id).min(1).max(25), title: z.string().max(200).optional() }),
  planPatch: z.object({ visitOn: isoDate.optional(), officeIds: z.array(id).min(1).max(25).optional(), excludedContactIds: z.array(id).optional(), status: z.enum(["planned", "done", "cancelled"]).optional() }),
  checklistPatch: z.object({ officeId: id, key: z.string().min(1).max(300), section, checked: z.boolean().optional(), removed: z.boolean().optional() }),
  checklistAdd: z.object({ officeId: id, section, label: z.string().trim().min(1).max(200) }),
  order: z.object({ start: z.object({ lat: z.number(), lng: z.number() }).optional() }),
};

const anyJson = { content: { "application/json": { schema: z.any() } } };

export function buildRemindersRouter(auth: MiddlewareHandler, service: ServiceFactory = (c) => remindersFor(c.var.supabase)) {
  const app = new OpenAPIHono<Env>({
    defaultHook: (result, c) => {
      if (!result.success) return c.json({ error: "Invalid request", issues: result.error.issues }, 400);
    },
  });

  app.onError((err, c) => {
    if (err instanceof NotFoundError) return c.json({ error: err.message }, 404);
    if (err instanceof ReminderActionError) return c.json({ error: err.message }, 422);
    if (err instanceof IntegrationNotConnectedError) return c.json({ error: err.message, integration: err.integration }, 409);
    if (err instanceof z.ZodError) return c.json({ error: "Invalid request", issues: err.issues }, 400);
    if ("status" in err && typeof (err as { status: unknown }).status === "number") return c.json({ error: err.message }, (err as { status: 400 }).status);
    console.error(err);
    return c.json({ error: "Internal error" }, 500);
  });

  function route<B extends z.ZodType | undefined>(
    method: Method,
    path: string,
    summary: string,
    body: B,
    handler: (c: Context<Env>, svc: CheckingItTwice, input: B extends z.ZodType ? z.infer<B> : undefined) => Promise<Response>,
  ) {
    const def = createRoute({
      middleware: [auth] as const,
      method,
      path,
      tags: ["Checking It Twice"],
      summary,
      ...(body ? { request: { body: { content: { "application/json": { schema: body } }, required: true } } } : {}),
      responses: { 200: { description: "OK", ...anyJson }, 201: { description: "Created", ...anyJson } },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    app.openapi(def, (async (c: any) => handler(c, service(c), body ? c.req.valid("json") : undefined)) as any);
  }

  const acct = (c: Context<Env>) => c.var.accountId;
  const p = (c: Context<Env>, k: string) => c.req.param(k) as string;

  route("get", "/reminders/views", "Today, This Week, This Month and Upcoming", undefined, async (c, s) => c.json(await s.views(acct(c))));
  route("post", "/reminders", "Add a follow-up, thank-you or custom reminder", S.create, async (c, s, b) => c.json(await s.createReminder(acct(c), b), 201));
  route("post", "/reminders/sourced", "Create or update a reminder owned by another feature (idempotent)", S.sourced, async (c, s, b) => c.json(await s.upsertSourcedReminder(acct(c), b)));
  route("post", "/reminders/sourced/resolve", "Mark a sourced reminder done", S.resolve, async (c, s, b) => c.json(await s.resolveSourcedReminder(acct(c), b)));
  route("post", "/reminders/refresh", "Regenerate birthdays, occasions, reconnects and check-ins", undefined, async (c, s) => c.json(await s.refresh(acct(c))));
  route("get", "/reminders/{id}/history", "What happened to a reminder", undefined, async (c, s) => c.json(await s.history(acct(c), p(c, "id"))));
  route("post", "/reminders/{id}/complete", "Complete", S.complete, async (c, s, b) => c.json(await s.complete(acct(c), p(c, "id"), b)));
  route("post", "/reminders/{id}/reschedule", "Reschedule or snooze", S.reschedule, async (c, s, b) => c.json(await s.reschedule(acct(c), p(c, "id"), b)));
  route("post", "/reminders/{id}/dismiss", "Dismiss", S.dismiss, async (c, s, b) => c.json(await s.dismiss(acct(c), p(c, "id"), b)));
  route("post", "/reminders/{id}/reopen", "Reopen", undefined, async (c, s) => c.json(await s.reopen(acct(c), p(c, "id"))));
  route("patch", "/reminders/{id}", "Customize title, notes, lead time, priority or time", S.customize, async (c, s, b) => c.json(await s.customize(acct(c), p(c, "id"), b)));

  route("get", "/follow-up-policies", "Follow-up frequencies", undefined, async (c, s) => c.json(await s.listPolicies(acct(c))));
  route("put", "/follow-up-policies", "Set a default, office or person frequency", S.policy, async (c, s, b) => c.json(await s.setPolicy(acct(c), b)));
  route("delete", "/follow-up-policies/{id}", "Remove a frequency", undefined, async (c, s) => {
    await s.deletePolicy(acct(c), p(c, "id"));
    return c.json({ ok: true });
  });
  route("get", "/check-in-rules", "Recurring check-ins", undefined, async (c, s) => c.json(await s.listCheckInRules(acct(c))));
  route("put", "/check-in-rules", "Create or update a recurring check-in", S.checkIn, async (c, s, b) => c.json(await s.setCheckInRule(acct(c), b)));

  route("get", "/visit-plans", "Visit plans from a date (?from=YYYY-MM-DD)", undefined, async (c, s) => {
    const from = isoDate.parse(c.req.query("from") ?? (await s.views(acct(c))).date);
    return c.json(await s.listVisitPlans(acct(c), from));
  });
  route("post", "/visit-plans", "Plan a day of office visits", S.plan, async (c, s, b) => c.json(await s.createVisitPlan(acct(c), b), 201));
  route("get", "/visit-plans/{id}", "Visit plan with its checklist", undefined, async (c, s) => c.json(await s.getVisitChecklist(acct(c), p(c, "id"))));
  route("patch", "/visit-plans/{id}", "Change offices, date, people or status", S.planPatch, async (c, s, b) => c.json(await s.updateVisitPlan(acct(c), p(c, "id"), b)));
  route("patch", "/visit-plans/{id}/checklist", "Check off or remove a checklist item", S.checklistPatch, async (c, s, b) => {
    await s.setChecklistItem(acct(c), p(c, "id"), b);
    return c.json(await s.getVisitChecklist(acct(c), p(c, "id")));
  });
  route("post", "/visit-plans/{id}/checklist", "Add your own checklist item", S.checklistAdd, async (c, s, b) => c.json({ key: await s.addChecklistItem(acct(c), p(c, "id"), b) }, 201));
  route("post", "/visit-plans/{id}/suggest-order", "Suggest stop order by straight-line distance (not a driving route)", S.order, async (c, s, b) => c.json(await s.suggestStopOrder(acct(c), p(c, "id"), b.start)));

  route("get", "/briefings/daily", "Daily relationship briefing from your own records", undefined, async (c, s) => c.json(await s.dailyBriefing(acct(c))));
  route("get", "/notifications/planned", "Which reminders would notify today (in-app only until push is connected)", undefined, async (c, s) => c.json(await s.plannedNotifications(acct(c))));
  route("get", "/integrations", "Calendar, push and route integrations status", undefined, async (c, s) => c.json(await s.integrations(acct(c))));

  return app;
}
