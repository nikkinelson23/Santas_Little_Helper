import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { serverEnv } from '@/lib/env.server'
import { assertAiQuota, getAnthropic, recordAiUsage } from './client'
import { ClaudeLlmClient, defaultModelConfig, type LlmClient } from './llm'

/**
 * The LlmClient for one signed-in request, or null when AI is off (no
 * ANTHROPIC_API_KEY, or the user turned AI off in Settings). Every call checks
 * the daily quota first and logs usage after. Features must work with null.
 */
export async function llmForRequest(supabase: SupabaseClient, accountId: string, userId: string): Promise<LlmClient | null> {
  if (!serverEnv.ANTHROPIC_API_KEY) return null
  const { data: profile } = await supabase.from('profiles').select('ai_enabled').eq('id', userId).single()
  if (profile?.ai_enabled === false) return null
  return new ClaudeLlmClient({
    client: getAnthropic(),
    config: defaultModelConfig(process.env),
    beforeCall: () => assertAiQuota(supabase, accountId, userId),
    onUsage: (u) => recordAiUsage(supabase, { accountId, userId, task: u.task, model: u.model, usage: u.usage }),
  })
}
