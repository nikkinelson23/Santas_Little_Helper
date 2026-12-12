import 'server-only'
/**
 * Little Surprises (gift ideas, appreciation history) and Making Spirits Bright (thoughtful
 * gestures). All amounts are integer cents. Every route runs as the signed-in user (RLS).
 */
import { OpenAPIHono, createRoute } from '@hono/zod-openapi'
import type { MiddlewareHandler } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import {
  BudgetInput,
  GESTURE_KINDS,
  GestureInput,
  GesturePatch,
  GiftIdeaInput,
  GiftIdeaStatus,
  PlanInput,
  PlanItemInput,
  PolicyInput,
  Recipient,
  SuggestionRequest,
} from '@/lib/appreciation/types'
import { claudeSuggestionsLlm, suggestGestures, type JsonLlm } from '@/server/ai/gesture-suggestions'
import { supabaseDirectory } from '@/server/appreciation/directory'
import { supabasePhotoStorage, type ReminderSink } from '@/server/appreciation/ports'
import { DbError, NotFoundError } from '@/server/appreciation/repository'
import { AppreciationService, PolicyBlockedError, ValidationError } from '@/server/appreciation/service'
import { serverEnv } from '@/lib/env.server'
import { requireUser, type AppEnv, type AuthedVariables } from '../context'

type Ctx = { var: AuthedVariables }

export interface AppreciationRouterOptions {
  /** Auth middleware that sets c.var.supabase/userId/accountId. Defaults to requireUser. */
  auth?: MiddlewareHandler<AppEnv>
  /** Null when AI is not configured. Defaults to Claude when ANTHROPIC_API_KEY is set. */
  llm?: (c: Ctx) => JsonLlm | null
  /** Wire the reminders feature here once it ships; until then reminders report not connected. */
  reminders?: (c: Ctx) => ReminderSink | undefined
  /** Today's date for the user (YYYY-MM-DD). Defaults to the profile's time zone. */
  today?: (c: Ctx) => Promise<string> | string
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const uuid = z.string().uuid()
const IdParam = z.object({ id: uuid })
const Any = z.any()
const ok = (description = 'OK') => ({ description, content: { 'application/json': { schema: Any } } })
const json = <S extends z.ZodType>(schema: S) => ({ body: { required: true, content: { 'application/json': { schema } } } })

const ListQuery = z.object({
  personId: uuid.optional(),
  organizationId: uuid.optional(),
  kind: z.enum(GESTURE_KINDS).optional(),
  status: z.enum(['planned', 'done', 'cancelled']).optional(),
  direction: z.enum(['given', 'received']).optional(),
  planId: uuid.optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  q: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  offset: z.coerce.number().int().min(0).optional(),
})

const CheckBody = z.object({
  kind: z.enum(GESTURE_KINDS),
  title: z.string().min(1).max(200),
  description: z.string().max(4000).optional(),
  costCents: z.number().int().nonnegative().optional(),
  currency: z.string().length(3).default('USD'),
  recipients: z.array(Recipient).max(50).default([]),
  occasionLabel: z.string().max(200).optional(),
  occurredOn: isoDate.optional(),
  plannedFor: isoDate.optional(),
  excludeId: uuid.optional(),
})

const CompleteBody = z.object({
  occurredOn: isoDate.optional(),
  costCents: z.number().int().nonnegative().optional(),
  recipientResponse: z.string().max(4000).optional(),
  notes: z.string().max(8000).optional(),
})

const UseIdeaBody = z.object({
  kind: z.enum(GESTURE_KINDS),
  status: z.enum(['planned', 'done']).default('done'),
  occurredOn: isoDate.optional(),
  plannedFor: isoDate.optional(),
  costCents: z.number().int().nonnegative().optional(),
  recipients: z.array(Recipient).max(50).optional(),
  overridePolicy: z.boolean().default(false),
})

const IdeaPatch = z.object({
  personId: uuid.optional(),
  organizationId: uuid.optional(),
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(4000).optional(),
  url: z.string().url().max(2000).optional(),
  estCostCents: z.number().int().nonnegative().optional(),
  occasionLabel: z.string().max(200).optional(),
  notes: z.string().max(8000).optional(),
  status: GiftIdeaStatus.optional(),
})

const PlanPatch = z.object({
  title: z.string().min(1).max(200).optional(),
  plannedFor: isoDate.nullable().optional(),
  budgetCents: z.number().int().nonnegative().nullable().optional(),
  notes: z.string().max(8000).nullable().optional(),
  status: z.enum(['draft', 'active', 'completed', 'cancelled']).optional(),
})

const PhotoBody = z.object({ path: z.string().max(400), contentType: z.string(), caption: z.string().max(500).optional() })

async function profileToday(c: Ctx): Promise<string> {
  const { data } = await c.var.supabase.from('profiles').select('time_zone').eq('id', c.var.userId).maybeSingle()
  const tz = (data as { time_zone?: string } | null)?.time_zone || 'UTC'
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
  } catch {
    return new Date().toISOString().slice(0, 10)
  }
}

export function appreciationRouter(opts: AppreciationRouterOptions = {}) {
  const app = new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (!result.success) return c.json({ error: 'invalid_request', issues: result.error.issues }, 400)
    },
  })
  const auth = opts.auth ?? requireUser
  const llmFor = opts.llm ?? ((c: Ctx) => (serverEnv.ANTHROPIC_API_KEY ? claudeSuggestionsLlm(c.var.supabase, c.var.accountId, c.var.userId) : null))

  // Built once per request after auth, so every handler shares it.
  const services = new WeakMap<object, AppreciationService>()
  async function svc(c: Ctx): Promise<AppreciationService> {
    let s = services.get(c)
    if (!s) {
      const today = await (opts.today ?? profileToday)(c)
      s = new AppreciationService({
        supabase: c.var.supabase,
        accountId: c.var.accountId,
        directory: supabaseDirectory(c.var.supabase),
        storage: supabasePhotoStorage(c.var.supabase),
        reminders: opts.reminders?.(c),
        today: () => today,
      })
      services.set(c, s)
    }
    return s
  }

  app.onError((err, c) => {
    if (err instanceof z.ZodError) return c.json({ error: 'invalid_request', issues: err.issues }, 400)
    if (err instanceof ValidationError) return c.json({ error: 'invalid_request', message: err.message }, 400)
    if (err instanceof NotFoundError) return c.json({ error: 'not_found', message: err.message }, 404)
    if (err instanceof PolicyBlockedError) return c.json({ error: 'policy_blocked', message: err.message, policyFindings: err.findings }, 409)
    if (err instanceof HTTPException) return c.json({ error: err.message }, err.status)
    if (err instanceof DbError) console.error('appreciation db error', err.message)
    else console.error('appreciation error', err)
    return c.json({ error: 'internal_error' }, 500)
  })

  // A compact registration helper: one OpenAPI route per endpoint, auth on each.
  type Method = 'get' | 'post' | 'put' | 'patch' | 'delete'
  function route(
    method: Method,
    path: string,
    summary: string,
    request: Record<string, unknown>,
    handler: (c: any) => Promise<Response>,
    status: 200 | 201 | 204 = 200,
  ) {
    app.openapi(
      createRoute({
        middleware: [auth] as const,
        method,
        path: `/appreciation${path}`,
        tags: ['Appreciation'],
        summary,
        request: request as never,
        responses: { [status]: status === 204 ? { description: 'Done' } : ok(), 400: ok('Invalid request'), 404: ok('Not found') } as never,
      }),
      handler as never,
    )
  }

  route('get', '/capabilities', 'What is connected: AI, contact profiles, reminders, photo storage', {}, async (c) => {
    const s = await svc(c)
    return c.json({
      ai: llmFor(c) ? 'configured' : 'not_configured',
      contacts: s.directory.connected ? 'connected' : 'not_connected',
      reminders: s.reminders.connected ? 'connected' : 'not_connected',
      photoStorage: s.storage.connected ? 'connected' : 'not_connected',
    }, 200)
  })

  // ------------------------------------------------------------ gestures
  route('get', '/gestures', 'List thoughtful gestures (appreciation history)', { query: ListQuery }, async (c) =>
    c.json({ gestures: await (await svc(c)).repo.listGestures(c.req.valid('query')) }, 200))
  route('post', '/gestures/check', 'Preview repeat, gift policy and budget notes without saving', json(CheckBody), async (c) => {
    const s = await svc(c)
    const b = c.req.valid('json')
    const [checks, budgets] = await Promise.all([s.check(b, b.excludeId), s.budgetImpact(b)])
    return c.json({ ...checks, budgets }, 200)
  })
  route('post', '/gestures', 'Record a gesture (409 when a blocking gift policy applies)', json(GestureInput), async (c) =>
    c.json(await (await svc(c)).createGesture(c.req.valid('json')), 201), 201)
  route('get', '/gestures/{id}', 'Get a gesture', { params: IdParam }, async (c) =>
    c.json({ gesture: await (await svc(c)).getGesture(c.req.valid('param').id) }, 200))
  route('patch', '/gestures/{id}', 'Update a gesture', { params: IdParam, ...json(GesturePatch) }, async (c) =>
    c.json(await (await svc(c)).updateGesture(c.req.valid('param').id, c.req.valid('json')), 200))
  route('post', '/gestures/{id}/complete', 'Mark a planned gesture done', { params: IdParam, ...json(CompleteBody) }, async (c) =>
    c.json(await (await svc(c)).completeGesture(c.req.valid('param').id, c.req.valid('json')), 200))
  route('delete', '/gestures/{id}', 'Delete a gesture', { params: IdParam }, async (c) => {
    await (await svc(c)).deleteGesture(c.req.valid('param').id)
    return c.body(null, 204)
  }, 204)
  route('post', '/gestures/{id}/photos', 'Attach a photo uploaded via /files/upload-url (bucket photos, folder gifts)', { params: IdParam, ...json(PhotoBody) }, async (c) => {
    const b = c.req.valid('json')
    return c.json({ photo: await (await svc(c)).attachPhoto(c.req.valid('param').id, b.path, b.contentType, b.caption) }, 201)
  }, 201)
  route('delete', '/gestures/{id}/photos/{photoId}', 'Remove a photo', { params: z.object({ id: uuid, photoId: uuid }) }, async (c) => {
    const p = c.req.valid('param')
    await (await svc(c)).removePhoto(p.id, p.photoId)
    return c.body(null, 204)
  }, 204)

  // ---------------------------------------------------------- gift ideas
  route('get', '/gift-ideas', 'List saved gift ideas', { query: z.object({ personId: uuid.optional(), organizationId: uuid.optional(), status: GiftIdeaStatus.optional(), includeArchived: z.enum(['true', 'false']).optional() }) }, async (c) => {
    const q = c.req.valid('query')
    return c.json({ giftIdeas: await (await svc(c)).repo.listIdeas({ ...q, includeArchived: q.includeArchived === 'true' }) }, 200)
  })
  route('post', '/gift-ideas', 'Save a gift idea', json(GiftIdeaInput), async (c) =>
    c.json(await (await svc(c)).createIdea(c.req.valid('json')), 201), 201)
  route('patch', '/gift-ideas/{id}', 'Update a gift idea', { params: IdParam, ...json(IdeaPatch) }, async (c) =>
    c.json({ idea: await (await svc(c)).updateIdea(c.req.valid('param').id, c.req.valid('json')) }, 200))
  route('delete', '/gift-ideas/{id}', 'Delete a gift idea', { params: IdParam }, async (c) => {
    if (!(await (await svc(c)).repo.deleteIdea(c.req.valid('param').id))) throw new NotFoundError('gift idea')
    return c.body(null, 204)
  }, 204)
  route('post', '/gift-ideas/{id}/use', 'Turn a gift idea into a planned or done gesture', { params: IdParam, ...json(UseIdeaBody) }, async (c) =>
    c.json(await (await svc(c)).useIdea(c.req.valid('param').id, c.req.valid('json')), 201), 201)

  // ------------------------------------------------------------- budgets
  route('get', '/budgets', 'List optional spending budgets', {}, async (c) => c.json({ budgets: await (await svc(c)).repo.listBudgets() }, 200))
  route('get', '/budgets/status', 'Spent, planned and remaining for each active budget', {}, async (c) => c.json({ budgets: await (await svc(c)).budgetStatuses() }, 200))
  route('post', '/budgets', 'Create a budget', json(BudgetInput), async (c) => c.json({ budget: await (await svc(c)).repo.insertBudget(c.req.valid('json')) }, 201), 201)
  route('put', '/budgets/{id}', 'Replace a budget', { params: IdParam, ...json(BudgetInput) }, async (c) => {
    const b = await (await svc(c)).repo.updateBudget(c.req.valid('param').id, c.req.valid('json'))
    if (!b) throw new NotFoundError('budget')
    return c.json({ budget: b }, 200)
  })
  route('delete', '/budgets/{id}', 'Delete a budget', { params: IdParam }, async (c) => {
    if (!(await (await svc(c)).repo.deleteBudget(c.req.valid('param').id))) throw new NotFoundError('budget')
    return c.body(null, 204)
  }, 204)

  // ------------------------------------------------------------ policies
  route('get', '/policies', 'List gift policies and spending limits', {}, async (c) => c.json({ policies: await (await svc(c)).repo.listPolicies() }, 200))
  route('post', '/policies', 'Create a gift policy', json(PolicyInput), async (c) => c.json({ policy: await (await svc(c)).repo.insertPolicy(c.req.valid('json')) }, 201), 201)
  route('put', '/policies/{id}', 'Replace a gift policy', { params: IdParam, ...json(PolicyInput) }, async (c) => {
    const p = await (await svc(c)).repo.updatePolicy(c.req.valid('param').id, c.req.valid('json'))
    if (!p) throw new NotFoundError('policy')
    return c.json({ policy: p }, 200)
  })
  route('delete', '/policies/{id}', 'Delete a gift policy', { params: IdParam }, async (c) => {
    if (!(await (await svc(c)).repo.deletePolicy(c.req.valid('param').id))) throw new NotFoundError('policy')
    return c.body(null, 204)
  }, 204)

  // --------------------------------------------------------------- plans
  route('get', '/plans', 'List appreciation plans', {}, async (c) => c.json({ plans: await (await svc(c)).repo.listPlans() }, 200))
  route('post', '/plans', 'Plan gestures for several people or offices at once', json(PlanInput), async (c) =>
    c.json(await (await svc(c)).createPlan(c.req.valid('json')), 201), 201)
  route('get', '/plans/{id}', 'Get a plan with its items', { params: IdParam }, async (c) => c.json({ plan: await (await svc(c)).getPlan(c.req.valid('param').id) }, 200))
  route('patch', '/plans/{id}', 'Update a plan', { params: IdParam, ...json(PlanPatch) }, async (c) => {
    const s = await svc(c)
    const id = c.req.valid('param').id
    if (!(await s.repo.updatePlan(id, c.req.valid('json')))) throw new NotFoundError('plan')
    return c.json({ plan: await s.getPlan(id) }, 200)
  })
  route('delete', '/plans/{id}', 'Delete a plan (done items stay in history)', { params: IdParam }, async (c) => {
    if (!(await (await svc(c)).repo.deletePlan(c.req.valid('param').id))) throw new NotFoundError('plan')
    return c.body(null, 204)
  }, 204)
  route('post', '/plans/{id}/items', 'Add an item to a plan', { params: IdParam, ...json(PlanItemInput) }, async (c) =>
    c.json(await (await svc(c)).addPlanItem(c.req.valid('param').id, c.req.valid('json')), 201), 201)

  // ------------------------------------------------------------- spending
  route('get', '/spending', 'Simple appreciation spending summary (JSON or CSV)', { query: z.object({ from: isoDate.optional(), to: isoDate.optional(), currency: z.string().length(3).default('USD'), format: z.enum(['json', 'csv']).default('json') }) }, async (c) => {
    const s = await svc(c)
    const year = s.today().slice(0, 4)
    const q = c.req.valid('query')
    const from = q.from ?? `${year}-01-01`
    const to = q.to ?? `${year}-12-31`
    if (q.format === 'csv') {
      c.header('Content-Type', 'text/csv; charset=utf-8')
      c.header('Content-Disposition', `attachment; filename="appreciation-${from}-to-${to}.csv"`)
      return c.body(await s.reportCsv(from, to), 200)
    }
    return c.json({ spending: await s.report(from, to, q.currency.toUpperCase()) }, 200)
  })

  // ---------------------------------------------------------- suggestions
  route('post', '/suggestions', 'Thoughtful gesture ideas grounded in saved preferences, occasions, history and budget', json(SuggestionRequest), async (c) =>
    c.json(await suggestGestures(await svc(c), llmFor(c), c.req.valid('json')), 200))

  // ------------------------------------------------------------ summaries
  route('get', '/people/{id}/summary', 'Recent gestures and open gift ideas for a person (for briefings)', { params: IdParam }, async (c) =>
    c.json(await (await svc(c)).summary({ personId: c.req.valid('param').id }), 200))
  route('get', '/organizations/{id}/summary', 'Recent gestures and open gift ideas for an office (for briefings)', { params: IdParam }, async (c) =>
    c.json(await (await svc(c)).summary({ organizationId: c.req.valid('param').id }), 200))

  return app
}

export const appreciation = appreciationRouter()
