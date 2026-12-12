import 'server-only'
import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi'
import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { requireUser, type AppEnv } from '../context'
import { assertAiQuota, getAnthropic, recordAiUsage } from '../ai/client'
import { ClaudeLlmClient, defaultModelConfig } from '../ai/llm'
import { SupabaseReader, SupabaseVoiceNoteRepo, SupabaseWriter } from '../ai/adapters/supabase'
import { todayIn } from '../ai/dates'
import { generateBriefing } from '../ai/briefing'
import { SubjectNotFoundError } from '../ai/facts'
import { search } from '../ai/search'
import { ApplyError } from '../ai/voice/apply'
import { processVoiceNote, refreshReview, saveVoiceNote } from '../ai/voice/pipeline'
import { serverEnv } from '@/lib/env.server'

// Santa's Notebook (typed or dictated notes), pre-visit briefings and natural-language search.
// Works with no paid services: dictation runs in the browser, and without ANTHROPIC_API_KEY
// (or with AI turned off in Settings) a free rule-based organizer, briefing and search are used.
// Either way the assistant only proposes; profiles change only when the user saves accepted items.
export const assistant = new OpenAPIHono<AppEnv>()

async function scope(c: Context<AppEnv>) {
  const { supabase, accountId, userId } = c.var
  const { data: profile } = await supabase.from('profiles').select('time_zone, ai_enabled').eq('id', userId).single()
  const timeZone = profile?.time_zone ?? 'UTC'
  const aiOn = Boolean(serverEnv.ANTHROPIC_API_KEY) && profile?.ai_enabled !== false
  const llm = !aiOn ? null : new ClaudeLlmClient({
    client: getAnthropic(),
    config: defaultModelConfig(process.env),
    beforeCall: () => assertAiQuota(supabase, accountId, userId),
    onUsage: (u) => recordAiUsage(supabase, { accountId, userId, task: u.task, model: u.model, usage: u.usage }),
  })
  return {
    supabase, accountId, userId, timeZone, llm, aiOn,
    today: todayIn(timeZone),
    reader: new SupabaseReader(supabase),
    // Reminders and appreciation writers plug in here when those features merge;
    // until then accepted follow-ups, treats and ideas are kept in the visit notes.
    writer: new SupabaseWriter(supabase),
    repo: new SupabaseVoiceNoteRepo(supabase),
  }
}

const Subject = z.object({ type: z.enum(['person', 'organization']), id: z.string().uuid() })
const Json = z.record(z.string(), z.unknown())
const ok = (schema: z.ZodType = Json) => ({ description: 'OK', content: { 'application/json': { schema } } })
const jsonBody = <T extends z.ZodType>(schema: T) => ({ body: { required: true, content: { 'application/json': { schema } } } })

assistant.openapi(
  createRoute({
    middleware: [requireUser] as const,
    method: 'get',
    path: '/assistant/status',
    tags: ['Assistant'],
    summary: 'Whether smart (AI) organizing is on. Notes, briefings and Ask work either way.',
    responses: { 200: ok(z.object({ ai: z.boolean(), dictation: z.literal('browser') })) },
  }),
  async (c) => {
    const s = await scope(c)
    return c.json({ ai: s.aiOn, dictation: 'browser' as const }, 200)
  },
)

assistant.openapi(
  createRoute({
    middleware: [requireUser] as const,
    method: 'post',
    path: '/assistant/notes',
    tags: ['Assistant'],
    summary: 'Organize a typed or dictated note into proposed updates for review',
    description: 'Send the note text (dictation happens in the browser; no audio is uploaded). Nothing is saved to profiles; the response holds the review.',
    request: jsonBody(z.object({ transcript: z.string().trim().min(1).max(20000), started_from: Subject.optional() })),
    responses: { 201: ok(), 502: ok() },
  }),
  async (c) => {
    const input = c.req.valid('json')
    const s = await scope(c)
    const note = await processVoiceNote(
      { llm: s.llm, reader: s.reader, repo: s.repo, todayIso: s.today, timeZone: s.timeZone, accountId: s.accountId },
      { transcript: input.transcript, startedFrom: input.started_from },
    )
    return c.json(note as unknown as Record<string, unknown>, note.status === 'failed' ? 502 : 201)
  },
)

assistant.openapi(
  createRoute({
    middleware: [requireUser] as const,
    method: 'get',
    path: '/assistant/notes/{id}',
    tags: ['Assistant'],
    summary: 'A note and its review',
    request: { params: z.object({ id: z.string().uuid() }) },
    responses: { 200: ok() },
  }),
  async (c) => {
    const s = await scope(c)
    const note = await s.repo.get(c.req.valid('param').id)
    if (!note) throw new HTTPException(404, { message: 'Not found' })
    return c.json(note as unknown as Record<string, unknown>, 200)
  },
)

assistant.openapi(
  createRoute({
    middleware: [requireUser] as const,
    method: 'post',
    path: '/assistant/notes/{id}/review',
    tags: ['Assistant'],
    summary: 'Re-check the review after choosing who someone is (e.g. which Sarah)',
    request: { params: z.object({ id: z.string().uuid() }), ...jsonBody(z.object({ entity_choices: z.record(z.string(), z.string().uuid().nullable()) })) },
    responses: { 200: ok() },
  }),
  async (c) => {
    const s = await scope(c)
    const note = await refreshReview({ reader: s.reader, repo: s.repo, todayIso: s.today }, c.req.valid('param').id, c.req.valid('json').entity_choices)
    return c.json(note as unknown as Record<string, unknown>, 200)
  },
)

const ItemDecision = z.object({
  accept: z.boolean(),
  edits: z.object({ title: z.string().max(200), value: z.string().max(300), dateIso: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), detail: z.string().max(2000), month: z.number().int().min(1).max(12), day: z.number().int().min(1).max(31), year: z.number().int() }).partial().optional(),
  resolution: z.enum(['add', 'replace', 'keep_existing']).optional(),
})
const EntityDecision = z.union([
  z.object({ id: z.string().uuid() }),
  z.object({ create: z.union([z.object({ firstName: z.string().min(1).max(80), lastName: z.string().max(80).optional(), organizationId: z.string().uuid().optional() }), z.object({ name: z.string().min(1).max(160) })]) }),
])

assistant.openapi(
  createRoute({
    middleware: [requireUser] as const,
    method: 'post',
    path: '/assistant/notes/{id}/save',
    tags: ['Assistant'],
    summary: 'Save the items the user accepted',
    description: 'Conflicts with saved details need a resolution (add, replace or keep_existing); otherwise 409 and nothing is written.',
    request: { params: z.object({ id: z.string().uuid() }), ...jsonBody(z.object({ entities: z.record(z.string(), EntityDecision).optional(), items: z.record(z.string(), ItemDecision) })) },
    responses: { 200: ok(), 409: ok() },
  }),
  async (c) => {
    const s = await scope(c)
    try {
      const note = await saveVoiceNote({ repo: s.repo }, s.writer, c.req.valid('param').id, c.req.valid('json'))
      return c.json(note as unknown as Record<string, unknown>, 200)
    } catch (err) {
      if (err instanceof ApplyError) return c.json({ error: 'needs_decision', message: err.message, item_id: err.itemId ?? null }, 409)
      throw err
    }
  },
)

assistant.openapi(
  createRoute({
    middleware: [requireUser] as const,
    method: 'delete',
    path: '/assistant/notes/{id}',
    tags: ['Assistant'],
    summary: 'Discard a note: nothing from it is saved',
    request: { params: z.object({ id: z.string().uuid() }) },
    responses: { 200: ok() },
  }),
  async (c) => {
    const s = await scope(c)
    const note = await s.repo.get(c.req.valid('param').id)
    if (!note) throw new HTTPException(404, { message: 'Not found' })
    await s.repo.update(note.id, { status: 'discarded' })
    return c.json({ ok: true }, 200)
  },
)

assistant.openapi(
  createRoute({
    middleware: [requireUser] as const,
    method: 'get',
    path: '/assistant/briefings/{type}/{id}',
    tags: ['Assistant'],
    summary: 'Pre-visit briefing: facts from your records, plus clearly labeled suggestions',
    request: { params: Subject },
    responses: { 200: ok() },
  }),
  async (c) => {
    const s = await scope(c)
    try {
      const b = await generateBriefing(s.reader, c.req.valid('param'), { todayIso: s.today, llm: s.llm ?? undefined, accountId: s.accountId })
      return c.json(b as unknown as Record<string, unknown>, 200)
    } catch (err) {
      if (err instanceof SubjectNotFoundError) throw new HTTPException(404, { message: 'Not found' })
      throw err
    }
  },
)

assistant.openapi(
  createRoute({
    middleware: [requireUser] as const,
    method: 'post',
    path: '/assistant/search',
    tags: ['Assistant'],
    summary: 'Ask a question about your contacts ("Who likes caramel coffee?")',
    request: jsonBody(z.object({ question: z.string().min(2).max(500) })),
    responses: { 200: ok() },
  }),
  async (c) => {
    const s = await scope(c)
    const answer = await search(s.llm, s.reader, c.req.valid('json').question, s.today, s.accountId)
    return c.json(answer as unknown as Record<string, unknown>, 200)
  },
)
