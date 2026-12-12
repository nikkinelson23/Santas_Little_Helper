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
import { DeepgramTranscriber } from '../ai/voice/transcribe'
import { serverEnv } from '@/lib/env.server'

// Santa's Notebook (typed or dictated notes), pre-visit briefings and natural-language search.
// The AI only proposes; profiles change only when the user saves accepted items.
export const assistant = new OpenAPIHono<AppEnv>()

async function scope(c: Context<AppEnv>) {
  const { supabase, accountId, userId } = c.var
  const { data: profile } = await supabase.from('profiles').select('time_zone, audio_retention_days').eq('id', userId).single()
  const timeZone = profile?.time_zone ?? 'UTC'
  const llm = new ClaudeLlmClient({
    client: getAnthropic(),
    config: defaultModelConfig(process.env),
    beforeCall: () => assertAiQuota(supabase, accountId, userId),
    onUsage: (u) => recordAiUsage(supabase, { accountId, userId, task: u.task, model: u.model, usage: u.usage }),
  })
  return {
    supabase, accountId, userId, timeZone, llm,
    retentionDays: profile?.audio_retention_days ?? 30,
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
    method: 'post',
    path: '/assistant/notes',
    tags: ['Assistant'],
    summary: 'Organize a typed or dictated note into proposed updates for review',
    description:
      'Send `transcript` for a typed note, or `audio_path` for a recording uploaded with /files/upload-url (bucket voice-notes). Nothing is saved to profiles; the response holds the review.',
    request: jsonBody(
      z.object({
        transcript: z.string().min(1).max(20000).optional(),
        audio_path: z.string().max(400).optional(),
        started_from: Subject.optional(),
      }).refine((v) => v.transcript || v.audio_path, 'Send transcript or audio_path'),
    ),
    responses: { 201: ok(), 502: ok() },
  }),
  async (c) => {
    const input = c.req.valid('json')
    const s = await scope(c)
    if (input.audio_path && !input.audio_path.startsWith(`${s.accountId}/`)) throw new HTTPException(404, { message: 'Recording not found' })
    let audio: { kind: 'url'; url: string } | undefined
    if (input.audio_path) {
      const { data, error } = await s.supabase.storage.from('voice-notes').createSignedUrl(input.audio_path, 600)
      if (error || !data) throw new HTTPException(404, { message: 'Recording not found' })
      audio = { kind: 'url', url: data.signedUrl }
    }
    const note = await processVoiceNote(
      { llm: s.llm, reader: s.reader, repo: s.repo, transcriber: new DeepgramTranscriber(serverEnv.DEEPGRAM_API_KEY), todayIso: s.today, timeZone: s.timeZone, accountId: s.accountId },
      { audio, audioPath: input.audio_path, transcript: input.transcript, startedFrom: input.started_from },
    )
    if (input.audio_path) {
      // Retention setting: 0 = delete the recording as soon as it's transcribed.
      if (s.retentionDays === 0 && note.transcript) {
        await s.supabase.storage.from('voice-notes').remove([input.audio_path])
        await s.repo.update(note.id, { audioPath: null })
      } else {
        await s.supabase.from('voice_notes').update({ audio_delete_after: new Date(Date.now() + s.retentionDays * 86_400_000).toISOString() }).eq('id', note.id)
      }
    }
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
    summary: 'Discard a note: nothing is saved and the recording is deleted',
    request: { params: z.object({ id: z.string().uuid() }) },
    responses: { 200: ok() },
  }),
  async (c) => {
    const s = await scope(c)
    const note = await s.repo.get(c.req.valid('param').id)
    if (!note) throw new HTTPException(404, { message: 'Not found' })
    if (note.audioPath) await s.supabase.storage.from('voice-notes').remove([note.audioPath])
    await s.repo.update(note.id, { status: 'discarded', audioPath: null })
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
      const b = await generateBriefing(s.reader, c.req.valid('param'), { todayIso: s.today, llm: s.llm, accountId: s.accountId })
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
