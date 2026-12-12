import 'server-only'
import Anthropic from '@anthropic-ai/sdk'
import type { SupabaseClient } from '@supabase/supabase-js'
import { HTTPException } from 'hono/http-exception'
import { requireServerEnv, serverEnv } from '@/lib/env.server'
import { createAdminClient } from '@/lib/supabase/admin'

// The only place the Anthropic API key is read. It never leaves the server.
// AI is OPTIONAL: with no key configured the app works fully without AI
// (typed notes, browser dictation, manual updates) and costs nothing.
let anthropic: Anthropic | undefined

/** True when a Claude API key is configured. Features must hide AI when false. */
export function aiAvailable(): boolean {
  return Boolean(serverEnv.ANTHROPIC_API_KEY)
}

/** True when server-side speech-to-text is configured (otherwise use browser dictation). */
export function transcriptionAvailable(): boolean {
  return Boolean(serverEnv.DEEPGRAM_API_KEY)
}

export function getAnthropic(): Anthropic {
  anthropic ??= new Anthropic({ apiKey: requireServerEnv('ANTHROPIC_API_KEY') })
  return anthropic
}

export type AiUsage = {
  input_tokens?: number | null
  output_tokens?: number | null
  cache_creation_input_tokens?: number | null
  cache_read_input_tokens?: number | null
}

/**
 * Logs one model call for cost tracking. Written with the service role (clients
 * cannot insert into ai_usage), so pass an accountId you already verified
 * through requireUser. The supabase argument is kept for API compatibility.
 */
export async function recordAiUsage(
  _supabase: SupabaseClient,
  args: { accountId: string; userId: string; task: string; model: string; usage?: AiUsage; audioSeconds?: number },
) {
  const u = args.usage ?? {}
  const input = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0)
  const { error } = await createAdminClient().from('ai_usage').insert({
    account_id: args.accountId,
    user_id: args.userId,
    task: args.task,
    model: args.model,
    input_tokens: input,
    output_tokens: u.output_tokens ?? 0,
    audio_seconds: args.audioSeconds ?? 0,
  })
  if (error) console.error('ai_usage insert failed', error.message)
}

/**
 * Throws 503 if no AI key is configured, 403 if the user turned AI off, and 429 if the account exceeded its
 * rolling 24-hour call limit (AI_DAILY_CALL_LIMIT). Call before every model call.
 */
export async function assertAiQuota(supabase: SupabaseClient, accountId: string, userId: string) {
  if (!aiAvailable()) {
    throw new HTTPException(503, { message: 'AI is not set up for this app. Everything else works without it.' })
  }
  const { data: profile } = await supabase.from('profiles').select('ai_enabled').eq('id', userId).single()
  if (profile && profile.ai_enabled === false) {
    throw new HTTPException(403, { message: 'AI features are turned off in Settings' })
  }
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
  const { count, error } = await supabase
    .from('ai_usage')
    .select('id', { count: 'exact', head: true })
    .eq('account_id', accountId)
    .gte('created_at', since)
  if (error) throw new HTTPException(500, { message: 'Could not check AI quota' })
  if ((count ?? 0) >= serverEnv.AI_DAILY_CALL_LIMIT) {
    throw new HTTPException(429, { message: 'Daily AI limit reached. Try again tomorrow.' })
  }
}
